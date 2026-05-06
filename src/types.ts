export type ObjectKind = 'apple' | 'cube' | 'pyramid' | 'cylinder' | 'sphere' | 'table' | 'box' | 'robot';
export type MovableKind = 'apple' | 'cube' | 'pyramid' | 'cylinder' | 'sphere' | 'object';
export type SizeQualifier = 'largest' | 'smallest';

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface BoundingBox2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SceneObject {
  id: string;
  kind: ObjectKind;
  label: string;
  color?: string;
  shape?: string;
  tableShape?: 'round' | 'square';
  radius?: number;
  width?: number;
  depth?: number;
  height?: number;
  confidence?: number;
  position: Vec3;
  bbox2d?: BoundingBox2D;
  tags?: string[];
  supportId?: string;
  lidClosed?: boolean;
  containedItemIds?: string[];
}

export interface TaskIntent {
  action: 'pick_and_place';
  objectKind: MovableKind;
  rawInstruction?: string;
  color?: string;
  sizeQualifier?: SizeQualifier;
  sourceAnchor?: string;
  targetContainer?: string;
  placementRelation?: 'inside' | 'near';
  targetLabel?: string;
}

export interface PerceptionSummary {
  source?: string;
  detectedObjects: SceneObject[];
  matchedCandidates: SceneObject[];
  timingMs?: number;
  rgbImagePath?: string;
  depthImagePath?: string;
  detectorDebug?: string[];
}

export interface PathNode {
  x: number;
  z: number;
}

export interface ArmJointTarget {
  stage: string;
  baseYaw: number;
  shoulder: number;
  elbow: number;
  wrist: number;
  gripper: number;
}

export interface CollisionCheck {
  collisionFree: boolean;
  checkedAgainst: string[];
  minClearance?: number;
}

export interface MotionPlan {
  selectedObjectId: string;
  sourceTableId: string;
  targetBoxId: string;
  pickPose: PathNode;
  placePose: PathNode;
  pathToPick: PathNode[];
  pathToPlace: PathNode[];
  pickBaseYaw: number;
  placeBaseYaw: number;
  armPickTrajectory: ArmJointTarget[];
  armPlaceTrajectory: ArmJointTarget[];
  collisionCheck: CollisionCheck;
}

export interface BackendSummary {
  languageModel: string;
  perception: string;
  manipulator: string;
}

export interface EvaluationMetrics {
  totalLatencyMs: number;
  parserLatencyMs: number;
  perceptionLatencyMs: number;
  planningLatencyMs: number;
  pathLength: number;
  matchedCandidateCount: number;
  ikSuccess: boolean;
  collisionFree: boolean;
}

export interface ExperimentRecord {
  runId: string;
  logFile: string;
  artifactFiles: string[];
}

export interface PlanResponse {
  source: 'backend' | 'fallback';
  intent: TaskIntent;
  perception: PerceptionSummary;
  motionPlan: MotionPlan;
  reasoning: string[];
  backends?: BackendSummary;
  metrics?: EvaluationMetrics;
  experiment?: ExperimentRecord;
}

export interface EyeDetectionOverlay {
  id: string;
  label: string;
  kind: ObjectKind;
  color?: string;
  confidence?: number;
  bbox2d: BoundingBox2D;
  isCandidate: boolean;
  isSelected: boolean;
  isTargetBox: boolean;
  isSourceTable: boolean;
}
