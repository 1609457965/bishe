from __future__ import annotations

from dataclasses import dataclass
from math import acos, atan2, ceil, cos, hypot, sin
from typing import Optional

from .models import ArmJointTarget, CollisionCheck, MotionPlan, PathNode, SceneObject, TaskIntent, Vec3

WORLD_MIN = -12.0
WORLD_MAX = 12.0
GRID_STEP = 0.35
ARM_LINK_1 = 1.12
ARM_LINK_2 = 0.96
SHOULDER_HEIGHT = 1.52
ARM_BASE_OFFSET = 0.42
GRIPPER_OPEN = 0.05
GRIPPER_HALF = 0.022
GRIPPER_CLOSED = 0.0
MOVABLE_KINDS = {"apple", "cube", "pyramid", "cylinder", "sphere"}
COLOR_ALIASES = {
    "red": {"red", "红", "红色"},
    "green": {"green", "绿", "绿色"},
    "blue": {"blue", "蓝", "蓝色"},
    "yellow": {"yellow", "黄", "黄色"},
    "orange": {"orange", "橙", "橙色"},
    "purple": {"purple", "紫", "紫色"},
    "teal": {"teal", "青", "青色"},
    "amber": {"amber", "琥珀", "琥珀色"},
    "beige": {"beige", "米", "米色", "ivory", "象牙", "象牙色"},
    "ivory": {"ivory", "象牙", "象牙色", "beige", "米", "米色"},
}
TOKEN_ALIASES = {
    "round": {"round"},
    "square": {"square"},
    "box": {"box"},
    "table": {"table"},
}


@dataclass
class Obstacle:
    x: float
    z: float
    radius: float
    height: float
    label: str


@dataclass
class IKResult:
    shoulder: float
    elbow: float
    wrist: float


class PlanningError(RuntimeError):
    pass


def build_motion_plan(scene_objects: list[SceneObject], selected: SceneObject, intent: TaskIntent) -> tuple[MotionPlan, list[str]]:
    robot = require_object(scene_objects, "robot-01")
    tables = [obj for obj in scene_objects if obj.kind == "table"]
    boxes = [obj for obj in scene_objects if obj.kind == "box"]
    supports = [obj for obj in scene_objects if obj.kind in {"table", "box"}]
    if not tables or not boxes:
        raise PlanningError("场景中缺少桌子或箱子。")

    source_support = resolve_source_support(selected, supports, tables, intent)
    target_box = resolve_target_support(supports, boxes, intent, source_support)

    obstacles = build_obstacles(scene_objects)
    pick_gap = 1.9 if source_support.kind == "box" else 1.5
    place_gap = 1.72 if target_box.kind == "table" else 2.75 if intent.placementRelation == "near" else 2.55
    pick_pose = project_pose(source_support.position.x, source_support.position.z, support_radius(source_support), selected.position.x, selected.position.z, pick_gap)
    place_pose = project_pose(target_box.position.x, target_box.position.z, support_radius(target_box), pick_pose.x, pick_pose.z, place_gap)
    place_reference = build_place_target(target_box, intent, place_pose)

    raw_path_to_pick = find_path(PathNode(x=robot.position.x, z=robot.position.z), pick_pose, obstacles)
    raw_path_to_place = find_path(pick_pose, place_pose, obstacles)
    path_to_pick = smooth_path(raw_path_to_pick, obstacles)
    path_to_place = smooth_path(raw_path_to_place, obstacles)

    pick_yaw = face_yaw(pick_pose, selected.position)
    place_yaw = face_yaw(place_pose, place_reference)

    pick_traj, pick_collision = plan_arm_trajectory(
        base_pose=pick_pose,
        base_yaw=pick_yaw,
        target=selected.position,
        obstacles=obstacles,
        stage_prefix="pick",
        ignore_labels={source_support.id},
        close_gripper=True,
    )
    place_traj, place_collision = plan_arm_trajectory(
        base_pose=place_pose,
        base_yaw=place_yaw,
        target=place_reference,
        obstacles=obstacles,
        stage_prefix="place",
        ignore_labels={target_box.id},
        close_gripper=False,
    )
    collision = combine_collision_checks(pick_collision, place_collision)

    reasoning = [
        describe_object_match(selected, intent),
        describe_support_match("源支撑物", source_support, intent.sourceAnchor),
        describe_support_match("目标支撑物", target_box, intent.targetContainer),
        f"底盘抓取路径点数: {len(path_to_pick)}。",
        f"底盘放置路径点数: {len(path_to_place)}。",
        f"机械臂抓取轨迹点数: {len(pick_traj)}，放置轨迹点数: {len(place_traj)}。",
        "碰撞检测结果: {}。".format("通过" if collision.collisionFree else "存在风险"),
    ]

    return (
        MotionPlan(
            selectedObjectId=selected.id,
            sourceTableId=source_support.id,
            targetBoxId=target_box.id,
            pickPose=pick_pose,
            placePose=place_pose,
            pathToPick=path_to_pick,
            pathToPlace=path_to_place,
            pickBaseYaw=pick_yaw,
            placeBaseYaw=place_yaw,
            armPickTrajectory=pick_traj,
            armPlaceTrajectory=place_traj,
            collisionCheck=collision,
        ),
        reasoning,
    )


def require_object(scene_objects: list[SceneObject], object_id: str) -> SceneObject:
    for obj in scene_objects:
        if obj.id == object_id:
            return obj
    raise PlanningError(f"场景对象缺失: {object_id}")


def resolve_source_support(selected: SceneObject, supports: list[SceneObject], tables: list[SceneObject], intent: TaskIntent) -> SceneObject:
    if intent.sourceAnchor:
        explicit = match_anchor(intent.sourceAnchor, supports)
        if not explicit:
            raise PlanningError("未找到满足源支撑物约束的桌子或箱子，请继续搜索。")
        return explicit
    source_support_id = getattr(selected, "supportId", None)
    if source_support_id:
        remembered = next((support for support in supports if support.id == source_support_id), None)
        if remembered:
            return remembered
    return min(tables, key=lambda table: horizontal_distance(table.position, selected.position))


def resolve_target_support(supports: list[SceneObject], boxes: list[SceneObject], intent: TaskIntent, source_support: SceneObject) -> SceneObject:
    if intent.targetContainer:
        explicit = match_anchor(intent.targetContainer, supports)
        if not explicit:
            raise PlanningError("未找到满足目标支撑物约束的桌子或箱子，请继续搜索。")
        return explicit
    return max(boxes, key=lambda box: horizontal_distance(box.position, source_support.position))


def match_anchor(anchor: Optional[str], objects: list[SceneObject]) -> Optional[SceneObject]:
    if not anchor:
        return None

    normalized_anchor = normalize_text(anchor)
    for obj in objects:
        if normalized_anchor in {normalize_text(obj.id), normalize_text(obj.label)}:
            return obj

    anchor_tokens = tokenize_anchor(anchor)
    if not anchor_tokens:
        return None

    best: Optional[SceneObject] = None
    best_score = -1
    for obj in objects:
        object_tokens = object_anchor_tokens(obj)
        if not anchor_tokens.issubset(object_tokens):
            continue
        score = support_match_score(anchor_tokens, obj, object_tokens)
        if score > best_score:
            best = obj
            best_score = score

    return best


def normalize_text(text: str) -> str:
    return "".join(text.lower().split())


def tokenize_anchor(anchor: str) -> set[str]:
    normalized = normalize_text(anchor)
    tokens = {normalized}
    for key, aliases in COLOR_ALIASES.items():
        if any(alias in anchor for alias in aliases):
            tokens.add(key)
            tokens.update(aliases)
    for key, aliases in TOKEN_ALIASES.items():
        if any(alias in anchor for alias in aliases):
            tokens.add(key)
            tokens.update(aliases)
    for part in anchor.replace("-", " ").replace("_", " ").split():
        part = normalize_text(part)
        if part:
            tokens.add(part)
    return {token for token in tokens if token}


def object_anchor_tokens(obj: SceneObject) -> set[str]:
    tokens = {
        normalize_text(obj.id),
        normalize_text(obj.label),
        obj.kind,
    }
    if obj.color:
        tokens.add(obj.color)
        tokens.update(COLOR_ALIASES.get(obj.color, {obj.color}))
    if obj.tableShape:
        tokens.add(obj.tableShape)
        tokens.update(TOKEN_ALIASES.get(obj.tableShape, {obj.tableShape}))
    for tag in obj.tags or []:
        tokens.add(normalize_text(tag))
        for key, aliases in {**COLOR_ALIASES, **TOKEN_ALIASES}.items():
            if any(alias in tag for alias in aliases):
                tokens.add(key)
                tokens.update(aliases)
    return {token for token in tokens if token}


def support_match_score(anchor_tokens: set[str], obj: SceneObject, object_tokens: set[str]) -> int:
    score = 0
    for token in anchor_tokens:
        if token == obj.color:
            score += 3
        elif token == obj.tableShape:
            score += 2
        elif token in object_tokens:
            score += 1
    return score


def describe_object_match(selected: SceneObject, intent: TaskIntent) -> str:
    requested_kind = intent.objectKind if intent.objectKind != "object" else "任意物体"
    requested_color = intent.color or "任意颜色"
    size = intent.sizeQualifier or "未指定大小"
    return (
        f"决策结果: 请求 {requested_color} {requested_kind}，大小条件 {size}；"
        f"最终选择 {selected.label}（颜色 {selected.color or '未知'}，类型 {selected.kind}）。"
    )


def describe_support_match(role: str, obj: SceneObject, anchor: Optional[str]) -> str:
    if anchor:
        return f"{role}: 请求锚点“{anchor}”，匹配到 {obj.label}（颜色 {obj.color or '未知'}）。"
    return f"{role}: 未指定锚点，选择 {obj.label}（颜色 {obj.color or '未知'}）。"


def build_obstacles(scene_objects: list[SceneObject]) -> list[Obstacle]:
    obstacles: list[Obstacle] = []
    for obj in scene_objects:
        if obj.kind == "table":
            obstacles.append(Obstacle(x=obj.position.x, z=obj.position.z, radius=support_radius(obj) + 0.38, height=obj.height or 1.1, label=obj.id))
        elif obj.kind == "box":
            obstacles.append(Obstacle(x=obj.position.x, z=obj.position.z, radius=support_radius(obj) + 0.56, height=obj.height or 1.0, label=obj.id))
    return obstacles


def support_radius(obj: SceneObject) -> float:
    if obj.radius:
        return obj.radius
    return max(obj.width or 1.2, obj.depth or 1.2) * 0.55


def build_place_target(box: SceneObject, intent: TaskIntent, place_pose: Optional[PathNode] = None) -> Vec3:
    if box.kind == "table":
        return Vec3(x=box.position.x, y=box.position.y + (box.height or 1.0) * 0.5 + 0.24, z=box.position.z)
    if intent.placementRelation == "near":
        return Vec3(x=box.position.x + support_radius(box) + 0.62, y=0.96, z=box.position.z)
    box_top = box.position.y + (box.height or 1.0) * 0.5
    if place_pose is None:
        return Vec3(x=box.position.x, y=box_top + 0.24, z=box.position.z)
    dir_x = place_pose.x - box.position.x
    dir_z = place_pose.z - box.position.z
    length = hypot(dir_x, dir_z) or 1.0
    inside_reach = max(0.08, min((box.width or 1.6) * 0.5 - 0.32, (box.depth or 1.6) * 0.5 - 0.32))
    return Vec3(
        x=box.position.x + (dir_x / length) * inside_reach * 0.58,
        y=box_top + 0.22,
        z=box.position.z + (dir_z / length) * inside_reach * 0.58,
    )


def face_yaw(base_pose: PathNode, target: Vec3) -> float:
    return atan2(target.x - base_pose.x, target.z - base_pose.z)


def plan_arm_trajectory(
    base_pose: PathNode,
    base_yaw: float,
    target: Vec3,
    obstacles: list[Obstacle],
    stage_prefix: str,
    ignore_labels: set[str],
    close_gripper: bool,
) -> tuple[list[ArmJointTarget], CollisionCheck]:
    dir_x = target.x - base_pose.x
    dir_z = target.z - base_pose.z
    length = hypot(dir_x, dir_z) or 1.0
    dir_x /= length
    dir_z /= length
    scan_offset = 0.52 if close_gripper else 0.66
    approach_offset = 0.22 if close_gripper else 0.34
    retreat_offset = 0.4 if close_gripper else 0.52
    scan_target = Vec3(x=target.x - dir_x * scan_offset, y=max(target.y + 0.24, SHOULDER_HEIGHT - 0.04), z=target.z - dir_z * scan_offset)
    pre_target = Vec3(x=target.x - dir_x * approach_offset, y=target.y + (0.08 if close_gripper else 0.12), z=target.z - dir_z * approach_offset)
    lift_target = Vec3(x=target.x - dir_x * retreat_offset, y=max(target.y + 0.24, SHOULDER_HEIGHT - 0.08), z=target.z - dir_z * retreat_offset)
    retreat_target = Vec3(x=target.x - dir_x * (retreat_offset + 0.14), y=max(target.y + 0.18, SHOULDER_HEIGHT - 0.04), z=target.z - dir_z * (retreat_offset + 0.14))
    scan_ik = solve_arm_ik(base_pose, base_yaw, scan_target)
    pre_ik = solve_arm_ik(base_pose, base_yaw, pre_target)
    final_ik = solve_arm_ik(base_pose, base_yaw, target)
    lift_ik = solve_arm_ik(base_pose, base_yaw, lift_target)
    retreat_ik = solve_arm_ik(base_pose, base_yaw, retreat_target)

    if close_gripper:
        trajectory = [
            ArmJointTarget(stage=f"{stage_prefix}_home", baseYaw=base_yaw, shoulder=-0.28, elbow=1.02, wrist=-0.74, gripper=GRIPPER_OPEN),
            ArmJointTarget(stage=f"{stage_prefix}_scan", baseYaw=base_yaw, shoulder=scan_ik.shoulder, elbow=scan_ik.elbow, wrist=scan_ik.wrist, gripper=GRIPPER_OPEN),
            ArmJointTarget(stage=f"{stage_prefix}_approach", baseYaw=base_yaw, shoulder=pre_ik.shoulder, elbow=pre_ik.elbow, wrist=pre_ik.wrist, gripper=0.028),
            ArmJointTarget(stage=f"{stage_prefix}_grasp", baseYaw=base_yaw, shoulder=final_ik.shoulder, elbow=final_ik.elbow, wrist=final_ik.wrist, gripper=0.018),
            ArmJointTarget(stage=f"{stage_prefix}_lift", baseYaw=base_yaw, shoulder=lift_ik.shoulder, elbow=lift_ik.elbow, wrist=lift_ik.wrist, gripper=GRIPPER_CLOSED),
            ArmJointTarget(stage=f"{stage_prefix}_retreat", baseYaw=base_yaw, shoulder=retreat_ik.shoulder, elbow=retreat_ik.elbow, wrist=retreat_ik.wrist, gripper=GRIPPER_CLOSED),
        ]
    else:
        trajectory = [
            ArmJointTarget(stage=f"{stage_prefix}_home", baseYaw=base_yaw, shoulder=-0.28, elbow=1.02, wrist=-0.74, gripper=GRIPPER_CLOSED),
            ArmJointTarget(stage=f"{stage_prefix}_scan", baseYaw=base_yaw, shoulder=scan_ik.shoulder, elbow=scan_ik.elbow, wrist=scan_ik.wrist, gripper=GRIPPER_CLOSED),
            ArmJointTarget(stage=f"{stage_prefix}_approach", baseYaw=base_yaw, shoulder=pre_ik.shoulder, elbow=pre_ik.elbow, wrist=pre_ik.wrist, gripper=GRIPPER_CLOSED),
            ArmJointTarget(stage=f"{stage_prefix}_grasp", baseYaw=base_yaw, shoulder=final_ik.shoulder, elbow=final_ik.elbow, wrist=final_ik.wrist, gripper=GRIPPER_CLOSED),
            ArmJointTarget(stage=f"{stage_prefix}_lift", baseYaw=base_yaw, shoulder=lift_ik.shoulder, elbow=lift_ik.elbow, wrist=lift_ik.wrist, gripper=GRIPPER_OPEN),
            ArmJointTarget(stage=f"{stage_prefix}_retreat", baseYaw=base_yaw, shoulder=retreat_ik.shoulder, elbow=retreat_ik.elbow, wrist=retreat_ik.wrist, gripper=GRIPPER_OPEN),
        ]
    return trajectory, check_arm_collision(base_pose, base_yaw, trajectory, obstacles, ignore_labels)


def solve_arm_ik(base_pose: PathNode, base_yaw: float, target: Vec3) -> IKResult:
    dx = target.x - base_pose.x
    dz = target.z - base_pose.z
    horizontal = max(hypot(dx, dz) - ARM_BASE_OFFSET, 0.05)
    vertical = target.y - SHOULDER_HEIGHT
    reach = hypot(horizontal, vertical)
    max_reach = ARM_LINK_1 + ARM_LINK_2 - 0.03
    if reach > max_reach:
        raise PlanningError(f"机械臂无法到达目标，距离 {reach:.2f} 超过 {max_reach:.2f}")
    cosine_elbow = clamp((horizontal * horizontal + vertical * vertical - ARM_LINK_1 * ARM_LINK_1 - ARM_LINK_2 * ARM_LINK_2) / (2 * ARM_LINK_1 * ARM_LINK_2), -1.0, 1.0)
    elbow = acos(cosine_elbow)
    shoulder = atan2(vertical, horizontal) - atan2(ARM_LINK_2 * sin(elbow), ARM_LINK_1 + ARM_LINK_2 * cos(elbow))
    wrist = -(shoulder + elbow) * 0.92
    return IKResult(shoulder=shoulder, elbow=elbow, wrist=wrist)


def check_arm_collision(base_pose: PathNode, base_yaw: float, trajectory: list[ArmJointTarget], obstacles: list[Obstacle], ignore_labels: set[str]) -> CollisionCheck:
    checked = [obstacle.label for obstacle in obstacles if obstacle.label not in ignore_labels]
    min_clearance = None
    for joint in trajectory:
        shoulder_world = Vec3(x=base_pose.x + sin(base_yaw) * ARM_BASE_OFFSET, y=SHOULDER_HEIGHT, z=base_pose.z + cos(base_yaw) * ARM_BASE_OFFSET)
        elbow_world = world_from_arm(shoulder_world, base_yaw, joint.shoulder, ARM_LINK_1)
        wrist_world = world_from_arm(elbow_world, base_yaw, joint.shoulder + joint.elbow, ARM_LINK_2)
        sample_points = interpolate_points([shoulder_world, elbow_world, wrist_world], 6)
        for obstacle in obstacles:
            if obstacle.label in ignore_labels:
                continue
            for point in sample_points:
                clearance = clearance_to_obstacle(point, obstacle)
                min_clearance = clearance if min_clearance is None else min(min_clearance, clearance)
                if clearance < 0.12:
                    return CollisionCheck(collisionFree=False, checkedAgainst=checked, minClearance=round(min_clearance, 4))
    return CollisionCheck(collisionFree=True, checkedAgainst=checked, minClearance=round(max(min_clearance or 0.0, 0.0), 4))


def world_from_arm(origin: Vec3, base_yaw: float, joint_angle: float, length: float) -> Vec3:
    horizontal = cos(joint_angle) * length
    vertical = sin(joint_angle) * length
    return Vec3(
        x=origin.x + sin(base_yaw) * horizontal,
        y=origin.y + vertical,
        z=origin.z + cos(base_yaw) * horizontal,
    )


def clearance_to_obstacle(point: Vec3, obstacle: Obstacle) -> float:
    radial_clearance = hypot(point.x - obstacle.x, point.z - obstacle.z) - obstacle.radius
    if point.y < 0.0:
        vertical_clearance = -point.y
    elif point.y > obstacle.height:
        vertical_clearance = point.y - obstacle.height
    else:
        vertical_clearance = 0.0

    if radial_clearance > 0.0 and vertical_clearance > 0.0:
        return hypot(radial_clearance, vertical_clearance)
    if radial_clearance > 0.0:
        return radial_clearance
    if vertical_clearance > 0.0:
        return vertical_clearance
    return min(radial_clearance, -0.001)


def combine_collision_checks(first: CollisionCheck, second: CollisionCheck) -> CollisionCheck:
    min_clearance = first.minClearance if second.minClearance is None else second.minClearance if first.minClearance is None else min(first.minClearance, second.minClearance)
    return CollisionCheck(
        collisionFree=first.collisionFree and second.collisionFree,
        checkedAgainst=list(dict.fromkeys(first.checkedAgainst + second.checkedAgainst)),
        minClearance=min_clearance,
    )


def project_pose(obstacle_x: float, obstacle_z: float, obstacle_radius: float, toward_x: float, toward_z: float, gap: float) -> PathNode:
    dx = toward_x - obstacle_x
    dz = toward_z - obstacle_z
    length = hypot(dx, dz) or 1.0
    return PathNode(x=round_to_grid(obstacle_x + (dx / length) * (obstacle_radius + gap)), z=round_to_grid(obstacle_z + (dz / length) * (obstacle_radius + gap)))


def round_to_grid(value: float) -> float:
    return round(value / GRID_STEP) * GRID_STEP


def find_path(start: PathNode, goal: PathNode, obstacles: list[Obstacle]) -> list[PathNode]:
    start_key = point_key(start)
    goal_key = point_key(goal)
    open_set = {start_key}
    came_from: dict[str, str] = {}
    g_score = {start_key: 0.0}
    f_score = {start_key: heuristic(start, goal)}

    while open_set:
        current_key = min(open_set, key=lambda item: f_score.get(item, float("inf")))
        if current_key == goal_key:
            return reconstruct_path(came_from, current_key)
        open_set.remove(current_key)
        current = point_from_key(current_key)

        for neighbor in neighbors(current):
            if is_blocked(neighbor, obstacles) and point_key(neighbor) != goal_key:
                continue
            neighbor_key = point_key(neighbor)
            tentative = g_score.get(current_key, float("inf")) + distance(current, neighbor)
            if tentative >= g_score.get(neighbor_key, float("inf")):
                continue
            came_from[neighbor_key] = current_key
            g_score[neighbor_key] = tentative
            f_score[neighbor_key] = tentative + heuristic(neighbor, goal)
            open_set.add(neighbor_key)

    return []


def smooth_path(path: list[PathNode], obstacles: list[Obstacle]) -> list[PathNode]:
    if len(path) <= 2:
        return densify_path(path)
    simplified = [path[0]]
    anchor_index = 0
    while anchor_index < len(path) - 1:
        probe = len(path) - 1
        while probe > anchor_index + 1:
            if line_clear(path[anchor_index], path[probe], obstacles):
                break
            probe -= 1
        simplified.append(path[probe])
        anchor_index = probe
    return densify_path(simplified)


def densify_path(path: list[PathNode]) -> list[PathNode]:
    if len(path) <= 1:
        return path
    dense: list[PathNode] = [path[0]]
    for index in range(len(path) - 1):
        start = path[index]
        end = path[index + 1]
        segment = hypot(end.x - start.x, end.z - start.z)
        steps = max(2, ceil(segment / 0.22))
        for step in range(1, steps + 1):
            t = step / steps
            dense.append(PathNode(x=round(start.x + (end.x - start.x) * t, 3), z=round(start.z + (end.z - start.z) * t, 3)))
    return dense


def line_clear(start: PathNode, end: PathNode, obstacles: list[Obstacle]) -> bool:
    samples = max(4, ceil(hypot(end.x - start.x, end.z - start.z) / 0.18))
    for step in range(1, samples):
        t = step / samples
        point = PathNode(x=start.x + (end.x - start.x) * t, z=start.z + (end.z - start.z) * t)
        if is_blocked(point, obstacles):
            return False
    return True


def reconstruct_path(came_from: dict[str, str], current_key: str) -> list[PathNode]:
    path = [point_from_key(current_key)]
    cursor = current_key
    while cursor in came_from:
        cursor = came_from[cursor]
        path.append(point_from_key(cursor))
    path.reverse()
    return path


def point_key(point: PathNode) -> str:
    return f"{round_to_grid(point.x):.2f},{round_to_grid(point.z):.2f}"


def point_from_key(key: str) -> PathNode:
    x_str, z_str = key.split(',')
    return PathNode(x=float(x_str), z=float(z_str))


def neighbors(point: PathNode) -> list[PathNode]:
    result: list[PathNode] = []
    for dx in (-GRID_STEP, 0.0, GRID_STEP):
        for dz in (-GRID_STEP, 0.0, GRID_STEP):
            if dx == 0.0 and dz == 0.0:
                continue
            x = round_to_grid(point.x + dx)
            z = round_to_grid(point.z + dz)
            if x < WORLD_MIN or x > WORLD_MAX or z < WORLD_MIN or z > WORLD_MAX:
                continue
            result.append(PathNode(x=x, z=z))
    return result


def is_blocked(point: PathNode, obstacles: list[Obstacle]) -> bool:
    return any(hypot(point.x - obstacle.x, point.z - obstacle.z) <= obstacle.radius for obstacle in obstacles)


def heuristic(a: PathNode, b: PathNode) -> float:
    return abs(a.x - b.x) + abs(a.z - b.z)


def distance(a: PathNode, b: PathNode) -> float:
    return hypot(a.x - b.x, a.z - b.z)


def horizontal_distance(a: Vec3, b: Vec3) -> float:
    return hypot(a.x - b.x, a.z - b.z)


def interpolate_points(points: list[Vec3], steps_per_segment: int) -> list[Vec3]:
    samples: list[Vec3] = []
    for index in range(len(points) - 1):
        start = points[index]
        end = points[index + 1]
        for step in range(steps_per_segment):
            t = step / steps_per_segment
            samples.append(Vec3(x=start.x + (end.x - start.x) * t, y=start.y + (end.y - start.y) * t, z=start.z + (end.z - start.z) * t))
    samples.append(points[-1])
    return samples


def clamp(value: float, lower: float, upper: float) -> float:
    return max(lower, min(upper, value))







