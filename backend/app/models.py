from __future__ import annotations

from typing import Literal, Optional

from pydantic import BaseModel, Field

ObjectKind = Literal[
    "apple",
    "cube",
    "pyramid",
    "cylinder",
    "sphere",
    "table",
    "box",
    "robot",
]
MovableKind = Literal["apple", "cube", "pyramid", "cylinder", "sphere", "object"]
TableShape = Literal["round", "square"]
SizeQualifier = Literal["largest", "smallest"]
PlacementRelation = Literal["inside", "near"]


class Vec3(BaseModel):
    x: float
    y: float
    z: float


class Quaternion(BaseModel):
    x: float = 0.0
    y: float = 0.0
    z: float = 0.0
    w: float = 1.0


class Pose6D(BaseModel):
    position: Vec3
    orientation: Quaternion = Field(default_factory=Quaternion)
    frameId: str = "world"


class BoundingBox2D(BaseModel):
    x: float
    y: float
    width: float
    height: float


class CameraIntrinsics(BaseModel):
    fx: float
    fy: float
    cx: float
    cy: float
    width: int
    height: int


class SceneObject(BaseModel):
    id: str
    kind: ObjectKind
    label: str
    color: Optional[str] = None
    shape: Optional[str] = None
    tableShape: Optional[TableShape] = None
    radius: Optional[float] = None
    width: Optional[float] = None
    depth: Optional[float] = None
    height: Optional[float] = None
    confidence: Optional[float] = None
    position: Vec3
    pose6d: Optional[Pose6D] = None
    bbox2d: Optional[BoundingBox2D] = None
    tags: Optional[list[str]] = None
    supportId: Optional[str] = None
    lidClosed: Optional[bool] = None
    containedItemIds: Optional[list[str]] = None


class TaskIntent(BaseModel):
    action: Literal["pick_and_place"] = "pick_and_place"
    objectKind: MovableKind = "object"
    rawInstruction: str = ""
    color: Optional[str] = None
    sizeQualifier: Optional[SizeQualifier] = None
    sourceAnchor: Optional[str] = None
    targetContainer: Optional[str] = None
    placementRelation: PlacementRelation = "inside"
    targetLabel: Optional[str] = None


class PerceptionSummary(BaseModel):
    source: str
    detectedObjects: list[SceneObject]
    matchedCandidates: list[SceneObject] = Field(default_factory=list)
    timingMs: Optional[float] = None
    rgbImagePath: Optional[str] = None
    depthImagePath: Optional[str] = None
    detectorDebug: list[str] = Field(default_factory=list)


class PathNode(BaseModel):
    x: float
    z: float


class ArmJointTarget(BaseModel):
    stage: str
    baseYaw: float
    shoulder: float
    elbow: float
    wrist: float
    gripper: float


class CollisionCheck(BaseModel):
    collisionFree: bool
    checkedAgainst: list[str]
    minClearance: Optional[float] = None


class MotionPlan(BaseModel):
    selectedObjectId: str
    sourceTableId: str
    targetBoxId: str
    pickPose: PathNode
    placePose: PathNode
    pathToPick: list[PathNode]
    pathToPlace: list[PathNode]
    pickBaseYaw: float
    placeBaseYaw: float
    armPickTrajectory: list[ArmJointTarget]
    armPlaceTrajectory: list[ArmJointTarget]
    collisionCheck: CollisionCheck


class BackendSummary(BaseModel):
    languageModel: str
    perception: str
    manipulator: str


class EvaluationMetrics(BaseModel):
    totalLatencyMs: float
    parserLatencyMs: float
    perceptionLatencyMs: float
    planningLatencyMs: float
    pathLength: float
    matchedCandidateCount: int
    ikSuccess: bool
    collisionFree: bool


class ExperimentRecord(BaseModel):
    runId: str
    logFile: str
    artifactFiles: list[str] = Field(default_factory=list)


class PlanRequest(BaseModel):
    instruction: str = Field(min_length=1)
    scene_objects: list[SceneObject] = Field(default_factory=list)
    rgb_image_path: Optional[str] = None
    depth_image_path: Optional[str] = None
    rgb_image_base64: Optional[str] = None
    depth_image_base64: Optional[str] = None
    camera_intrinsics: Optional[CameraIntrinsics] = None
    parser_backend: str = "deepseek"
    perception_backend: str = "yolo"


class PerceiveRequest(BaseModel):
    scene_objects: list[SceneObject] = Field(default_factory=list)
    rgb_image_path: Optional[str] = None
    depth_image_path: Optional[str] = None
    rgb_image_base64: Optional[str] = None
    depth_image_base64: Optional[str] = None
    camera_intrinsics: Optional[CameraIntrinsics] = None
    perception_backend: str = "yolo"


class PlanResponse(BaseModel):
    intent: TaskIntent
    perception: PerceptionSummary
    motionPlan: MotionPlan
    reasoning: list[str]
    backends: BackendSummary
    metrics: EvaluationMetrics
    experiment: ExperimentRecord
