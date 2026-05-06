from __future__ import annotations

import base64
import io
import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from .config import get_settings
from .models import BoundingBox2D, Pose6D, Quaternion, SceneObject

try:
    import cv2  # type: ignore
    import numpy as np  # type: ignore
    from PIL import Image
except ImportError:  # pragma: no cover
    cv2 = None
    np = None
    Image = None

YOLO = None
CLASS_ALIASES = {
    'apple': 'apple',
    'orange': 'apple',
    'cube': 'cube',
    'block': 'cube',
    'pyramid': 'pyramid',
    'triangle': 'pyramid',
    'triangular': 'pyramid',
    'cylinder': 'cylinder',
    'can': 'cylinder',
    'sphere': 'sphere',
    'ball': 'sphere',
    'sports ball': 'sphere',
    'table': 'table',
    'dining table': 'table',
    'box': 'box',
    'crate': 'box',
    'carton': 'box',
    'container': 'box',
}


@dataclass
class DetectionCandidate:
    kind: str
    color: Optional[str]
    bbox: BoundingBox2D
    confidence: float
    source: str


class HybridYoloDetector:
    _model = None
    _loaded_model_path = ''
    _yolo_disabled = False
    _yolo_import_attempted = False

    def __init__(self) -> None:
        self.settings = get_settings()

    def detect(self, rgb_image_base64: Optional[str], scene_objects: list[SceneObject]) -> tuple[list[SceneObject], list[str], str]:
        debug: list[str] = []
        if not rgb_image_base64 or Image is None or cv2 is None or np is None:
            debug.append('缺少可用图像或视觉依赖，已回退到场景对象感知。')
            return self._scene_graph_with_confidence(scene_objects), debug, 'scene_graph_fallback'

        image = decode_image(rgb_image_base64)
        detections: list[DetectionCandidate] = []
        detections.extend(self._yolo_detect(image, debug))
        detections.extend(self._shape_detect(image, debug))

        if not detections:
            debug.append('YOLO/轮廓检测未找到目标，已回退到场景对象感知。')
            return self._scene_graph_with_confidence(scene_objects), debug, 'scene_graph_fallback'

        associated = associate_detections(scene_objects, detections)
        if not associated:
            debug.append('检测结果无法和场景对象关联，已回退到场景对象感知。')
            return self._scene_graph_with_confidence(scene_objects), debug, 'scene_graph_fallback'

        debug.append(f'视觉检测候选数: {len(detections)}，关联成功: {len(associated)}。')
        return associated, debug, 'yolo_hybrid'

    def _yolo_detect(self, image, debug: list[str]) -> list[DetectionCandidate]:
        global YOLO

        if HybridYoloDetector._yolo_disabled:
            debug.append('YOLO 当前已禁用，直接使用轻量视觉回退。')
            return []
        if YOLO is None and not HybridYoloDetector._yolo_import_attempted:
            HybridYoloDetector._yolo_import_attempted = True
            try:
                os.environ.setdefault('YOLO_CONFIG_DIR', str(Path(self.settings.vision_model_path).resolve().parents[2] if 'weights' in self.settings.vision_model_path else Path.cwd()))
                from ultralytics import YOLO as ImportedYOLO  # type: ignore
                YOLO = ImportedYOLO
            except Exception:  # pragma: no cover
                HybridYoloDetector._yolo_disabled = True
                debug.append('ultralytics 当前不可用，已跳过 YOLO 检测。')
                return []
        if YOLO is None:
            debug.append('ultralytics 未安装，跳过 YOLO 检测。')
            return []

        model_path = self.settings.vision_model_path
        if not Path(model_path).exists():
            debug.append(f'指定的视觉模型不存在，已跳过 YOLO: {model_path}')
            return []

        try:
            if HybridYoloDetector._model is None or HybridYoloDetector._loaded_model_path != model_path:
                HybridYoloDetector._model = YOLO(model_path)
                HybridYoloDetector._loaded_model_path = model_path
            results = HybridYoloDetector._model.predict(source=image, verbose=False, conf=self.settings.vision_confidence, imgsz=self.settings.vision_image_size)
        except Exception as exc:  # pragma: no cover
            HybridYoloDetector._yolo_disabled = True
            debug.append(f'YOLO 推理不可用，已禁用本轮后续调用: {exc.__class__.__name__}')
            return []

        detections: list[DetectionCandidate] = []
        for result in results:
            boxes = getattr(result, 'boxes', None)
            names = normalize_name_map(getattr(result, 'names', {}))
            if boxes is None:
                continue
            for box in boxes:
                cls_idx = int(box.cls[0])
                raw_name = names.get(cls_idx, '')
                mapped = map_detection_name(raw_name)
                if not mapped:
                    continue
                xyxy = box.xyxy[0].tolist()
                detections.append(
                    DetectionCandidate(
                        kind=mapped,
                        color=None,
                        bbox=BoundingBox2D(x=float(xyxy[0]), y=float(xyxy[1]), width=float(xyxy[2] - xyxy[0]), height=float(xyxy[3] - xyxy[1])),
                        confidence=float(box.conf[0]),
                        source='yolo',
                    )
                )
        if detections:
            debug.append(f'YOLO 使用模型 {Path(model_path).name} 检测到 {len(detections)} 个候选。')
        return detections

    def _shape_detect(self, image, debug: list[str]) -> list[DetectionCandidate]:
        hsv = cv2.cvtColor(image, cv2.COLOR_RGB2HSV)
        color_ranges = {
            'red': [((0, 100, 80), (10, 255, 255)), ((160, 100, 80), (179, 255, 255))],
            'green': [((35, 60, 60), (85, 255, 255))],
            'blue': [((90, 70, 60), (130, 255, 255))],
            'yellow': [((18, 80, 80), (35, 255, 255))],
            'orange': [((10, 90, 90), (20, 255, 255))],
            'purple': [((130, 70, 50), (155, 255, 255))],
            'teal': [((80, 50, 50), (95, 255, 255))],
            'brown': [((8, 60, 40), (22, 210, 150))],
            'beige': [((12, 20, 150), (28, 90, 255))],
        }
        detections: list[DetectionCandidate] = []
        for color_name, ranges in color_ranges.items():
            mask = None
            for lower, upper in ranges:
                current = cv2.inRange(hsv, np.array(lower, dtype=np.uint8), np.array(upper, dtype=np.uint8))
                mask = current if mask is None else cv2.bitwise_or(mask, current)
            if mask is None:
                continue
            mask = cv2.medianBlur(mask, 5)
            contours, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
            for contour in contours:
                area = cv2.contourArea(contour)
                if area < 120:
                    continue
                x, y, w, h = cv2.boundingRect(contour)
                approx = cv2.approxPolyDP(contour, 0.04 * cv2.arcLength(contour, True), True)
                kind = classify_shape(len(approx), w, h)
                detections.append(
                    DetectionCandidate(
                        kind=kind,
                        color=color_name,
                        bbox=BoundingBox2D(x=float(x), y=float(y), width=float(w), height=float(h)),
                        confidence=min(0.92, 0.55 + area / 4000.0),
                        source='shape',
                    )
                )
        if detections:
            debug.append(f'轮廓识别检测到 {len(detections)} 个彩色几何候选。')
        return detections

    def _scene_graph_with_confidence(self, scene_objects: list[SceneObject]) -> list[SceneObject]:
        normalized: list[SceneObject] = []
        for item in scene_objects:
            copied = item.model_copy(deep=True)
            if copied.pose6d is None:
                copied.pose6d = Pose6D(position=copied.position, orientation=Quaternion())
            copied.confidence = copied.confidence or 1.0
            normalized.append(copied)
        return normalized


def decode_image(rgb_image_base64: str):
    if ',' in rgb_image_base64:
        rgb_image_base64 = rgb_image_base64.split(',', 1)[1]
    raw = base64.b64decode(rgb_image_base64)
    image = Image.open(io.BytesIO(raw)).convert('RGB')
    return np.array(image)


def classify_shape(vertex_count: int, width: int, height: int) -> str:
    aspect = width / max(height, 1)
    if vertex_count <= 3:
        return 'pyramid'
    if vertex_count == 4:
        return 'cube' if 0.75 <= aspect <= 1.25 else 'box'
    if vertex_count >= 8 and 0.8 <= aspect <= 1.2:
        return 'sphere'
    return 'cylinder'


def associate_detections(scene_objects: list[SceneObject], detections: list[DetectionCandidate]) -> list[SceneObject]:
    matched: list[SceneObject] = []
    used_ids: set[str] = set()
    for detection in sorted(detections, key=lambda item: item.confidence, reverse=True):
        candidate = best_scene_match(scene_objects, detection, used_ids)
        if candidate is None:
            continue
        enriched = candidate.model_copy(deep=True)
        enriched.bbox2d = detection.bbox
        enriched.confidence = round(detection.confidence, 3)
        if enriched.pose6d is None:
            enriched.pose6d = Pose6D(position=enriched.position, orientation=Quaternion())
        matched.append(enriched)
        used_ids.add(enriched.id)
    for item in scene_objects:
        if item.id in used_ids:
            continue
        if item.kind in {'robot'}:
            continue
        copied = item.model_copy(deep=True)
        copied.confidence = copied.confidence or 0.35
        if copied.pose6d is None:
            copied.pose6d = Pose6D(position=copied.position, orientation=Quaternion())
        matched.append(copied)
    return matched


def best_scene_match(scene_objects: list[SceneObject], detection: DetectionCandidate, used_ids: set[str]) -> Optional[SceneObject]:
    best = None
    best_score = -1.0
    detection_kind = normalize_kind(detection.kind)
    for item in scene_objects:
        if item.id in used_ids:
            continue
        score = 0.0
        item_kind = normalize_kind(item.kind)
        if detection_kind == item_kind:
            score += 2.2
        elif detection_kind == 'object' and item_kind in {'apple', 'cube', 'pyramid', 'cylinder', 'sphere'}:
            score += 1.1
        if detection.color and item.color == detection.color:
            score += 1.3
        if item.kind == 'table' and detection.kind == 'box':
            score -= 1.0
        if item.kind == 'box' and detection.kind == 'table':
            score -= 1.0
        if score > best_score:
            best = item
            best_score = score
    return best if best_score > 0.5 else None


def normalize_kind(kind: str) -> str:
    if kind in {'cube', 'pyramid', 'cylinder', 'sphere', 'apple', 'table', 'box'}:
        return kind
    return 'object'


def normalize_name_map(names) -> dict[int, str]:
    if isinstance(names, dict):
        return {int(key): str(value) for key, value in names.items()}
    if isinstance(names, list):
        return {index: str(value) for index, value in enumerate(names)}
    return {}


def map_detection_name(name: str) -> Optional[str]:
    normalized = ' '.join(str(name).lower().replace('_', ' ').replace('-', ' ').split())
    if normalized in CLASS_ALIASES:
        return CLASS_ALIASES[normalized]
    if 'table' in normalized:
        return 'table'
    if any(token in normalized for token in ('box', 'crate', 'carton', 'container')):
        return 'box'
    if any(token in normalized for token in ('sphere', 'ball')):
        return 'sphere'
    if 'cylinder' in normalized:
        return 'cylinder'
    if any(token in normalized for token in ('triangle', 'pyramid')):
        return 'pyramid'
    if any(token in normalized for token in ('cube', 'block')):
        return 'cube'
    if any(token in normalized for token in ('apple', 'orange')):
        return 'apple'
    return None

