from __future__ import annotations

import json
from pathlib import Path

from .config import get_settings
from .models import ExperimentRecord, PlanResponse


class ExperimentLogger:
    def __init__(self) -> None:
        settings = get_settings()
        self.log_dir = Path(settings.experiment_log_dir)
        self.log_dir.mkdir(parents=True, exist_ok=True)
        self.log_file = self.log_dir / "task_runs.jsonl"

    def record(self, run_id: str, response: PlanResponse, artifacts: list[str]) -> ExperimentRecord:
        record = {
            "run_id": run_id,
            "intent": response.intent.model_dump(),
            "perception": response.perception.model_dump(),
            "motion_plan": response.motionPlan.model_dump(),
            "backends": response.backends.model_dump(),
            "metrics": response.metrics.model_dump(),
            "reasoning": response.reasoning,
            "artifacts": artifacts,
        }
        with self.log_file.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        return ExperimentRecord(runId=run_id, logFile=str(self.log_file), artifactFiles=artifacts)
