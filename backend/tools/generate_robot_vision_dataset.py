from __future__ import annotations

import argparse
import json
import random
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter

CLASSES = ['apple', 'cube', 'pyramid', 'cylinder', 'sphere', 'table', 'box']
CLASS_TO_ID = {name: index for index, name in enumerate(CLASSES)}
IMAGE_SIZE = (960, 540)
WORLD_Z_RANGE = (2.0, 13.5)
COLORS = {
    'red': (209, 69, 62),
    'green': (107, 157, 92),
    'blue': (78, 120, 197),
    'amber': (198, 143, 74),
    'orange': (225, 134, 72),
    'yellow': (220, 188, 78),
    'purple': (146, 98, 177),
    'teal': (74, 158, 154),
    'beige': (201, 180, 154),
    'navy': (79, 105, 143),
    'mint': (132, 168, 138),
    'rose': (188, 126, 132),
    'ivory': (223, 211, 192),
}


@dataclass
class Label:
    class_id: int
    bbox: Tuple[float, float, float, float]


@dataclass
class Support:
    kind: str
    shape: str
    color: str
    x: float
    z: float
    width: float
    depth: float
    height: float


@dataclass
class Item:
    kind: str
    color: str
    support: Support
    local_x: float
    local_z: float
    size: float


class SceneRenderer:
    def __init__(self, width: int, height: int, seed: int) -> None:
        self.width = width
        self.height = height
        self.random = random.Random(seed)
        self.camera_jitter = self.random.uniform(-22.0, 22.0)
        self.floor_tint = self.random.choice([(222, 232, 214), (226, 220, 205), (214, 225, 235)])

    def render(self, image_index: int) -> Tuple[Image.Image, List[Label], dict]:
        image = self._draw_background()
        draw = ImageDraw.Draw(image, 'RGBA')
        supports = self._make_supports()
        items = self._make_items(supports)
        labels: List[Label] = []

        scene_entries: List[Tuple[float, callable]] = []
        for support in supports:
            scene_entries.append((support.z, lambda d=draw, s=support, l=labels: self._draw_support(d, s, l)))
        for item in items:
            scene_entries.append((item.support.z - 0.05, lambda d=draw, i=item, l=labels: self._draw_item(d, i, l)))

        for _, painter in sorted(scene_entries, key=lambda entry: entry[0], reverse=True):
            painter()

        image = image.filter(ImageFilter.GaussianBlur(radius=0.2))
        metadata = {
            'index': image_index,
            'supports': [support.__dict__ for support in supports],
            'items': [item.__dict__ | {'support': item.support.kind} for item in items],
        }
        return image, labels, metadata

    def _draw_background(self) -> Image.Image:
        image = Image.new('RGB', (self.width, self.height), (245, 240, 231))
        draw = ImageDraw.Draw(image, 'RGBA')
        for y in range(self.height):
            blend = y / max(self.height - 1, 1)
            color = tuple(int((1 - blend) * high + blend * low) for high, low in zip((248, 244, 237), self.floor_tint))
            draw.line((0, y, self.width, y), fill=color)
        draw.polygon([(0, self.height), (self.width, self.height), (self.width, 170), (0, 190)], fill=(224, 217, 203, 255))
        for offset in range(0, 18):
            y = 190 + offset * 18
            alpha = max(8, 60 - offset * 2)
            draw.line((0, y, self.width, y + 28), fill=(198, 188, 170, alpha), width=1)
        for offset in range(-6, 7):
            x = self.width / 2 + offset * 96 + self.camera_jitter * 0.4
            draw.line((x, self.height, self.width / 2 + self.camera_jitter, 185), fill=(189, 179, 162, 55), width=1)
        return image

    def _make_supports(self) -> List[Support]:
        supports: List[Support] = []
        table_specs = [('round', 'amber'), ('square', 'navy'), ('round', 'mint'), ('square', 'rose')]
        box_colors = ['ivory', 'blue', 'green']
        for index, (shape, color) in enumerate(table_specs):
            supports.append(Support('table', shape, color, self.random.uniform(-6.0, 6.0), 3.1 + index * 2.2 + self.random.uniform(-0.2, 0.25), 2.2 if shape == 'round' else 2.8, 2.2 if shape == 'round' else 2.8, 1.0 + self.random.uniform(-0.05, 0.08)))
        for index, color in enumerate(box_colors):
            supports.append(Support('box', 'box', color, self.random.uniform(-6.6, 6.6), 4.6 + index * 2.9 + self.random.uniform(-0.25, 0.25), 1.45 + self.random.uniform(-0.1, 0.16), 1.45 + self.random.uniform(-0.1, 0.16), 1.0 + self.random.uniform(-0.08, 0.08)))
        return supports

    def _make_items(self, supports: List[Support]) -> List[Item]:
        tables = [support for support in supports if support.kind == 'table']
        item_specs = [('apple', 'red'), ('apple', 'green'), ('cube', 'blue'), ('cube', 'orange'), ('pyramid', 'yellow'), ('cylinder', 'teal'), ('sphere', 'purple'), ('cube', 'red'), ('sphere', 'blue')]
        items: List[Item] = []
        for kind, color in item_specs:
            support = self.random.choice(tables)
            max_offset_x = support.width * 0.22
            max_offset_z = support.depth * 0.22
            size = self.random.uniform(0.22, 0.42)
            if kind == 'apple':
                size *= 0.72
            items.append(Item(kind, color, support, self.random.uniform(-max_offset_x, max_offset_x), self.random.uniform(-max_offset_z, max_offset_z), size))
        return items

    def _draw_support(self, draw: ImageDraw.ImageDraw, support: Support, labels: List[Label]) -> None:
        cx, cy, scale = self._project(support.x, support.z, support.height)
        surface_w = support.width * 92 * scale
        surface_d = support.depth * 44 * scale
        color = COLORS[support.color]
        edge = tuple(max(0, channel - 24) for channel in color)
        shadow = (52, 42, 34, 52)
        draw.ellipse((cx - surface_w * 0.55, cy + 10, cx + surface_w * 0.55, cy + surface_d * 0.34), fill=shadow)

        if support.kind == 'table':
            if support.shape == 'round':
                draw.ellipse((cx - surface_w / 2, cy - surface_d / 2, cx + surface_w / 2, cy + surface_d / 2), fill=color + (255,), outline=edge + (255,), width=4)
                leg_h = 110 * scale
                leg_w = max(12, int(22 * scale))
                draw.rounded_rectangle((cx - leg_w / 2, cy + 6, cx + leg_w / 2, cy + leg_h), radius=leg_w / 3, fill=(122, 87, 58, 255))
            else:
                top = (cx - surface_w / 2, cy - surface_d / 2, cx + surface_w / 2, cy + surface_d / 2)
                draw.rounded_rectangle(top, radius=max(6, int(12 * scale)), fill=color + (255,), outline=edge + (255,), width=4)
                leg_h = 104 * scale
                offsets = [(-0.34, -0.28), (0.34, -0.28), (-0.34, 0.28), (0.34, 0.28)]
                for ox, oz in offsets:
                    leg_x = cx + ox * surface_w
                    leg_z = cy + oz * surface_d
                    draw.rounded_rectangle((leg_x - 7 * scale, leg_z, leg_x + 7 * scale, leg_z + leg_h), radius=max(3, int(4 * scale)), fill=(116, 81, 56, 255))
        else:
            box_w = support.width * 88 * scale
            box_h = support.height * 84 * scale
            box_d = support.depth * 18 * scale
            x0 = cx - box_w / 2
            y0 = cy - box_h * 0.68
            x1 = cx + box_w / 2
            y1 = cy + box_h * 0.32
            draw.rectangle((x0, y0, x1, y1), fill=color + (255,), outline=edge + (255,), width=4)
            draw.polygon([(x0, y0), (x0 + box_d, y0 - box_d), (x1 + box_d, y0 - box_d), (x1, y0)], fill=tuple(min(255, channel + 18) for channel in color) + (255,), outline=edge + (255,))
            draw.polygon([(x1, y0), (x1 + box_d, y0 - box_d), (x1 + box_d, y1 - box_d), (x1, y1)], fill=tuple(max(0, channel - 18) for channel in color) + (255,), outline=edge + (255,))
            surface_w = box_w + box_d
            surface_d = box_h + box_d

        bbox = self._normalize_bbox(cx, cy, surface_w, surface_d)
        if bbox is not None:
            labels.append(Label(CLASS_TO_ID[support.kind], bbox))

    def _draw_item(self, draw: ImageDraw.ImageDraw, item: Item, labels: List[Label]) -> None:
        support_top = item.support.height + 0.06
        world_x = item.support.x + item.local_x
        world_z = item.support.z + item.local_z
        cx, cy, scale = self._project(world_x, world_z, support_top)
        base = item.size * 76 * scale
        color = COLORS[item.color]
        outline = tuple(max(0, channel - 28) for channel in color)
        bbox: Optional[Tuple[float, float, float, float]] = None

        if item.kind == 'apple':
            radius = base * 0.48
            raw = (cx - radius, cy - radius, cx + radius, cy + radius)
            draw.ellipse(raw, fill=color + (255,), outline=outline + (255,), width=3)
            draw.line((cx, cy - radius * 0.95, cx + radius * 0.08, cy - radius * 1.35), fill=(80, 62, 38, 255), width=max(2, int(scale * 4)))
            draw.ellipse((cx + radius * 0.08, cy - radius * 1.45, cx + radius * 0.42, cy - radius * 1.16), fill=(88, 146, 78, 255))
            bbox = self._normalize_box(raw)
        elif item.kind == 'cube':
            half = base * 0.48
            raw = (cx - half, cy - half, cx + half, cy + half)
            draw.rounded_rectangle(raw, radius=max(4, int(half * 0.18)), fill=color + (255,), outline=outline + (255,), width=3)
            bbox = self._normalize_box(raw)
        elif item.kind == 'pyramid':
            half = base * 0.5
            raw = (cx - half, cy - half, cx + half, cy + half)
            draw.polygon([(cx, cy - half), (cx - half, cy + half), (cx + half, cy + half)], fill=color + (255,), outline=outline + (255,))
            bbox = self._normalize_box(raw)
        elif item.kind == 'cylinder':
            rx = base * 0.36
            ry = base * 0.2
            top_y = cy - base * 0.34
            bottom_y = cy + base * 0.34
            draw.rectangle((cx - rx, top_y, cx + rx, bottom_y), fill=color + (255,), outline=outline + (255,), width=3)
            draw.ellipse((cx - rx, top_y - ry, cx + rx, top_y + ry), fill=tuple(min(255, channel + 16) for channel in color) + (255,), outline=outline + (255,), width=3)
            draw.ellipse((cx - rx, bottom_y - ry, cx + rx, bottom_y + ry), fill=tuple(max(0, channel - 12) for channel in color) + (255,), outline=outline + (255,), width=3)
            bbox = self._normalize_bbox(cx, cy, rx * 2.2, base * 0.92)
        elif item.kind == 'sphere':
            radius = base * 0.46
            raw = (cx - radius, cy - radius, cx + radius, cy + radius)
            draw.ellipse(raw, fill=color + (255,), outline=outline + (255,), width=3)
            draw.ellipse((cx - radius * 0.4, cy - radius * 0.45, cx + radius * 0.02, cy - radius * 0.1), fill=(255, 255, 255, 70))
            bbox = self._normalize_box(raw)

        if bbox is not None:
            labels.append(Label(CLASS_TO_ID[item.kind], bbox))

    def _project(self, world_x: float, world_z: float, elevation: float) -> Tuple[float, float, float]:
        z_norm = (world_z - WORLD_Z_RANGE[0]) / (WORLD_Z_RANGE[1] - WORLD_Z_RANGE[0])
        z_norm = max(0.0, min(1.0, z_norm))
        depth = 1.0 - z_norm
        spread = 44.0 + depth * 36.0
        x = self.width * 0.5 + self.camera_jitter + world_x * spread
        y = 440.0 - depth * 240.0 - elevation * (65.0 + depth * 22.0)
        scale = 0.34 + depth * 0.96
        return x, y, scale

    def _normalize_bbox(self, center_x: float, center_y: float, width: float, height: float) -> Optional[Tuple[float, float, float, float]]:
        return self._normalize_box((center_x - width / 2, center_y - height / 2, center_x + width / 2, center_y + height / 2))

    def _normalize_box(self, bbox: Tuple[float, float, float, float]) -> Optional[Tuple[float, float, float, float]]:
        x0, y0, x1, y1 = bbox
        x0 = max(0.0, min(float(self.width), x0))
        y0 = max(0.0, min(float(self.height), y0))
        x1 = max(0.0, min(float(self.width), x1))
        y1 = max(0.0, min(float(self.height), y1))
        if x1 <= x0 + 2.0 or y1 <= y0 + 2.0:
            return None
        cx = ((x0 + x1) / 2.0) / self.width
        cy = ((y0 + y1) / 2.0) / self.height
        width = (x1 - x0) / self.width
        height = (y1 - y0) / self.height
        if not (0.0 <= cx <= 1.0 and 0.0 <= cy <= 1.0 and 0.0 < width <= 1.0 and 0.0 < height <= 1.0):
            return None
        return cx, cy, width, height


def save_dataset(output_dir: Path, split: str, image_count: int, seed: int) -> List[dict]:
    image_dir = output_dir / 'images' / split
    label_dir = output_dir / 'labels' / split
    image_dir.mkdir(parents=True, exist_ok=True)
    label_dir.mkdir(parents=True, exist_ok=True)
    metadata: List[dict] = []
    for index in range(image_count):
        renderer = SceneRenderer(IMAGE_SIZE[0], IMAGE_SIZE[1], seed + index + (0 if split == 'train' else 10_000))
        image, labels, scene_meta = renderer.render(index)
        stem = f'{split}_{index:05d}'
        image.save(image_dir / f'{stem}.png')
        with (label_dir / f'{stem}.txt').open('w', encoding='utf-8') as handle:
            for label in labels:
                handle.write(f"{label.class_id} {label.bbox[0]:.6f} {label.bbox[1]:.6f} {label.bbox[2]:.6f} {label.bbox[3]:.6f}\n")
        metadata.append({'file': f'images/{split}/{stem}.png', **scene_meta})
    return metadata


def write_dataset_yaml(output_dir: Path) -> None:
    yaml_text = f"path: {output_dir.as_posix()}\ntrain: images/train\nval: images/val\nnames:\n" + ''.join(f"  {index}: {name}\n" for index, name in enumerate(CLASSES))
    (output_dir / 'dataset.yaml').write_text(yaml_text, encoding='utf-8')


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Generate a YOLO dataset tailored to the robot-world scene.')
    parser.add_argument('--output', type=Path, default=Path('backend/datasets/robot_world_yolo'))
    parser.add_argument('--train-count', type=int, default=360)
    parser.add_argument('--val-count', type=int, default=72)
    parser.add_argument('--seed', type=int, default=20260321)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    args.output.mkdir(parents=True, exist_ok=True)
    train_meta = save_dataset(args.output, 'train', args.train_count, args.seed)
    val_meta = save_dataset(args.output, 'val', args.val_count, args.seed + 1000)
    write_dataset_yaml(args.output)
    summary = {
        'classes': CLASSES,
        'image_size': {'width': IMAGE_SIZE[0], 'height': IMAGE_SIZE[1]},
        'train_count': args.train_count,
        'val_count': args.val_count,
        'train_metadata_preview': train_meta[:4],
        'val_metadata_preview': val_meta[:2],
        'base_weights': 'backend/yolov8n.pt',
        'notes': 'Use the COCO-pretrained yolov8n.pt as initialization, then fine-tune on this project-aligned dataset.',
    }
    (args.output / 'metadata.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(f'Dataset ready at {args.output}')
    print((args.output / 'dataset.yaml').as_posix())


if __name__ == '__main__':
    main()
