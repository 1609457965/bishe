from __future__ import annotations

import uuid
from math import hypot
from time import perf_counter

from .evaluation import ExperimentLogger
from .llm_parser import DeepSeekInstructionParser
from .models import BackendSummary, EvaluationMetrics, ExperimentRecord, PlanRequest, PlanResponse, SceneObject, TaskIntent
from .perception import PerceptionService
from .planner import build_motion_plan
from .simulation import SimulationAdapter

MOVABLE_KINDS = {"apple", "cube", "pyramid", "cylinder", "sphere"}


class PlanningPipeline:
    def __init__(self) -> None:
        self.perception = PerceptionService()
        self.parser = DeepSeekInstructionParser()
        self.simulation = SimulationAdapter()
        self.logger = ExperimentLogger()

    def run(self, request: PlanRequest) -> PlanResponse:
        started = perf_counter()
        perception = self.perception.perceive(request)
        intent, parser_reasoning, parser_latency_ms, parser_backend = self.parser.parse(request.instruction, perception.detectedObjects)

        candidates = select_candidates(perception.detectedObjects, intent)
        perception.matchedCandidates = candidates
        if not candidates:
            raise ValueError("没有找到符合条件的目标物体。")

        selected = select_target(candidates, intent)
        planning_started = perf_counter()
        motion_plan, planning_reasoning = build_motion_plan(perception.detectedObjects, selected, intent)
        planning_latency_ms = round((perf_counter() - planning_started) * 1000, 3)

        metrics = EvaluationMetrics(
            totalLatencyMs=round((perf_counter() - started) * 1000, 3),
            parserLatencyMs=parser_latency_ms,
            perceptionLatencyMs=perception.timingMs or 0.0,
            planningLatencyMs=planning_latency_ms,
            pathLength=round(path_length(motion_plan.pathToPick) + path_length(motion_plan.pathToPlace), 3),
            matchedCandidateCount=len(candidates),
            ikSuccess=bool(motion_plan.armPickTrajectory and motion_plan.armPlaceTrajectory),
            collisionFree=motion_plan.collisionCheck.collisionFree,
        )
        run_id = uuid.uuid4().hex[:12]
        response = PlanResponse(
            intent=intent,
            perception=perception,
            motionPlan=motion_plan,
            reasoning=[*parser_reasoning, *perception.detectorDebug, *planning_reasoning, f"选中目标: {selected.id}。"],
            backends=BackendSummary(
                languageModel=parser_backend,
                perception=perception.source,
                manipulator="smoothed_base_astar_plus_planar_ik",
            ),
            metrics=metrics,
            experiment=ExperimentRecord(runId=run_id, logFile="", artifactFiles=[]),
        )
        artifacts = self.simulation.export(response, run_id)
        response.experiment = self.logger.record(run_id, response, artifacts)
        return response


def select_candidates(scene_objects: list[SceneObject], intent: TaskIntent) -> list[SceneObject]:
    movable = [obj for obj in scene_objects if obj.kind in MOVABLE_KINDS]
    supports = [obj for obj in scene_objects if obj.kind in {"table", "box"}]
    if intent.objectKind != "object":
        movable = [obj for obj in movable if obj.kind == intent.objectKind]
    if intent.color:
        movable = [obj for obj in movable if obj.color == intent.color]
    if intent.targetLabel:
        exact = [obj for obj in movable if obj.id == intent.targetLabel or obj.label == intent.targetLabel]
        if exact:
            movable = exact
    if intent.sourceAnchor:
        support = match_anchor(intent.sourceAnchor, supports)
        if support is not None:
            movable = [obj for obj in movable if getattr(obj, "supportId", None) == support.id]
    return movable


def select_target(candidates: list[SceneObject], intent: TaskIntent) -> SceneObject:
    if not intent.sizeQualifier:
        return candidates[0]
    ordered = sorted(candidates, key=lambda item: item.radius or max(item.width or 0.0, item.depth or 0.0, item.height or 0.0))
    return ordered[-1] if intent.sizeQualifier == "largest" else ordered[0]


def path_length(path: list) -> float:
    distance = 0.0
    for index in range(len(path) - 1):
        current = path[index]
        nxt = path[index + 1]
        distance += hypot(nxt.x - current.x, nxt.z - current.z)
    return distance
