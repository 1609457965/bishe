from __future__ import annotations

import json
import time
from typing import Union
from urllib import request as urllib_request

from .config import get_settings
from .models import PerceiveRequest, PerceptionSummary, PlanRequest, Pose6D, Quaternion, SceneObject
from .vision_yolo import HybridYoloDetector

PerceptionRequest = Union[PlanRequest, PerceiveRequest]


class PerceptionService:
    def __init__(self) -> None:
        self.settings = get_settings()
        self.hybrid_detector = HybridYoloDetector()

    def perceive(self, request: PerceptionRequest) -> PerceptionSummary:
        started = time.perf_counter()
        backend = request.perception_backend or self.settings.vision_backend
        if backend == "remote_rgbd" and self.settings.vision_service_url:
            objects = self._call_remote_service(request)
            return PerceptionSummary(
                source="remote_rgbd",
                detectedObjects=objects,
                timingMs=elapsed_ms(started),
                rgbImagePath=request.rgb_image_path,
                depthImagePath=request.depth_image_path,
                detectorDebug=["使用远程 RGBD 视觉服务。"],
            )
        if backend == "yolo":
            objects, debug, source = self.hybrid_detector.detect(request.rgb_image_base64, request.scene_objects)
            return PerceptionSummary(
                source=source,
                detectedObjects=objects,
                timingMs=elapsed_ms(started),
                rgbImagePath=request.rgb_image_path,
                depthImagePath=request.depth_image_path,
                detectorDebug=debug,
            )

        objects = self._scene_graph_objects(request.scene_objects)
        return PerceptionSummary(
            source="scene_graph",
            detectedObjects=objects,
            timingMs=elapsed_ms(started),
            rgbImagePath=request.rgb_image_path,
            depthImagePath=request.depth_image_path,
            detectorDebug=["使用场景图直接感知。"],
        )

    def _scene_graph_objects(self, scene_objects: list[SceneObject]) -> list[SceneObject]:
        normalized: list[SceneObject] = []
        for item in scene_objects:
            data = item.model_copy(deep=True)
            if data.pose6d is None:
                data.pose6d = Pose6D(position=data.position, orientation=Quaternion())
            if data.confidence is None:
                data.confidence = 1.0
            normalized.append(data)
        return normalized

    def _call_remote_service(self, plan_request: PerceptionRequest) -> list[SceneObject]:
        payload = {
            "rgb_image_path": plan_request.rgb_image_path,
            "depth_image_path": plan_request.depth_image_path,
            "rgb_image_base64": plan_request.rgb_image_base64,
            "depth_image_base64": plan_request.depth_image_base64,
            "camera_intrinsics": plan_request.camera_intrinsics.model_dump() if plan_request.camera_intrinsics else None,
        }
        http_request = urllib_request.Request(
            self.settings.vision_service_url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urllib_request.urlopen(http_request, timeout=20) as response:  # noqa: S310
            body = json.loads(response.read().decode("utf-8"))
        return [SceneObject(**item) for item in body.get("detected_objects", [])]


def elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 3)
