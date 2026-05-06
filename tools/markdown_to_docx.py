from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Union
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile

from PIL import Image


W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
R_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
WP_NS = "http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"
A_NS = "http://schemas.openxmlformats.org/drawingml/2006/main"
PIC_NS = "http://schemas.openxmlformats.org/drawingml/2006/picture"
EMU_PER_PX = 9525
MAX_IMAGE_WIDTH_EMU = 5_400_000


@dataclass
class Paragraph:
    text: str
    style: str = "BodyText"


@dataclass
class Table:
    rows: list[list[str]]


@dataclass
class ImageBlock:
    path: Path
    caption: str


Element = Union[Paragraph, Table, ImageBlock]


def clean_inline(text: str) -> str:
    text = text.replace("`", "")
    text = re.sub(r"\*\*(.*?)\*\*", r"\1", text)
    text = re.sub(r"\*(.*?)\*", r"\1", text)
    return text.strip()


def make_paragraph(text: str = "", style: str = "BodyText") -> str:
    text = clean_inline(text).replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n") if text else [""]
    runs: list[str] = []
    for index, line in enumerate(lines):
        if index > 0:
            runs.append("<w:r><w:br/></w:r>")
        runs.append(f"<w:r><w:t xml:space=\"preserve\">{escape(line)}</w:t></w:r>")
    p_pr = f"<w:pPr><w:pStyle w:val=\"{style}\"/></w:pPr>"
    return f"<w:p>{p_pr}{''.join(runs)}</w:p>"


def make_table(rows: list[list[str]]) -> str:
    col_count = max(len(row) for row in rows)
    normalized = [row + [""] * (col_count - len(row)) for row in rows]
    tbl_pr = (
        "<w:tblPr>"
        "<w:tblW w:w=\"0\" w:type=\"auto\"/>"
        "<w:tblBorders>"
        "<w:top w:val=\"single\" w:sz=\"12\" w:space=\"0\" w:color=\"000000\"/>"
        "<w:left w:val=\"nil\"/>"
        "<w:bottom w:val=\"single\" w:sz=\"12\" w:space=\"0\" w:color=\"000000\"/>"
        "<w:right w:val=\"nil\"/>"
        "<w:insideH w:val=\"nil\"/>"
        "<w:insideV w:val=\"nil\"/>"
        "</w:tblBorders>"
        "<w:tblLook w:val=\"04A0\" w:firstRow=\"1\" w:lastRow=\"0\" w:firstColumn=\"1\" "
        "w:lastColumn=\"0\" w:noHBand=\"0\" w:noVBand=\"1\"/>"
        "</w:tblPr>"
    )
    rows_xml: list[str] = []
    for row_index, row in enumerate(normalized):
        cells: list[str] = []
        for cell in row:
            style = "TableHead" if row_index == 0 else "TableText"
            borders = (
                "<w:tcBorders><w:bottom w:val=\"single\" w:sz=\"8\" w:space=\"0\" "
                "w:color=\"000000\"/></w:tcBorders>"
                if row_index == 0
                else ""
            )
            cells.append(
                f"<w:tc><w:tcPr><w:tcW w:w=\"0\" w:type=\"auto\"/>{borders}</w:tcPr>"
                f"{make_paragraph(cell, style)}</w:tc>"
            )
        rows_xml.append(f"<w:tr>{''.join(cells)}</w:tr>")
    return f"<w:tbl>{tbl_pr}{''.join(rows_xml)}</w:tbl>"


def image_paragraph(rel_id: str, image_name: str, width_px: int, height_px: int, docpr_id: int) -> str:
    cx = width_px * EMU_PER_PX
    cy = height_px * EMU_PER_PX
    if cx > MAX_IMAGE_WIDTH_EMU:
        scale = MAX_IMAGE_WIDTH_EMU / cx
        cx = int(cx * scale)
        cy = int(cy * scale)
    return f"""
<w:p>
  <w:pPr><w:pStyle w:val="Image"/></w:pPr>
  <w:r>
    <w:drawing>
      <wp:inline distT="0" distB="0" distL="0" distR="0">
        <wp:extent cx="{cx}" cy="{cy}"/>
        <wp:docPr id="{docpr_id}" name="Picture {docpr_id}"/>
        <wp:cNvGraphicFramePr>
          <a:graphicFrameLocks noChangeAspect="1"/>
        </wp:cNvGraphicFramePr>
        <a:graphic>
          <a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">
            <pic:pic>
              <pic:nvPicPr>
                <pic:cNvPr id="0" name="{escape(image_name)}"/>
                <pic:cNvPicPr/>
              </pic:nvPicPr>
              <pic:blipFill>
                <a:blip r:embed="{rel_id}"/>
                <a:stretch><a:fillRect/></a:stretch>
              </pic:blipFill>
              <pic:spPr>
                <a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm>
                <a:prstGeom prst="rect"><a:avLst/></a:prstGeom>
              </pic:spPr>
            </pic:pic>
          </a:graphicData>
        </a:graphic>
      </wp:inline>
    </w:drawing>
  </w:r>
</w:p>""".strip()


def build_document_xml(xml_elements: list[str]) -> str:
    sect_pr = (
        "<w:sectPr>"
        "<w:pgSz w:w=\"11906\" w:h=\"16838\"/>"
        "<w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1800\" "
        "w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/>"
        "</w:sectPr>"
    )
    body = "".join(xml_elements) + sect_pr
    return (
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
        f"<w:document xmlns:w=\"{W_NS}\" xmlns:r=\"{R_NS}\" xmlns:wp=\"{WP_NS}\" "
        f"xmlns:a=\"{A_NS}\" xmlns:pic=\"{PIC_NS}\">"
        f"<w:body>{body}</w:body></w:document>"
    )


def content_types_xml() -> str:
    return """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="png" ContentType="image/png"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
  <Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
  <Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>
</Types>"""


def rels_xml() -> str:
    return """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>
</Relationships>"""


def styles_xml() -> str:
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="{W_NS}">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:qFormat/>
    <w:pPr>
      <w:jc w:val="both"/>
      <w:spacing w:line="420" w:lineRule="auto" w:after="0"/>
      <w:ind w:firstLine="420"/>
    </w:pPr>
    <w:rPr>
      <w:rFonts w:ascii="Times New Roman" w:eastAsia="宋体" w:hAnsi="Times New Roman"/>
      <w:sz w:val="24"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="BodyText">
    <w:name w:val="Body Text"/>
    <w:basedOn w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Title">
    <w:name w:val="Title"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="120" w:after="240"/><w:ind w:firstLine="0"/></w:pPr>
    <w:rPr><w:b/><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/><w:ind w:firstLine="0"/></w:pPr>
    <w:rPr><w:b/><w:rFonts w:eastAsia="黑体"/><w:sz w:val="32"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="180" w:after="90"/><w:ind w:firstLine="0"/></w:pPr>
    <w:rPr><w:b/><w:rFonts w:eastAsia="黑体"/><w:sz w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:spacing w:before="120" w:after="60"/><w:ind w:firstLine="0"/></w:pPr>
    <w:rPr><w:b/><w:rFonts w:eastAsia="黑体"/><w:sz w:val="26"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Caption">
    <w:name w:val="Caption"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="60"/><w:ind w:firstLine="0"/></w:pPr>
    <w:rPr><w:rFonts w:eastAsia="宋体"/><w:sz w:val="24"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Image">
    <w:name w:val="Image"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="center"/><w:spacing w:before="60" w:after="60"/><w:ind w:firstLine="0"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="TableHead">
    <w:name w:val="Table Head"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr>
    <w:rPr><w:b/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="TableText">
    <w:name w:val="Table Text"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="center"/><w:ind w:firstLine="0"/></w:pPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Reference">
    <w:name w:val="Reference"/>
    <w:basedOn w:val="Normal"/>
    <w:pPr><w:jc w:val="both"/><w:spacing w:line="360" w:lineRule="auto"/><w:ind w:left="420" w:hanging="420" w:firstLine="0"/></w:pPr>
  </w:style>
</w:styles>"""


def core_xml(title: str) -> str:
    return f"""<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
 xmlns:dc="http://purl.org/dc/elements/1.1/"
 xmlns:dcterms="http://purl.org/dc/terms/"
 xmlns:dcmitype="http://purl.org/dc/dcmitype/"
 xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
  <dc:title>{escape(title)}</dc:title>
  <dc:creator>OpenAI Codex</dc:creator>
</cp:coreProperties>"""


def app_xml() -> str:
    return """<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"
 xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">
  <Application>Codex</Application>
</Properties>"""


def parse_markdown(markdown: str, base_dir: Path) -> list[Element]:
    lines = markdown.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    elements: list[Element] = []
    paragraph_buffer: list[str] = []
    table_buffer: list[str] = []
    in_references = False

    def flush_paragraph() -> None:
        nonlocal paragraph_buffer
        if paragraph_buffer:
            text = " ".join(part.strip() for part in paragraph_buffer if part.strip())
            if text:
                style = "Reference" if in_references and re.match(r"^\[\d+\]", text) else (
                    "Caption" if re.match(r"^(图|表)\s*\d+-\d+", text) else "BodyText"
                )
                elements.append(Paragraph(text, style))
            paragraph_buffer = []

    def flush_table() -> None:
        nonlocal table_buffer
        if not table_buffer:
            return
        rows: list[list[str]] = []
        for row in table_buffer:
            if re.fullmatch(r"\|\s*[-:| ]+\|?", row.strip()):
                continue
            rows.append([clean_inline(cell.strip()) for cell in row.strip().strip("|").split("|")])
        if rows:
            elements.append(Table(rows))
        table_buffer = []

    image_pattern = re.compile(r"^!\[(.*?)\]\((.*?)\)$")

    for line in lines:
        stripped = line.strip()
        if not stripped:
            flush_paragraph()
            if table_buffer:
                flush_table()
            continue
        if stripped.startswith("|") and "|" in stripped[1:]:
            flush_paragraph()
            table_buffer.append(line)
            continue
        if table_buffer and not stripped.startswith("|"):
            flush_table()
        image_match = image_pattern.match(stripped)
        if image_match:
            flush_paragraph()
            caption, rel = image_match.groups()
            elements.append(ImageBlock((base_dir / rel).resolve(), caption))
            continue
        if stripped.startswith("# "):
            flush_paragraph()
            in_references = False
            elements.append(Paragraph(stripped[2:], "Title"))
            continue
        if stripped.startswith("## "):
            flush_paragraph()
            title = stripped[3:].strip()
            in_references = title == "参考文献"
            elements.append(Paragraph(title, "Heading1"))
            continue
        if stripped.startswith("### "):
            flush_paragraph()
            elements.append(Paragraph(stripped[4:], "Heading2"))
            continue
        if stripped.startswith("#### "):
            flush_paragraph()
            elements.append(Paragraph(stripped[5:], "Heading3"))
            continue
        if re.match(r"^\d+\.\s+", stripped):
            flush_paragraph()
            style = "Reference" if in_references else "BodyText"
            elements.append(Paragraph(stripped, style))
            continue
        paragraph_buffer.append(line)

    flush_paragraph()
    flush_table()
    return elements


def write_docx(markdown_path: Path, docx_path: Path) -> None:
    markdown = markdown_path.read_text(encoding="utf-8")
    elements = parse_markdown(markdown, markdown_path.parent)
    xml_elements: list[str] = []
    relationships: list[str] = []
    media: list[tuple[str, bytes]] = []
    docpr_id = 1
    rel_counter = 1

    for element in elements:
        if isinstance(element, Paragraph):
            xml_elements.append(make_paragraph(element.text, element.style))
        elif isinstance(element, Table):
            xml_elements.append(make_table(element.rows))
        elif isinstance(element, ImageBlock):
            image_bytes = element.path.read_bytes()
            image_name = f"image{rel_counter}.png"
            rel_id = f"rId{rel_counter}"
            relationships.append(
                f"<Relationship Id=\"{rel_id}\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/image\" Target=\"media/{image_name}\"/>"
            )
            media.append((f"word/media/{image_name}", image_bytes))
            with Image.open(element.path) as img:
                xml_elements.append(image_paragraph(rel_id, image_name, img.width, img.height, docpr_id))
            xml_elements.append(make_paragraph(element.caption, "Caption"))
            rel_counter += 1
            docpr_id += 1

    document_xml = build_document_xml(xml_elements)
    doc_rels = (
        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"
        "<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\">"
        + "".join(relationships)
        + "</Relationships>"
    )

    with ZipFile(docx_path, "w", ZIP_DEFLATED) as zf:
        zf.writestr("[Content_Types].xml", content_types_xml())
        zf.writestr("_rels/.rels", rels_xml())
        zf.writestr("word/document.xml", document_xml)
        zf.writestr("word/styles.xml", styles_xml())
        zf.writestr("word/_rels/document.xml.rels", doc_rels)
        zf.writestr("docProps/core.xml", core_xml(markdown_path.stem))
        zf.writestr("docProps/app.xml", app_xml())
        for media_name, media_bytes in media:
            zf.writestr(media_name, media_bytes)


def main() -> None:
    markdown_path = Path("docs/毕业论文正式稿.md")
    docx_path = Path("docs/毕业论文正式稿.docx")
    write_docx(markdown_path, docx_path)
    print(docx_path.resolve())


if __name__ == "__main__":
    main()
