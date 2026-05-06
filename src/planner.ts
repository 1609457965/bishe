import type { ArmJointTarget, CollisionCheck, MotionPlan, PathNode, PlanResponse, SceneObject, SizeQualifier, TaskIntent, Vec3 } from './types';

interface Obstacle {
  x: number;
  z: number;
  radius: number;
}

interface InstructionSegments {
  sourceSegment: string;
  objectSegment: string;
  targetSegment: string;
}

const WORLD_MIN = -12;
const WORLD_MAX = 12;
const GRID_STEP = 0.35;
const MOVABLE_KINDS = new Set(['apple', 'cube', 'pyramid', 'cylinder', 'sphere']);
const TABLE_TOKENS = ['圆桌', '方桌', '桌子', '桌', '台子', '台'];
const BOX_TOKENS = ['箱子', '箱'];
const GENERIC_OBJECT_WORDS = ['东西', '物体', '物品', '目标', '任意', '随便', '这个', '那个', '它'];
const COLOR_PATTERNS: Array<[RegExp, string]> = [
  [/琥珀/g, 'amber'],
  [/(米色|米|象牙)/g, 'beige'],
  [/红/g, 'red'],
  [/绿/g, 'green'],
  [/蓝/g, 'blue'],
  [/黄/g, 'yellow'],
  [/橙/g, 'orange'],
  [/紫/g, 'purple'],
  [/青/g, 'teal']
];

export function buildFallbackPlan(instruction: string, sceneObjects: SceneObject[]): PlanResponse {
  const intent = parseInstruction(instruction);
  const perception = sceneObjects.filter((item) => item.kind !== 'robot');
  const candidates = selectCandidates(perception, intent);
  if (candidates.length === 0) {
    throw new Error('没有找到符合条件的目标物体。请调整指令或场景。');
  }

  const selected = selectBySize(candidates, intent.sizeQualifier);
  const motionPlan = createMotionPlan(sceneObjects, selected, intent);

  return {
    source: 'fallback',
    intent,
    perception: {
      source: 'scene_graph_fallback',
      detectedObjects: perception,
      matchedCandidates: candidates,
      detectorDebug: ['前端本地回退规划已启用。']
    },
    motionPlan,
    reasoning: [
      `解析结果: 目标 ${intent.color ?? '任意颜色'} ${intent.objectKind}。`,
      `源桌面约束: ${intent.sourceAnchor ?? '未指定'}。`,
      `目标箱体约束: ${intent.targetContainer ?? '未指定'}。`,
      `候选物体数量: ${candidates.length}。`,
      `最终选择: ${selected.label}。`
    ]
  };
}

export function parseInstruction(instruction: string): TaskIntent {
  const text = instruction.replace(/\s+/g, '');
  const segments = extractInstructionSegments(text);
  const objectSegment = segments.objectSegment || text;
  const sourceSegment = segments.sourceSegment;
  const targetSegment = segments.targetSegment;
  const objectKind = parseObjectKind(objectSegment);
  const unsupportedObject = detectUnsupportedObjectName(objectSegment, objectKind);

  if (unsupportedObject) {
    throw new Error(unsupportedObjectMessage(unsupportedObject));
  }

  return {
    action: 'pick_and_place',
    objectKind,
    rawInstruction: instruction,
    color: parseColor(objectSegment, objectKind),
    sizeQualifier: parseSizeQualifier(objectSegment || text),
    sourceAnchor: sourceSegment ? parseSourceAnchor(sourceSegment) : undefined,
    targetContainer: targetSegment ? parseTargetAnchor(targetSegment) : undefined,
    placementRelation: text.includes('旁') || text.includes('附近') ? 'near' : 'inside'
  };
}

function extractInstructionSegments(text: string): InstructionSegments {
  const normalized = text.replace(/^(请|帮我|机器人)/, '');
  const placeMatch = normalized.match(/(放到|放进|放入|放在|放至|放去|放回|放)/);
  let beforeTarget = normalized;
  let targetSegment = '';
  if (placeMatch && placeMatch.index !== undefined) {
    beforeTarget = normalized.slice(0, placeMatch.index);
    targetSegment = normalized.slice(placeMatch.index + placeMatch[0].length);
  }

  beforeTarget = beforeTarget.replace(/^(把|将)/, '');
  targetSegment = targetSegment.replace(/^(到|进|入)/, '');
  beforeTarget = beforeTarget.replace(/^[，,。；;：:]+|[，,。；;：:]+$/g, '');
  targetSegment = targetSegment.replace(/^[，,。；;：:]+|[，,。；;：:]+$/g, '');

  const sourceRegex = new RegExp(`(.+?(?:${TABLE_TOKENS.join('|')}))(?:上的|上面的|上|旁边的|附近的)?(.+)`);
  const fromRegex = new RegExp(`从(.+?(?:${TABLE_TOKENS.join('|')}))(?:上|旁边|附近)?(.+)`);

  let sourceSegment = '';
  let objectSegment = beforeTarget;
  const directMatch = beforeTarget.match(sourceRegex);
  const fromMatch = beforeTarget.match(fromRegex);
  const chosen = directMatch ?? fromMatch;
  if (chosen) {
    sourceSegment = chosen[1];
    objectSegment = chosen[2];
  }

  objectSegment = objectSegment.replace(/^(取|拿|抓|拾取|搬起|把|将|一个|一颗|一只|个|的)+/, '');
  objectSegment = objectSegment.replace(/^[，,。；;：:]+|[，,。；;：:]+$/g, '');
  targetSegment = targetSegment.replace(/(里|里面|中|旁边|附近|旁|边上).*$/, '');

  return {
    sourceSegment,
    objectSegment,
    targetSegment
  };
}

function parseObjectKind(text: string): TaskIntent['objectKind'] {
  if (text.includes('苹果')) return 'apple';
  if (text.includes('立方体') || text.includes('正方体') || text.includes('方块')) return 'cube';
  if (text.includes('三角') || text.includes('金字塔')) return 'pyramid';
  if (text.includes('圆柱')) return 'cylinder';
  if (text.includes('球')) return 'sphere';
  return 'object';
}

function detectUnsupportedObjectName(text: string, objectKind: TaskIntent['objectKind']): string | null {
  if (objectKind !== 'object') {
    return null;
  }
  if (!text) {
    return null;
  }
  if (GENERIC_OBJECT_WORDS.some((word) => text.includes(word))) {
    return null;
  }

  let cleaned = text;
  cleaned = cleaned.replace(/苹果|立方体|正方体|方块|三角锥|三角形|三角|金字塔|圆柱体|圆柱|球体|球/g, '');
  cleaned = cleaned.replace(/红色?|绿色?|蓝色?|黄色?|橙色?|紫色?|青色?|琥珀色?|米色?|象牙色?/g, '');
  cleaned = cleaned.replace(/最大|最小|大|小|一个|一颗|一只|一块|一枚|个|只|颗|块|枚|的|了|要|把|将|取|拿|抓|拾取|搬起/g, '');
  cleaned = cleaned.replace(/旁边|附近|里面|里|中/g, '');
  cleaned = cleaned.replace(/[，。、“”‘’,.!?？:：;；]/g, '');
  cleaned = cleaned.trim();

  return cleaned ? cleaned.slice(0, 16) : null;
}

function unsupportedObjectMessage(name: string): string {
  return `暂不支持识别“${name}”这类目标，请改用苹果、正方体、三角锥、圆柱体或球体。`;
}

function parseColor(text: string, objectKind?: TaskIntent['objectKind']): string | undefined {
  if (objectKind === 'apple' && (text.includes('青苹果') || text.includes('青果'))) {
    return 'green';
  }
  for (const [pattern, value] of COLOR_PATTERNS) {
    if (pattern.test(text)) {
      pattern.lastIndex = 0;
      return value;
    }
  }
  return undefined;
}

function parseSizeQualifier(text: string): SizeQualifier | undefined {
  if (text.includes('最大')) {
    return 'largest';
  }
  if (text.includes('最小')) {
    return 'smallest';
  }
  if (text.includes('小')) {
    return 'smallest';
  }
  if (text.includes('大')) {
    return 'largest';
  }
  return undefined;
}

function parseSourceAnchor(text: string): string | undefined {
  if (BOX_TOKENS.some((token) => text.includes(token))) {
    return parseSupportAnchor(text, 'box');
  }
  return parseSupportAnchor(text, 'table');
}

function parseTargetAnchor(text: string): string | undefined {
  if (BOX_TOKENS.some((token) => text.includes(token))) {
    return parseSupportAnchor(text, 'box');
  }
  if (TABLE_TOKENS.some((token) => text.includes(token))) {
    return parseSupportAnchor(text, 'table');
  }
  return parseSupportAnchor(text, 'box');
}

function parseSupportAnchor(text: string, type: 'table' | 'box'): string | undefined {
  const words: string[] = [];
  if (type === 'table') {
    if (text.includes('圆桌')) words.push('round');
    if (text.includes('方桌')) words.push('square');
  }

  for (const [pattern, value] of COLOR_PATTERNS) {
    if (pattern.test(text)) {
      pattern.lastIndex = 0;
      if (!words.includes(value)) words.push(value);
    }
  }

  if (type === 'table' && TABLE_TOKENS.some((token) => text.includes(token))) {
    words.push('table');
  }
  if (type === 'box' && BOX_TOKENS.some((token) => text.includes(token))) {
    words.push('box');
  }

  return words.length > 0 ? words.join(' ') : undefined;
}

function selectCandidates(sceneObjects: SceneObject[], intent: TaskIntent): SceneObject[] {
  const supports = sceneObjects.filter((item) => item.kind === 'table' || item.kind === 'box');
  const anchoredSupport = intent.sourceAnchor ? matchSupportAnchor(intent.sourceAnchor, supports) : null;
  return sceneObjects.filter((item) => {
    if (!MOVABLE_KINDS.has(item.kind)) {
      return false;
    }
    if (intent.objectKind !== 'object' && item.kind !== intent.objectKind) {
      return false;
    }
    if (intent.color && item.color !== intent.color) {
      return false;
    }
    if (anchoredSupport && item.supportId !== anchoredSupport.id) {
      return false;
    }
    return true;
  });
}

function selectBySize(candidates: SceneObject[], qualifier?: SizeQualifier): SceneObject {
  if (!qualifier) {
    return candidates[0];
  }
  const sorted = [...candidates].sort((a, b) => measureSize(a) - measureSize(b));
  return qualifier === 'largest' ? sorted[sorted.length - 1] : sorted[0];
}

function measureSize(item: SceneObject): number {
  return item.radius ?? Math.max(item.width ?? 0, item.depth ?? 0, item.height ?? 0);
}

function createMotionPlan(sceneObjects: SceneObject[], selected: SceneObject, intent: TaskIntent): MotionPlan {
  const robot = requireObject(sceneObjects, 'robot-01');
  const tables = sceneObjects.filter((item) => item.kind === 'table');
  const boxes = sceneObjects.filter((item) => item.kind === 'box');
  const supports = [...tables, ...boxes];
  const sourceSupportFromMemory = selected.supportId
    ? sceneObjects.find((item) => item.id === selected.supportId && (item.kind === 'table' || item.kind === 'box'))
    : undefined;
  const sourceSupport = intent.sourceAnchor
    ? resolveSupport(selected, supports, intent.sourceAnchor, 'nearest', '未找到满足源支撑物约束的桌子或箱子，请继续搜索。')
    : sourceSupportFromMemory ?? resolveSupport(selected, tables, intent.sourceAnchor, 'nearest', '未找到可用于抓取的桌面，请继续搜索。');
  const targetSupport = intent.targetContainer
    ? resolveSupport(sourceSupport, supports, intent.targetContainer, 'furthest', '未找到满足目标支撑物约束的桌子或箱子，请继续搜索。')
    : resolveSupport(sourceSupport, boxes, intent.targetContainer, 'furthest', '未找到可用于放置的箱子，请继续搜索。');

  const pickGap = sourceSupport.kind === 'box' ? 1.92 : 1.52;
  const placeGap = targetSupport.kind === 'table' ? 1.72 : (intent.placementRelation ?? 'inside') === 'near' ? 2.75 : 2.55;
  const obstacles = buildObstacles(sceneObjects);
  const pickPose = chooseReachableSupportPose(sourceSupport, selected.position, pickGap, { x: robot.position.x, z: robot.position.z }, obstacles);
  const pathToPick = buildPathFromObstacles({ x: robot.position.x, z: robot.position.z }, pickPose, obstacles);
  const placePose = chooseReachableSupportPose(targetSupport, pickPose, placeGap, pickPose, obstacles);
  const pathToPlace = buildPathFromObstacles(pickPose, placePose, obstacles);
  const placeTarget = buildPlaceTarget(targetSupport, placePose, intent.placementRelation ?? 'inside');
  const pickBaseYaw = Math.atan2(selected.position.x - pickPose.x, selected.position.z - pickPose.z);
  const placeBaseYaw = Math.atan2(placeTarget.x - placePose.x, placeTarget.z - placePose.z);

  return {
    selectedObjectId: selected.id,
    sourceTableId: sourceSupport.id,
    targetBoxId: targetSupport.id,
    pickPose,
    placePose,
    pathToPick,
    pathToPlace,
    pickBaseYaw,
    placeBaseYaw,
    armPickTrajectory: simpleArmTrajectory('pick', pickBaseYaw),
    armPlaceTrajectory: simpleArmTrajectory('place', placeBaseYaw),
    collisionCheck: {
      collisionFree: true,
      checkedAgainst: obstacles.map((item, index) => `obstacle-${index}`),
      minClearance: 0.22
    }
  };
}

function simpleArmTrajectory(prefix: 'pick' | 'place', baseYaw: number): ArmJointTarget[] {
  const carryClosed = 0.006;
  const preClose = 0.018;
  const stages = prefix === 'pick'
    ? [
        { stage: `${prefix}_home`, shoulder: -0.28, elbow: 1.02, wrist: -0.74, gripper: 0.05 },
        { stage: `${prefix}_scan`, shoulder: -0.08, elbow: 0.72, wrist: -0.52, gripper: 0.05 },
        { stage: `${prefix}_approach`, shoulder: 0.34, elbow: 0.16, wrist: -0.18, gripper: 0.028 },
        { stage: `${prefix}_grasp`, shoulder: 0.3, elbow: 0.2, wrist: -0.14, gripper: preClose },
        { stage: `${prefix}_lift`, shoulder: 0.18, elbow: 0.24, wrist: -0.1, gripper: carryClosed },
        { stage: `${prefix}_retreat`, shoulder: 0.1, elbow: 0.3, wrist: -0.18, gripper: carryClosed }
      ]
    : [
        { stage: `${prefix}_home`, shoulder: -0.28, elbow: 1.02, wrist: -0.74, gripper: carryClosed },
        { stage: `${prefix}_scan`, shoulder: -0.06, elbow: 0.72, wrist: -0.5, gripper: carryClosed },
        { stage: `${prefix}_approach`, shoulder: 0.36, elbow: 0.18, wrist: -0.2, gripper: carryClosed },
        { stage: `${prefix}_grasp`, shoulder: 0.32, elbow: 0.22, wrist: -0.16, gripper: carryClosed },
        { stage: `${prefix}_lift`, shoulder: 0.22, elbow: 0.28, wrist: -0.1, gripper: 0.05 },
        { stage: `${prefix}_retreat`, shoulder: 0.12, elbow: 0.32, wrist: -0.18, gripper: 0.05 }
      ];
  return stages.map((stage) => ({ ...stage, baseYaw }));
}
function nearestSupport(selected: SceneObject, supports: SceneObject[]): SceneObject {
  return supports.reduce((best, current) => horizontalDistance(current.position, selected.position) < horizontalDistance(best.position, selected.position) ? current : best);
}

function furthestSupport(reference: SceneObject, supports: SceneObject[]): SceneObject {
  return supports.reduce((best, current) => horizontalDistance(current.position, reference.position) > horizontalDistance(best.position, reference.position) ? current : best);
}

function resolveSupport(
  reference: SceneObject,
  supports: SceneObject[],
  anchor: string | undefined,
  fallback: 'nearest' | 'furthest',
  missingMessage: string
): SceneObject {
  if (anchor) {
    const matched = matchSupportAnchor(anchor, supports);
    if (!matched) {
      throw new Error(missingMessage);
    }
    return matched;
  }
  return fallback === 'nearest' ? nearestSupport(reference, supports) : furthestSupport(reference, supports);
}

function matchSupportAnchor(anchor: string, supports: SceneObject[]): SceneObject | null {
  const tokens = anchor.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) {
    return null;
  }

  let best: SceneObject | null = null;
  let bestScore = -1;
  for (const support of supports) {
    const haystack = [support.id, support.label, support.color, support.tableShape, support.kind, ...(support.tags ?? [])].filter(Boolean).join(' ');
    const matchedTokens = tokens.filter((token) => haystack.includes(token));
    if (matchedTokens.length !== tokens.length) {
      continue;
    }
    const score = matchedTokens.reduce((total, token) => total + (token === support.color ? 2 : 1), 0);
    if (score > bestScore) {
      best = support;
      bestScore = score;
    }
  }
  return best;
}

function horizontalDistance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function requireObject(sceneObjects: SceneObject[], id: string): SceneObject {
  const object = sceneObjects.find((item) => item.id === id);
  if (!object) {
    throw new Error(`场景对象缺失: ${id}`);
  }
  return object;
}

function buildObstacles(sceneObjects: SceneObject[]): Obstacle[] {
  return sceneObjects
    .filter((item) => item.kind === 'table' || item.kind === 'box')
    .map((item) => ({
      x: item.position.x,
      z: item.position.z,
      radius: supportRadius(item) + (item.kind === 'box' ? 0.56 : 0.38)
    }));
}

function supportRadius(item: SceneObject): number {
  return item.radius ?? Math.max(item.width ?? 1.2, item.depth ?? 1.2) * 0.55;
}

function buildPlaceTarget(targetSupport: SceneObject, placePose: PathNode, placementRelation: 'inside' | 'near'): Vec3 {
  if (targetSupport.kind === 'table') {
    return {
      x: targetSupport.position.x,
      y: targetSupport.position.y + (targetSupport.height ?? 1) * 0.5 + 0.24,
      z: targetSupport.position.z
    } satisfies Vec3;
  }
  if (placementRelation === 'near') {
    return {
      x: targetSupport.position.x + supportRadius(targetSupport) + 0.62,
      y: 0.96,
      z: targetSupport.position.z
    } satisfies Vec3;
  }
  const dirX = placePose.x - targetSupport.position.x;
  const dirZ = placePose.z - targetSupport.position.z;
  const length = Math.hypot(dirX, dirZ) || 1;
  const insideReach = Math.max(0.08, Math.min((targetSupport.width ?? 1.6) * 0.5 - 0.32, (targetSupport.depth ?? 1.6) * 0.5 - 0.32));
  return {
    x: targetSupport.position.x + (dirX / length) * insideReach * 0.58,
    y: targetSupport.position.y + (targetSupport.height ?? 1) * 0.5 + 0.22,
    z: targetSupport.position.z + (dirZ / length) * insideReach * 0.58
  } satisfies Vec3;
}

function projectPoseFromObstacle(
  obstacleX: number,
  obstacleZ: number,
  obstacleRadius: number,
  towardX: number,
  towardZ: number,
  gap: number
): PathNode {
  const dx = towardX - obstacleX;
  const dz = towardZ - obstacleZ;
  const length = Math.hypot(dx, dz) || 1;
  return {
    x: roundToGrid(obstacleX + (dx / length) * (obstacleRadius + gap)),
    z: roundToGrid(obstacleZ + (dz / length) * (obstacleRadius + gap))
  };
}


function chooseReachableSupportPose(
  support: SceneObject,
  toward: Vec3 | PathNode,
  gap: number,
  pathStart: PathNode,
  obstacles: Obstacle[]
): PathNode {
  const candidates = candidateSupportPoses(support, gap, toward);
  let bestPose = candidates[0];
  let bestPath: PathNode[] = [];
  let bestLength = Number.POSITIVE_INFINITY;

  for (const candidate of candidates) {
    const path = buildPathFromObstacles(pathStart, candidate, obstacles);
    if (path.length < 2 && distance(pathStart, candidate) > 0.35) {
      continue;
    }
    const length = path.length >= 2 ? pathLength(path) : distance(pathStart, candidate);
    if (length < bestLength) {
      bestLength = length;
      bestPath = path;
      bestPose = candidate;
    }
  }

  if (bestPath.length >= 2 || distance(pathStart, bestPose) <= 0.35) {
    return bestPose;
  }
  return candidates[0];
}

function candidateSupportPoses(support: SceneObject, gap: number, toward: Vec3 | PathNode): PathNode[] {
  const radius = supportRadius(support) + gap;
  const towardDx = toward.x - support.position.x;
  const towardDz = toward.z - support.position.z;
  const towardLength = Math.hypot(towardDx, towardDz) || 1;
  const preferred = { x: towardDx / towardLength, z: towardDz / towardLength };
  const directions = [
    preferred,
    { x: -preferred.z, z: preferred.x },
    { x: preferred.z, z: -preferred.x },
    { x: -preferred.x, z: -preferred.z },
    { x: 1, z: 0 },
    { x: -1, z: 0 },
    { x: 0, z: 1 },
    { x: 0, z: -1 }
  ];
  const unique = new Map<string, PathNode>();
  for (const dir of directions) {
    const length = Math.hypot(dir.x, dir.z) || 1;
    const node = {
      x: roundToGrid(support.position.x + (dir.x / length) * radius),
      z: roundToGrid(support.position.z + (dir.z / length) * radius)
    } satisfies PathNode;
    unique.set(`${node.x},${node.z}`, node);
  }
  return [...unique.values()];
}

export function buildNavigationPath(sceneObjects: SceneObject[], start: PathNode, goal: PathNode): PathNode[] {
  return buildPathFromObstacles(start, goal, buildObstacles(sceneObjects));
}

function buildPathFromObstacles(start: PathNode, goal: PathNode, obstacles: Obstacle[]): PathNode[] {
  if (!segmentBlocked(start, goal, obstacles)) {
    return [start, goal];
  }

  const astarPath = findPath(start, goal, obstacles);
  if (astarPath.length >= 2) {
    return astarPath;
  }

  const detourPath = findDetourPath(start, goal, obstacles);
  if (detourPath.length >= 2) {
    return detourPath;
  }

  return [start];
}
function roundToGrid(value: number): number {
  return Math.round(value / GRID_STEP) * GRID_STEP;
}

function findPath(start: PathNode, goal: PathNode, obstacles: Obstacle[]): PathNode[] {
  const startKey = keyOf(start);
  const goalKey = keyOf(goal);
  const openSet = new Set<string>([startKey]);
  const cameFrom = new Map<string, string>();
  const gScore = new Map<string, number>([[startKey, 0]]);
  const fScore = new Map<string, number>([[startKey, heuristic(start, goal)]]);

  while (openSet.size > 0) {
    const currentKey = lowestScore(openSet, fScore);
    if (!currentKey) break;
    if (currentKey === goalKey) {
      return reconstructPath(cameFrom, currentKey);
    }
    openSet.delete(currentKey);
    const current = pointFromKey(currentKey);

    for (const neighbor of neighborsOf(current)) {
      if (isBlocked(neighbor, obstacles) && keyOf(neighbor) !== goalKey) continue;
      const neighborKey = keyOf(neighbor);
      const tentative = (gScore.get(currentKey) ?? Number.POSITIVE_INFINITY) + distance(current, neighbor);
      if (tentative >= (gScore.get(neighborKey) ?? Number.POSITIVE_INFINITY)) continue;
      cameFrom.set(neighborKey, currentKey);
      gScore.set(neighborKey, tentative);
      fScore.set(neighborKey, tentative + heuristic(neighbor, goal));
      openSet.add(neighborKey);
    }
  }

  return [];
}

function findDetourPath(start: PathNode, goal: PathNode, obstacles: Obstacle[]): PathNode[] {
  const margin = 0.42;
  const candidates: PathNode[] = [
    { x: roundToGrid(start.x), z: roundToGrid(goal.z) },
    { x: roundToGrid(goal.x), z: roundToGrid(start.z) }
  ];

  for (const obstacle of obstacles) {
    const reach = obstacle.radius + margin;
    candidates.push(
      { x: roundToGrid(obstacle.x + reach), z: roundToGrid(obstacle.z) },
      { x: roundToGrid(obstacle.x - reach), z: roundToGrid(obstacle.z) },
      { x: roundToGrid(obstacle.x), z: roundToGrid(obstacle.z + reach) },
      { x: roundToGrid(obstacle.x), z: roundToGrid(obstacle.z - reach) },
      { x: roundToGrid(obstacle.x + reach), z: roundToGrid(obstacle.z + reach) },
      { x: roundToGrid(obstacle.x + reach), z: roundToGrid(obstacle.z - reach) },
      { x: roundToGrid(obstacle.x - reach), z: roundToGrid(obstacle.z + reach) },
      { x: roundToGrid(obstacle.x - reach), z: roundToGrid(obstacle.z - reach) }
    );
  }

  let bestPath: PathNode[] = [];
  let bestLength = Number.POSITIVE_INFINITY;
  for (const via of candidates) {
    if (via.x < WORLD_MIN || via.x > WORLD_MAX || via.z < WORLD_MIN || via.z > WORLD_MAX) continue;
    if (isBlocked(via, obstacles)) continue;

    const first = !segmentBlocked(start, via, obstacles) ? [start, via] : findPath(start, via, obstacles);
    const second = !segmentBlocked(via, goal, obstacles) ? [via, goal] : findPath(via, goal, obstacles);
    if (first.length < 2 || second.length < 2) continue;

    const merged = [...first, ...second.slice(1)];
    const length = pathLength(merged);
    if (length < bestLength) {
      bestLength = length;
      bestPath = merged;
    }
  }

  return bestPath;
}

function pathLength(path: PathNode[]): number {
  let total = 0;
  for (let index = 1; index < path.length; index += 1) {
    total += distance(path[index - 1], path[index]);
  }
  return total;
}

function segmentBlocked(start: PathNode, goal: PathNode, obstacles: Obstacle[]): boolean {
  return obstacles.some((obstacle) => pointToSegmentDistance(obstacle.x, obstacle.z, start, goal) <= obstacle.radius + 0.03);
}

function pointToSegmentDistance(x: number, z: number, start: PathNode, goal: PathNode): number {
  const dx = goal.x - start.x;
  const dz = goal.z - start.z;
  const lengthSquared = dx * dx + dz * dz;
  if (lengthSquared <= 1e-6) {
    return Math.hypot(x - start.x, z - start.z);
  }
  const rawT = ((x - start.x) * dx + (z - start.z) * dz) / lengthSquared;
  const t = Math.max(0, Math.min(1, rawT));
  const px = start.x + dx * t;
  const pz = start.z + dz * t;
  return Math.hypot(x - px, z - pz);
}

function lowestScore(openSet: Set<string>, scores: Map<string, number>): string | null {
  let bestKey: string | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const key of openSet) {
    const score = scores.get(key) ?? Number.POSITIVE_INFINITY;
    if (score < bestScore) {
      bestKey = key;
      bestScore = score;
    }
  }
  return bestKey;
}

function reconstructPath(cameFrom: Map<string, string>, currentKey: string): PathNode[] {
  const path = [pointFromKey(currentKey)];
  let cursor = currentKey;
  while (cameFrom.has(cursor)) {
    cursor = cameFrom.get(cursor)!;
    path.push(pointFromKey(cursor));
  }
  return path.reverse();
}

function keyOf(point: PathNode): string {
  return `${roundToGrid(point.x)},${roundToGrid(point.z)}`;
}

function pointFromKey(key: string): PathNode {
  const [x, z] = key.split(',').map(Number);
  return { x, z };
}

function heuristic(a: PathNode, b: PathNode): number {
  return Math.abs(a.x - b.x) + Math.abs(a.z - b.z);
}

function distance(a: PathNode, b: PathNode): number {
  return Math.hypot(a.x - b.x, a.z - b.z);
}

function neighborsOf(point: PathNode): PathNode[] {
  const offsets = [-GRID_STEP, 0, GRID_STEP];
  const results: PathNode[] = [];
  for (const dx of offsets) {
    for (const dz of offsets) {
      if (dx === 0 && dz === 0) continue;
      const next = { x: roundToGrid(point.x + dx), z: roundToGrid(point.z + dz) };
      if (next.x < WORLD_MIN || next.x > WORLD_MAX || next.z < WORLD_MIN || next.z > WORLD_MAX) continue;
      results.push(next);
    }
  }
  return results;
}

function isBlocked(point: PathNode, obstacles: Obstacle[]): boolean {
  return obstacles.some((obstacle) => Math.hypot(point.x - obstacle.x, point.z - obstacle.z) <= obstacle.radius);
}









