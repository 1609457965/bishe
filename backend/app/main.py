from __future__ import annotations

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

from .config import get_settings
from .models import PerceiveRequest, PerceptionSummary, PlanRequest, PlanResponse
from .perception import PerceptionService
from .pipeline import PlanningPipeline

app = FastAPI(title="Robot Grasp Planner", version="0.2.0")
settings = get_settings()
planning_pipeline = PlanningPipeline()
perception_service = PerceptionService()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "language_model": "deepseek" if settings.deepseek_api_key else "rule_fallback",
        "vision_backend": settings.vision_backend,
    }


@app.post("/api/perceive", response_model=PerceptionSummary)
def perceive(request: PerceiveRequest) -> PerceptionSummary:
    try:
        return perception_service.perceive(request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/api/plan", response_model=PlanResponse)
def plan(request: PlanRequest) -> PlanResponse:
    try:
        return planning_pipeline.run(request)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=500, detail=str(exc)) from exc
