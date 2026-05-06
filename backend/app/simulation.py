from __future__ import annotations

import json
from pathlib import Path

from .models import PlanResponse


class SimulationAdapter:
    def __init__(self) -> None:
        self.artifact_dir = Path("backend/logs") / "artifacts"

    def export(self, response: PlanResponse, run_id: str) -> list[str]:
        self.artifact_dir.mkdir(parents=True, exist_ok=True)
        planner_path = self.artifact_dir / f"{run_id}-planner.json"
        planner_path.write_text(
            json.dumps(build_local_artifact_payload(response), ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        return [str(planner_path)]


def build_local_artifact_payload(response: PlanResponse) -> dict:
    return {
        "backend": "local_artifact",
        "selected_object": response.motionPlan.selectedObjectId,
        "base_path_pick": [node.model_dump() for node in response.motionPlan.pathToPick],
        "base_path_place": [node.model_dump() for node in response.motionPlan.pathToPlace],
        "arm_pick": [joint.model_dump() for joint in response.motionPlan.armPickTrajectory],
        "arm_place": [joint.model_dump() for joint in response.motionPlan.armPlaceTrajectory],
        "pick_base_yaw": response.motionPlan.pickBaseYaw,
        "place_base_yaw": response.motionPlan.placeBaseYaw,
        "collision_free": response.motionPlan.collisionCheck.collisionFree,
        "metrics": response.metrics.model_dump(),
    }
