from __future__ import annotations

import json
import re
import time
from typing import Optional

from openai import OpenAI

from .config import get_settings
from .models import SceneObject, TaskIntent

COLOR_CN_MAP = {
    "red": "红",
    "green": "绿",
    "blue": "蓝",
    "yellow": "黄",
    "orange": "橙",
    "purple": "紫",
    "teal": "青",
    "brown": "棕",
    "amber": "琥珀",
    "beige": "米",
    "ivory": "象牙",
}

OBJECT_SEGMENT_PATTERN = re.compile(r"^(取|拿|抓|拾取|搬起|把|将|一个|一颗|一只|一块|一枚|个|只|颗|块|的)+")
SOURCE_REGEX = re.compile(r"(.+?(?:圆桌|方桌|桌子|桌|台子|台))(?:上的|上面的|上|旁边的|附近的)?(.+)")
FROM_REGEX = re.compile(r"从(.+?(?:圆桌|方桌|桌子|桌|台子|台))(?:上|旁边|附近)?(.+)")
PLACE_SEPARATORS = ("放进", "放入", "放到", "放在", "放至", "放回", "放")
GENERIC_OBJECT_WORDS = (
    "东西",
    "物体",
    "物品",
    "目标",
    "任意",
    "随便",
    "这个",
    "那个",
    "它",
)
OBJECT_NOISE_PATTERN = re.compile(
    r"(苹果|立方体|正方体|方块|三角锥|三角形|三角|金字塔|圆柱体|圆柱|球体|球|"
    r"红色?|绿色?|蓝色?|黄色?|橙色?|紫色?|青色?|琥珀色?|米色?|象牙色?|"
    r"最大|最小|大|小|一个|一颗|一只|一块|一枚|个|只|颗|块|枚|的|了|要|把|将|取|拿|抓|拾取|搬起|放在|放到|放进|放入)"
)


class LLMParserError(RuntimeError):
    pass


class DeepSeekInstructionParser:
    def __init__(self) -> None:
        self.settings = get_settings()
        self._client: Optional[OpenAI] = None

    @property
    def enabled(self) -> bool:
        return bool(self.settings.deepseek_api_key)

    def parse(self, instruction: str, scene_objects: list[SceneObject]) -> tuple[TaskIntent, list[str], float, str]:
        started = time.perf_counter()
        if not self.enabled:
            intent = fallback_parse_instruction(instruction, scene_objects)
            return intent, ["未配置 DEEPSEEK_API_KEY，已回退到规则解析。"], elapsed_ms(started), "rule_fallback"

        try:
            payload = self._request_json(instruction, scene_objects)
            intent = TaskIntent(**payload)
            intent.rawInstruction = instruction
            unsupported_name = detect_unsupported_object_name(instruction, intent.objectKind)
            if unsupported_name:
                raise LLMParserError(unsupported_object_message(unsupported_name))
            reasoning = payload.get("reasoning", [])
            if not isinstance(reasoning, list):
                reasoning = [str(reasoning)]
            reasoning = [str(item) for item in reasoning]
            reasoning.extend(reconcile_support_anchors(intent, instruction, scene_objects))
            return intent, reasoning, elapsed_ms(started), self.settings.deepseek_model
        except Exception as exc:  # noqa: BLE001
            intent = fallback_parse_instruction(instruction, scene_objects)
            return intent, [f"DeepSeek 解析失败，已回退到规则解析: {exc}"], elapsed_ms(started), "rule_fallback"

    def _client_instance(self) -> OpenAI:
        if self._client is None:
            self._client = OpenAI(
                api_key=self.settings.deepseek_api_key,
                base_url=self.settings.deepseek_base_url,
            )
        return self._client

    def _request_json(self, instruction: str, scene_objects: list[SceneObject]) -> dict:
        scene_digest = [
            {
                "id": item.id,
                "kind": item.kind,
                "label": item.label,
                "color": item.color,
                "shape": item.shape,
                "tableShape": item.tableShape,
                "position": item.position.model_dump(),
                "tags": item.tags or [],
            }
            for item in scene_objects
        ]
        response = self._client_instance().chat.completions.create(
            model=self.settings.deepseek_model,
            temperature=0.1,
            messages=[
                {
                    "role": "system",
                    "content": (
                        "你是机器人任务解析器。"
                        "请把用户自然语言解析为 JSON。"
                        "只输出 JSON 对象，不要输出 Markdown。"
                        "字段必须包含 action, objectKind, rawInstruction, color, sizeQualifier, sourceAnchor, targetContainer, placementRelation, targetLabel, reasoning。"
                        "action 固定为 pick_and_place。"
                        "objectKind 只能是 apple、cube、pyramid、cylinder、sphere、object。"
                        "placementRelation 只能是 inside 或 near。"
                        "sizeQualifier 只能是 largest、smallest 或 null。"
                        "sourceAnchor 和 targetContainer 优先返回场景中的 label 或 id。"
                        "如果用户明确说了颜色或桌子/箱子形状，reasoning 里要说明这些约束。"
                    ),
                },
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "instruction": instruction,
                            "scene_objects": scene_digest,
                        },
                        ensure_ascii=False,
                    ),
                },
            ],
            stream=False,
        )
        content = response.choices[0].message.content or "{}"
        return parse_json_object(content)


def fallback_parse_instruction(instruction: str, scene_objects: list[SceneObject]) -> TaskIntent:
    text = "".join(instruction.split())
    object_kind = infer_object_kind(text)
    unsupported_name = detect_unsupported_object_name(text, object_kind)
    if unsupported_name:
        raise ValueError(unsupported_object_message(unsupported_name))
    if object_kind == "apple" and ("青苹果" in text or "青果" in text):
        color = "green"
    else:
        color = first_match(text, {
            "红": "red",
            "绿": "green",
            "蓝": "blue",
            "黄": "yellow",
            "橙": "orange",
            "紫": "purple",
            "青": "teal",
            "琥珀": "amber",
            "米": "beige",
            "象牙": "ivory",
        })
    size = infer_size_qualifier(text)
    placement_relation = "near" if any(keyword in text for keyword in ("旁", "附近", "边上")) else "inside"
    source_anchor = infer_source_anchor(text, scene_objects)
    target_container = infer_target_anchor(text, scene_objects)
    return TaskIntent(
        rawInstruction=instruction,
        objectKind=object_kind,
        color=color,
        sizeQualifier=size,
        sourceAnchor=source_anchor,
        targetContainer=target_container,
        placementRelation=placement_relation,
    )


def reconcile_support_anchors(intent: TaskIntent, instruction: str, scene_objects: list[SceneObject]) -> list[str]:
    notes: list[str] = []
    strict_source_anchor = infer_source_anchor(instruction, scene_objects)
    strict_target_anchor = infer_target_anchor(instruction, scene_objects)
    strict_size = infer_size_qualifier(instruction)

    if strict_source_anchor and intent.sourceAnchor != strict_source_anchor:
        original = intent.sourceAnchor or "未指定"
        intent.sourceAnchor = strict_source_anchor
        notes.append(f"根据指令中的桌面/箱体类型约束，将源支撑物从“{original}”修正为“{strict_source_anchor}”。")

    if strict_target_anchor and intent.targetContainer != strict_target_anchor:
        original = intent.targetContainer or "未指定"
        intent.targetContainer = strict_target_anchor
        notes.append(f"根据指令中的桌面/箱体类型约束，将目标支撑物从“{original}”修正为“{strict_target_anchor}”。")

    if strict_size and intent.sizeQualifier != strict_size:
        original = intent.sizeQualifier or "未指定"
        intent.sizeQualifier = strict_size
        notes.append(f"根据指令中的大小描述，将目标大小从“{original}”修正为“{strict_size}”。")

    return notes


def infer_size_qualifier(text: str) -> Optional[str]:
    if "最大" in text:
        return "largest"
    if "最小" in text:
        return "smallest"
    if "小" in text:
        return "smallest"
    if "大" in text:
        return "largest"
    return None


def infer_source_anchor(text: str, scene_objects: list[SceneObject]) -> Optional[str]:
    source_segment = text
    for separator in ("放进", "放入", "放到", "放在", "放至", "放回"):
        if separator in text:
            source_segment = text.split(separator, 1)[0]
            break
    else:
        if "放" in text:
            source_segment = text.split("放", 1)[0]
    source_segment = source_segment.strip("，,。；;：:")
    if any(keyword in source_segment for keyword in ("箱里", "箱内", "箱中", "盒里", "盒内")):
        return infer_anchor(source_segment, scene_objects, "box")
    if any(keyword in source_segment for keyword in ("桌", "桌上", "桌面", "圆桌", "方桌")):
        return infer_anchor(source_segment, scene_objects, "table")
    return None


def infer_target_anchor(text: str, scene_objects: list[SceneObject]) -> Optional[str]:
    target_segment = text
    for separator in ("放进", "放入", "放到", "放在", "放至", "放回"):
        if separator in text:
            target_segment = text.split(separator, 1)[1]
            break
    else:
        if "放" in text:
            target_segment = text.split("放", 1)[1]
    target_segment = target_segment.strip("，,。；;：:")
    if any(keyword in target_segment for keyword in ("箱", "箱子", "盒", "盒子")):
        return infer_anchor(target_segment, scene_objects, "box")
    if any(keyword in target_segment for keyword in ("桌", "桌上", "桌面", "圆桌", "方桌")):
        return infer_anchor(target_segment, scene_objects, "table")
    return None


def infer_object_kind(text: str) -> str:
    mapping = {
        "苹果": "apple",
        "立方体": "cube",
        "方块": "cube",
        "正方体": "cube",
        "三角": "pyramid",
        "金字塔": "pyramid",
        "圆柱": "cylinder",
        "球": "sphere",
    }
    for keyword, kind in mapping.items():
        if keyword in text:
            return kind
    return "object"


def detect_unsupported_object_name(text: str, object_kind: str) -> Optional[str]:
    if object_kind != "object":
        return None
    object_segment = extract_object_segment(text)
    if not object_segment:
        return None
    if any(word in object_segment for word in GENERIC_OBJECT_WORDS):
        return None

    cleaned = OBJECT_NOISE_PATTERN.sub("", object_segment)
    cleaned = cleaned.replace("旁边", "").replace("附近", "").replace("里面", "").replace("里", "").replace("中", "")
    cleaned = re.sub(r"[，。、“”‘’,.!?？:：;；]", "", cleaned)
    cleaned = cleaned.strip()
    if not cleaned:
        return None
    return cleaned[:16]


def extract_object_segment(text: str) -> str:
    normalized = re.sub(r"\s+", "", text)
    normalized = re.sub(r"^(请|帮我|机器人)", "", normalized)
    before_target = normalized
    for separator in PLACE_SEPARATORS:
        if separator in normalized:
            before_target = normalized.split(separator, 1)[0]
            break
    before_target = re.sub(r"^(把|将)", "", before_target)
    direct_match = SOURCE_REGEX.match(before_target)
    from_match = FROM_REGEX.match(before_target)
    chosen = direct_match or from_match
    object_segment = chosen.group(2) if chosen else before_target
    return OBJECT_SEGMENT_PATTERN.sub("", object_segment)


def unsupported_object_message(name: str) -> str:
    return f"暂不支持识别“{name}”这类目标，请改用苹果、正方体、三角锥、圆柱体或球体。"


def infer_anchor(text: str, scene_objects: list[SceneObject], kind: str) -> Optional[str]:
    anchors = [item for item in scene_objects if item.kind == kind]
    if not anchors:
        return None

    best: Optional[SceneObject] = None
    best_score = 0
    for anchor in anchors:
        score = 0
        haystack = " ".join([anchor.id, anchor.label, anchor.color or "", anchor.tableShape or "", *(anchor.tags or [])])
        if anchor.label in text or anchor.id in text:
            score += 5
        if kind == "table" and anchor.tableShape and ((anchor.tableShape == "round" and "圆桌" in text) or (anchor.tableShape == "square" and "方桌" in text)):
            score += 2
        if anchor.color and color_to_cn(anchor.color) and color_to_cn(anchor.color) in text:
            score += 3
        if any(tag in text for tag in anchor.tags or []):
            score += 2
        if score > best_score:
            best = anchor
            best_score = score
    return best.id if best and best_score > 0 else None


def color_to_cn(color: str) -> str:
    return COLOR_CN_MAP.get(color, "")


def first_match(text: str, mapping: dict[str, str]) -> Optional[str]:
    for keyword, value in mapping.items():
        if keyword in text:
            return value
    return None


def parse_json_object(content: str) -> dict:
    stripped = content.strip()
    if stripped.startswith("```"):
        stripped = stripped.strip("`")
        if stripped.startswith("json"):
            stripped = stripped[4:]
        stripped = stripped.strip()
    start = stripped.find("{")
    end = stripped.rfind("}")
    if start == -1 or end == -1 or end <= start:
        raise LLMParserError(f"模型未返回合法 JSON: {content}")
    return json.loads(stripped[start : end + 1])


def elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 3)
