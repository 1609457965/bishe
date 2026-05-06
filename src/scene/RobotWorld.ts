import * as THREE from 'three';
import { OrbitControls } from 'three-stdlib';
import { buildNavigationPath } from '../planner';
import type { ArmJointTarget, PathNode, PlanResponse, SceneObject, Vec3 } from '../types';

interface ItemEntity {
  mesh: THREE.Object3D;
  data: SceneObject;
  homePosition: THREE.Vector3;
  homeQuaternion: THREE.Quaternion;
  hoverSeed: number;
  homeSupportId?: string;
  restingSupportId?: string;
}

interface SupportEntity {
  mesh: THREE.Object3D;
  data: SceneObject;
  accentColor: number;
  stackedCount: number;
  lidPivot?: THREE.Group;
  lidPanel?: THREE.Object3D;
  lidClosed: boolean;
  containedItemIds: string[];
}

interface VisionMarker {
  group: THREE.Group;
  sourceId: string;
  seed: number;
  kind: 'candidate' | 'selected' | 'container' | 'support';
}

const ARM_SHOULDER_OFFSET = new THREE.Vector3(0.48, 1.56, 0.04);
const ARM_UPPER_LENGTH = 0.82;
const ARM_FOREARM_LENGTH = 0.72;
const ARM_TOOL_LENGTH = 0.2;
const ARM_PLANE_YAW = -Math.PI / 2;

export class RobotWorld {
  private readonly mainContainer: HTMLElement;
  private readonly eyeContainer: HTMLElement;
  private readonly scene = new THREE.Scene();
  private readonly camera: THREE.PerspectiveCamera;
  private readonly eyeCamera: THREE.PerspectiveCamera;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly eyeRenderer: THREE.WebGLRenderer;
  private readonly controls: OrbitControls;
  private readonly robotRoot = new THREE.Group();
  private readonly robotUpper = new THREE.Group();
  private readonly shoulderPivot = new THREE.Group();
  private readonly elbowPivot = new THREE.Group();
  private readonly wristPivot = new THREE.Group();
  private readonly gripperMount = new THREE.Group();
  private readonly headMount = new THREE.Group();
  private readonly eyeLookTarget = new THREE.Object3D();
  private readonly leftFinger = new THREE.Mesh();
  private readonly rightFinger = new THREE.Mesh();
  private readonly items = new Map<string, ItemEntity>();
  private readonly supports = new Map<string, SupportEntity>();
  private readonly staticObjects = new Map<string, SceneObject>();
  private readonly visionMarkers = new Map<string, VisionMarker>();
  private readonly tempWorldPosition = new THREE.Vector3();
  private readonly tempHeadPosition = new THREE.Vector3();
  private readonly tempLookTarget = new THREE.Vector3();
  private carriedItemId?: string;
  private pathLine?: THREE.Line;
  private focusLine?: THREE.Line;
  private focusTargetId?: string;
  private animationFrame?: number;
  private busy = false;

  constructor(mainContainer: HTMLElement, eyeContainer: HTMLElement) {
    this.mainContainer = mainContainer;
    this.eyeContainer = eyeContainer;
    this.camera = new THREE.PerspectiveCamera(52, mainContainer.clientWidth / mainContainer.clientHeight, 0.1, 100);
    this.camera.position.set(13.4, 13.6, 16.2);
    this.eyeCamera = new THREE.PerspectiveCamera(52, eyeContainer.clientWidth / eyeContainer.clientHeight, 0.05, 12);
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.setSize(mainContainer.clientWidth, mainContainer.clientHeight);
    this.renderer.shadowMap.enabled = true;
    mainContainer.appendChild(this.renderer.domElement);
    this.eyeRenderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.eyeRenderer.setPixelRatio(window.devicePixelRatio);
    this.eyeRenderer.setSize(eyeContainer.clientWidth, eyeContainer.clientHeight);
    this.eyeRenderer.shadowMap.enabled = true;
    eyeContainer.appendChild(this.eyeRenderer.domElement);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.target.set(-0.8, 1.4, -1.2);
    this.bootstrapScene();
    this.renderLoop();
    window.addEventListener('resize', this.handleResize);
  }

  getSceneObjects(): SceneObject[] {
    const robot = this.staticObjects.get('robot-01');
    if (robot) {
      robot.position = vectorToObject(this.robotRoot.position);
    }
    const dynamicSupports = [...this.supports.values()].map((entry) => ({
      ...entry.data,
      lidClosed: entry.lidClosed,
      containedItemIds: [...entry.containedItemIds]
    } satisfies SceneObject));
    const dynamicItems = [...this.items.values()].map((entry) => ({
      ...entry.data,
      position: vectorToObject(entry.mesh.getWorldPosition(this.tempWorldPosition)),
      supportId: entry.restingSupportId
    } satisfies SceneObject));
    return [...this.staticObjects.values(), ...dynamicSupports, ...dynamicItems];
  }

  getVisibleSceneObjects(): SceneObject[] {
    this.eyeCamera.updateMatrixWorld();
    const projection = new THREE.Matrix4().multiplyMatrices(this.eyeCamera.projectionMatrix, this.eyeCamera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(projection);
    const visible: SceneObject[] = [];
    const robot = this.staticObjects.get('robot-01');
    if (robot) {
      visible.push({ ...robot, position: vectorToObject(this.robotRoot.position) });
    }

    for (const support of this.supports.values()) {
      const position = new THREE.Vector3(support.data.position.x, support.data.position.y + (support.data.height ?? 0.8) * 0.35, support.data.position.z);
      const extent = support.data.kind === 'box' ? Math.max((support.data.width ?? 1.6) * 0.5, (support.data.depth ?? 1.6) * 0.5) : supportSearchRadius(support.data);
      if (this.isVisibleVolume(position, extent + 0.22, frustum, 11.5 + extent)) {
        visible.push({ ...support.data, lidClosed: support.lidClosed, containedItemIds: [...support.containedItemIds] });
      }
    }

    for (const item of this.items.values()) {
      let sourceBox: SupportEntity | undefined;
      if (item.restingSupportId?.startsWith('box-')) {
        sourceBox = this.supports.get(item.restingSupportId);
        if (sourceBox?.lidClosed) {
          continue;
        }
      }
      const position = item.mesh.getWorldPosition(this.tempWorldPosition.clone());
      const radius = this.getItemFootprint(item) + 0.08;
      if (this.isVisibleVolume(position, radius, frustum, 10.5 + radius)) {
        visible.push({ ...item.data, position: vectorToObject(position), supportId: item.restingSupportId });
      }
    }

    return visible;
  }

  capturePerceptionFrame(): string {
    const source = this.eyeRenderer.domElement;
    const aspect = source.height > 0 ? source.width / source.height : 16 / 9;
    const targetWidth = 512;
    const targetHeight = Math.max(288, Math.round(targetWidth / aspect));
    const captureCanvas = document.createElement('canvas');
    captureCanvas.width = targetWidth;
    captureCanvas.height = targetHeight;
    const captureContext = captureCanvas.getContext('2d');
    if (!captureContext) {
      return source.toDataURL('image/jpeg', 0.78);
    }
    captureContext.drawImage(source, 0, 0, targetWidth, targetHeight);
    return captureCanvas.toDataURL('image/jpeg', 0.78);
  }

  async searchForPlan(
    attempt: (sceneObjects: SceneObject[], rgbImageBase64: string) => Promise<PlanResponse>,
    onStatus: (message: string) => void,
    isActive: () => boolean
  ): Promise<PlanResponse | null> {
    const origin = this.robotRoot.position.clone();
    const baseYaw = this.robotRoot.rotation.y;
    const searchWaypoints = [...this.supports.values()]
      .map((support) => {
        const radius = supportSearchRadius(support.data);
        const outward = new THREE.Vector2(support.data.position.x, support.data.position.z);
        if (outward.lengthSq() < 0.1) {
          outward.set(0, -1);
        }
        outward.normalize();
        const waypointX = THREE.MathUtils.clamp(support.data.position.x + outward.x * (radius + 2.3), -10.4, 10.4);
        const waypointZ = THREE.MathUtils.clamp(support.data.position.z + outward.y * (radius + 2.3), -10.4, 10.4);
        return {
          x: roundSearchCoord(waypointX),
          z: roundSearchCoord(waypointZ),
          lookX: support.data.position.x,
          lookZ: support.data.position.z,
          weight: horizontalDistance2D(origin.x, origin.z, support.data.position.x, support.data.position.z)
        };
      })
      .sort((left, right) => left.weight - right.weight);

    if (!isActive()) {
      return null;
    }
    const initial = await this.sweepForPlan(attempt, onStatus, baseYaw, false, isActive);
    if (initial) {
      return initial;
    }

    let reverse = true;
    for (const waypoint of searchWaypoints) {
      if (!isActive()) {
        return null;
      }
      onStatus('机器人正在沿周围区域平稳搜索。');
      const searchPath = buildNavigationPath(
        this.getSceneObjects(),
        { x: this.robotRoot.position.x, z: this.robotRoot.position.z },
        { x: waypoint.x, z: waypoint.z }
      );
      await this.animateAlongPath(searchPath);
      if (!isActive()) {
        return null;
      }

      const facingYaw = Math.atan2(waypoint.lookX - this.robotRoot.position.x, waypoint.lookZ - this.robotRoot.position.z);
      const planned = await this.sweepForPlan(attempt, onStatus, facingYaw, reverse, isActive);
      if (planned) {
        return planned;
      }
      reverse = !reverse;
    }

    const returnPath = buildNavigationPath(
      this.getSceneObjects(),
      { x: this.robotRoot.position.x, z: this.robotRoot.position.z },
      { x: origin.x, z: origin.z }
    );
    await this.animateAlongPath(returnPath);
    await this.rotateRobotTo(baseYaw);
    return null;
  }
  private async sweepForPlan(
    attempt: (sceneObjects: SceneObject[], rgbImageBase64: string) => Promise<PlanResponse>,
    onStatus: (message: string) => void,
    centerYaw: number,
    reverse: boolean,
    isActive: () => boolean
  ): Promise<PlanResponse | null> {
    const offsets = [-1.05, -0.63, -0.21, 0.21, 0.63, 1.05];
    const sweepOffsets = reverse ? [...offsets].reverse() : offsets;
    onStatus('当前视野未找到目标，机器人正在均匀扫视周围区域。');
    for (const offset of sweepOffsets) {
      if (!isActive()) {
        return null;
      }
      await this.rotateRobotTo(centerYaw + offset);
      await this.pause(110);
      if (!isActive()) {
        return null;
      }
      try {
        return await attempt(this.getVisibleSceneObjects(), this.capturePerceptionFrame());
      } catch (error) {
        if (error instanceof Error && error.name === 'UnsupportedInstructionError') {
          throw error;
        }
        if (error instanceof Error && /暂不支持识别|不支持识别/.test(error.message)) {
          error.name = 'UnsupportedInstructionError';
          throw error;
        }
        // continue searching
      }
    }
    return null;
  }

  showPlanPreview(plan: PlanResponse): void {
    this.clearPlanPreview();
    for (const candidate of plan.perception.matchedCandidates) {
      if (candidate.id !== plan.motionPlan.selectedObjectId) {
        this.addVisionMarker(candidate.id, 0xf0b429, 'candidate');
      }
    }
    this.addVisionMarker(plan.motionPlan.sourceTableId, 0x4ecdc4, 'support');
    this.addVisionMarker(plan.motionPlan.selectedObjectId, 0xff6b35, 'selected');
    this.addVisionMarker(plan.motionPlan.targetBoxId, 0x39d98a, 'container');
    this.focusTargetId = plan.motionPlan.selectedObjectId;
    this.createFocusLine();
    if (plan.motionPlan.pathToPick.length >= 2) {
      this.drawPath(plan.motionPlan.pathToPick, 0x2f7af8);
    } else {
      this.clearPath();
    }
  }

  clearPlanPreview(): void {
    for (const marker of this.visionMarkers.values()) {
      this.scene.remove(marker.group);
      disposeObject3D(marker.group);
    }
    this.visionMarkers.clear();
    this.focusTargetId = undefined;
    if (this.focusLine) {
      this.scene.remove(this.focusLine);
      this.focusLine.geometry.dispose();
      (this.focusLine.material as THREE.Material).dispose();
      this.focusLine = undefined;
    }
  }

  async executePlan(plan: PlanResponse, onStatus: (message: string) => void): Promise<void> {
    if (this.busy) {
      throw new Error('机器人正在执行上一条任务。');
    }
    this.busy = true;
    try {
      try {
        this.showPlanPreview(plan);
      } catch (error) {
        console.warn('Plan preview failed, continuing execution.', error);
      }
      const item = this.items.get(plan.motionPlan.selectedObjectId);
      if (!item) {
        throw new Error('选中的目标物体已不存在。');
      }
      onStatus('机器人平滑前往抓取工位。');
      const livePathToPick = buildNavigationPath(
        this.getSceneObjects(),
        { x: this.robotRoot.position.x, z: this.robotRoot.position.z },
        plan.motionPlan.pickPose
      );
      if (livePathToPick.length < 2 && Math.hypot(this.robotRoot.position.x - plan.motionPlan.pickPose.x, this.robotRoot.position.z - plan.motionPlan.pickPose.z) > 0.35) {
        throw new Error('未找到安全抓取路径，已停止执行以避免穿过桌子或箱子。');
      }
      await this.animateAlongPath(livePathToPick);
      onStatus('机器人转向并执行机械臂预抓取。');
      await this.rotateRobotTo(plan.motionPlan.pickBaseYaw);
      let sourceBox: SupportEntity | undefined;
      if (item.restingSupportId?.startsWith('box-')) {
        sourceBox = this.supports.get(item.restingSupportId);
        if (sourceBox) {
          this.focusTargetId = sourceBox.data.id;
          onStatus('机器人正在打开箱盖。');
          await this.setBoxLidState(sourceBox, false);
        }
      }
      this.focusTargetId = plan.motionPlan.selectedObjectId;
      await this.performPickSequence(item, onStatus);
      if (sourceBox) {
        onStatus('目标已取出，机器人正在合上箱盖。');
        await this.setBoxLidState(sourceBox, true);
      }
      const livePathToPlace = buildNavigationPath(
        this.getSceneObjects(),
        { x: this.robotRoot.position.x, z: this.robotRoot.position.z },
        plan.motionPlan.placePose
      );
      if (livePathToPlace.length < 2 && Math.hypot(this.robotRoot.position.x - plan.motionPlan.placePose.x, this.robotRoot.position.z - plan.motionPlan.placePose.z) > 0.35) {
        throw new Error('未找到安全放置路径，已停止执行以避免穿过桌子或箱子。');
      }
      this.drawPath(livePathToPlace, 0x0da678);
      onStatus('机器人携带目标平滑前往放置工位。');
      await this.animateAlongPath(livePathToPlace);
      onStatus('机器人转向目标支撑物并执行放置。');
      this.focusTargetId = plan.motionPlan.targetBoxId;
      await this.rotateRobotTo(plan.motionPlan.placeBaseYaw);
      onStatus('机器人转向目标箱体并执行放置。');
      this.focusTargetId = plan.motionPlan.targetBoxId;
      await this.rotateRobotTo(plan.motionPlan.placeBaseYaw);
      if ((plan.intent.placementRelation ?? 'inside') === 'inside') {
        const targetBox = this.supports.get(plan.motionPlan.targetBoxId);
        if (targetBox) {
          onStatus('机器人正在打开箱盖。');
          await this.setBoxLidState(targetBox, false);
        }
      }
      await this.performPlaceSequence(item, plan.motionPlan.targetBoxId, plan.intent.placementRelation ?? 'inside', onStatus);
      if ((plan.intent.placementRelation ?? 'inside') === 'inside') {
        const targetBox = this.supports.get(plan.motionPlan.targetBoxId);
        if (targetBox) {
          onStatus('物品已放入箱内，机器人正在合上箱盖。');
          await this.setBoxLidState(targetBox, true);
        }
      }
      await this.returnArmHome();
      onStatus('任务执行完成。');
    } finally {
      this.busy = false;
    }
  }

  reset(): void {
    this.carriedItemId = undefined;
    for (const support of this.supports.values()) {
      support.stackedCount = 0;
      support.containedItemIds = [];
      support.data.containedItemIds = [];
      if (support.data.kind !== 'table') {
        support.lidClosed = true;
        support.data.lidClosed = true;
        if (support.lidPivot) {
          support.lidPivot.rotation.x = 0;
        }
      }
    }
    for (const entry of this.items.values()) {
      this.scene.add(entry.mesh);
      entry.mesh.position.copy(entry.homePosition);
      entry.mesh.quaternion.copy(entry.homeQuaternion);
      entry.restingSupportId = entry.homeSupportId;
      entry.data.supportId = entry.homeSupportId;
    }
    this.robotRoot.position.set(-6.8, 0, -5.6);
    this.robotRoot.rotation.y = Math.PI / 4;
    this.robotUpper.position.y = 0;
    this.setArmPose({ stage: 'home', baseYaw: this.robotRoot.rotation.y, shoulder: -0.32, elbow: 1.05, wrist: -0.73, gripper: 0.05 });
    this.clearPath();
    this.clearPlanPreview();
  }

  dispose(): void {
    window.removeEventListener('resize', this.handleResize);
    if (this.animationFrame) {
      cancelAnimationFrame(this.animationFrame);
    }
    this.controls.dispose();
    this.renderer.dispose();
      }

  private bootstrapScene(): void {
    this.scene.background = new THREE.Color('#f3eee4');
    this.scene.fog = new THREE.Fog('#f3eee4', 18, 34);
    this.scene.add(new THREE.HemisphereLight(0xfffbf2, 0xaebfd1, 1.12));
    const sun = new THREE.DirectionalLight(0xffffff, 2.5);
    sun.position.set(12, 16, 9);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    this.scene.add(sun);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(42, 42), new THREE.MeshStandardMaterial({ color: '#dfe7d0', roughness: 0.96 }));
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);
    const rug = new THREE.Mesh(new THREE.CircleGeometry(6.6, 48), new THREE.MeshStandardMaterial({ color: '#d1c0a8', roughness: 0.98 }));
    rug.rotation.x = -Math.PI / 2;
    rug.position.set(0.5, 0.01, 0.4);
    this.scene.add(rug);
    this.addWorkspaceDecor();
    this.addSupports();
    this.addMovableObjects();
    this.addRobot();
  }

  private addWorkspaceDecor(): void {
    const backWall = new THREE.Mesh(new THREE.PlaneGeometry(42, 12), new THREE.MeshStandardMaterial({ color: '#f9f4ec' }));
    backWall.position.set(0, 6, -14);
    this.scene.add(backWall);
    const sideWall = new THREE.Mesh(new THREE.PlaneGeometry(42, 12), new THREE.MeshStandardMaterial({ color: '#f0eadf' }));
    sideWall.position.set(-14, 6, 0);
    sideWall.rotation.y = Math.PI / 2;
    this.scene.add(sideWall);
    const strip = new THREE.Mesh(new THREE.BoxGeometry(42, 0.16, 0.16), new THREE.MeshStandardMaterial({ color: '#c98f56' }));
    strip.position.set(0, 0.08, -14);
    this.scene.add(strip);
  }

  private addSupports(): void {
    const tableConfigs = [
      { id: 'table-amber-round', label: 'amber-round-table', colorName: 'amber', colorHex: '#c58a43', accentHex: 0xc58a43, tableShape: 'round' as const, radius: 2.3, height: 1.1, position: new THREE.Vector3(0, 1.1, 0), tags: ['amber', 'round', 'table'] },
      { id: 'table-navy-square', label: 'blue-square-table', colorName: 'blue', colorHex: '#51739a', accentHex: 0x51739a, tableShape: 'square' as const, width: 3.2, depth: 3.2, height: 1.02, position: new THREE.Vector3(-5.8, 1.02, 4.5), tags: ['blue', 'square', 'table'] },
      { id: 'table-mint-round', label: 'green-round-table', colorName: 'green', colorHex: '#7b9f74', accentHex: 0x7b9f74, tableShape: 'round' as const, radius: 2.0, height: 1.12, position: new THREE.Vector3(6.2, 1.12, -3.8), tags: ['green', 'round', 'table'] },
      { id: 'table-rose-square', label: 'red-square-table', colorName: 'red', colorHex: '#b97c83', accentHex: 0xb97c83, tableShape: 'square' as const, width: 2.8, depth: 2.8, height: 1.05, position: new THREE.Vector3(3.6, 1.05, 6.3), tags: ['red', 'square', 'table'] }
    ];

    for (const config of tableConfigs) {
      const top = new THREE.Mesh(
        config.tableShape === 'round' ? new THREE.CylinderGeometry(config.radius!, config.radius!, 0.18, 48) : new THREE.BoxGeometry(config.width!, 0.18, config.depth!),
        new THREE.MeshStandardMaterial({ color: config.colorHex, roughness: 0.66 })
      );
      top.position.set(config.position.x, config.position.y, config.position.z);
      top.castShadow = true;
      top.receiveShadow = true;
      this.scene.add(top);
      if (config.tableShape === 'round') {
        const leg = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.38, config.height - 0.05, 24), new THREE.MeshStandardMaterial({ color: '#7c4d2c', roughness: 0.72 }));
        leg.position.set(config.position.x, (config.height - 0.05) / 2, config.position.z);
        leg.castShadow = true;
        this.scene.add(leg);
      } else {
        for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
          const leg = new THREE.Mesh(new THREE.BoxGeometry(0.16, config.height - 0.08, 0.16), new THREE.MeshStandardMaterial({ color: '#6f513c', roughness: 0.72 }));
          leg.position.set(config.position.x + sx * ((config.width ?? 2.8) * 0.4), (config.height - 0.08) / 2, config.position.z + sz * ((config.depth ?? 2.8) * 0.4));
          leg.castShadow = true;
          this.scene.add(leg);
        }
      }
      this.supports.set(config.id, {
        mesh: top,
        accentColor: config.accentHex,
        stackedCount: 0,
        lidClosed: true,
        containedItemIds: [],
        data: { id: config.id, kind: 'table', label: config.label, color: config.colorName, tableShape: config.tableShape, radius: config.radius, width: config.width, depth: config.depth, height: config.height, position: vectorToObject(config.position), tags: config.tags }
      });
    }

    const boxConfigs = [
      { id: 'box-ivory-right', label: 'beige-box', colorName: 'beige', colorHex: '#c7b39a', accentHex: 0xc7b39a, width: 1.9, depth: 1.6, height: 1.05, position: new THREE.Vector3(9.1, 0.52, 4.8), tags: ['beige', 'ivory', 'box'] },
      { id: 'box-blue-left', label: 'blue-box', colorName: 'blue', colorHex: '#5b78a6', accentHex: 0x5b78a6, width: 1.7, depth: 1.7, height: 0.98, position: new THREE.Vector3(-8.8, 0.49, -2.9), tags: ['blue', 'box'] },
      { id: 'box-green-far', label: 'green-box', colorName: 'green', colorHex: '#78936d', accentHex: 0x78936d, width: 1.8, depth: 1.8, height: 1.08, position: new THREE.Vector3(7.4, 0.54, -8.3), tags: ['green', 'box'] }
    ];

    for (const config of boxConfigs) {
      const wallMaterial = new THREE.MeshStandardMaterial({ color: config.colorHex, roughness: 0.84 });
      const linerMaterial = new THREE.MeshStandardMaterial({ color: '#4c3b29', roughness: 0.96 });
      const boxGroup = new THREE.Group();
      boxGroup.position.copy(config.position);
      const thickness = 0.12;
      const halfWidth = config.width / 2;
      const halfDepth = config.depth / 2;
      const halfHeight = config.height / 2;

      const bottom = new THREE.Mesh(new THREE.BoxGeometry(config.width, thickness, config.depth), wallMaterial);
      bottom.position.y = -halfHeight + thickness / 2;
      bottom.castShadow = true;
      bottom.receiveShadow = true;
      boxGroup.add(bottom);

      const frontWall = new THREE.Mesh(new THREE.BoxGeometry(config.width, config.height, thickness), wallMaterial);
      frontWall.position.set(0, 0, halfDepth - thickness / 2);
      frontWall.castShadow = true;
      frontWall.receiveShadow = true;
      boxGroup.add(frontWall);

      const backWall = new THREE.Mesh(new THREE.BoxGeometry(config.width, config.height, thickness), wallMaterial);
      backWall.position.set(0, 0, -halfDepth + thickness / 2);
      backWall.castShadow = true;
      backWall.receiveShadow = true;
      boxGroup.add(backWall);

      const leftWall = new THREE.Mesh(new THREE.BoxGeometry(thickness, config.height, config.depth - thickness * 2), wallMaterial);
      leftWall.position.set(-halfWidth + thickness / 2, 0, 0);
      leftWall.castShadow = true;
      leftWall.receiveShadow = true;
      boxGroup.add(leftWall);

      const rightWall = new THREE.Mesh(new THREE.BoxGeometry(thickness, config.height, config.depth - thickness * 2), wallMaterial);
      rightWall.position.set(halfWidth - thickness / 2, 0, 0);
      rightWall.castShadow = true;
      rightWall.receiveShadow = true;
      boxGroup.add(rightWall);

      const rimMaterial = new THREE.MeshStandardMaterial({ color: '#efe6d7', roughness: 0.7, metalness: 0.04 });
      for (const [x, z, width, depth] of [
        [0, halfDepth - thickness / 2, config.width, thickness],
        [0, -halfDepth + thickness / 2, config.width, thickness],
        [-halfWidth + thickness / 2, 0, thickness, config.depth - thickness * 2],
        [halfWidth - thickness / 2, 0, thickness, config.depth - thickness * 2]
      ] as const) {
        const rim = new THREE.Mesh(new THREE.BoxGeometry(width, 0.05, depth), rimMaterial);
        rim.position.set(x, halfHeight + 0.025, z);
        rim.castShadow = true;
        boxGroup.add(rim);
      }

      const linerBottom = new THREE.Mesh(new THREE.BoxGeometry(config.width - 0.28, 0.04, config.depth - 0.28), linerMaterial);
      linerBottom.position.y = -halfHeight + thickness + 0.02;
      boxGroup.add(linerBottom);

      const lidPivot = new THREE.Group();
      lidPivot.position.set(0, halfHeight + 0.03, -halfDepth + 0.04);
      const lidPanel = new THREE.Mesh(
        new THREE.BoxGeometry(config.width + 0.02, 0.08, config.depth + 0.02),
        new THREE.MeshStandardMaterial({ color: config.colorHex, roughness: 0.78, metalness: 0.08 })
      );
      lidPanel.position.set(0, 0.04, halfDepth - 0.02);
      lidPanel.castShadow = true;
      lidPanel.receiveShadow = true;
      lidPivot.add(lidPanel);
      const handle = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.34, 16), new THREE.MeshStandardMaterial({ color: '#f4e9cf', metalness: 0.25, roughness: 0.22 }));
      handle.rotation.z = Math.PI / 2;
      handle.position.set(0, 0.1, halfDepth - 0.16);
      lidPivot.add(handle);
      lidPivot.rotation.x = 0;
      boxGroup.add(lidPivot);

      this.scene.add(boxGroup);
      this.supports.set(config.id, {
        mesh: boxGroup,
        accentColor: config.accentHex,
        stackedCount: 0,
        lidPivot,
        lidPanel,
        lidClosed: true,
        containedItemIds: [],
        data: { id: config.id, kind: 'box', label: config.label, color: config.colorName, width: config.width, depth: config.depth, height: config.height, position: vectorToObject(config.position), tags: config.tags, lidClosed: true, containedItemIds: [] }
      });
    }
  }
  private addMovableObjects(): void {
    const itemConfigs = [
      { id: 'apple-red-large', kind: 'apple', label: 'large-red-apple', color: 'red', hex: '#d34234', radius: 0.3, supportId: 'table-amber-round', local: new THREE.Vector3(-0.75, 0, 0.35), tags: ['red', 'largest'] },
      { id: 'apple-red-small', kind: 'apple', label: 'small-red-apple', color: 'red', hex: '#b52324', radius: 0.2, supportId: 'table-amber-round', local: new THREE.Vector3(0.8, 0, -0.15), tags: ['red', 'small'] },
      { id: 'apple-green-medium', kind: 'apple', label: 'green-apple', color: 'green', hex: '#77a046', radius: 0.24, supportId: 'table-amber-round', local: new THREE.Vector3(0.1, 0, 0.85), tags: ['green'] },
      { id: 'cube-blue', kind: 'cube', label: 'blue-cube', color: 'blue', hex: '#3d79c5', width: 0.42, depth: 0.42, height: 0.42, shape: 'cube', supportId: 'table-navy-square', local: new THREE.Vector3(-0.6, 0, -0.45), tags: ['blue', 'square'] },
      { id: 'cube-orange', kind: 'cube', label: 'orange-cube', color: 'orange', hex: '#de8641', width: 0.35, depth: 0.35, height: 0.35, shape: 'cube', supportId: 'table-navy-square', local: new THREE.Vector3(0.65, 0, 0.25), tags: ['orange'] },
      { id: 'pyramid-yellow', kind: 'pyramid', label: 'yellow-pyramid', color: 'yellow', hex: '#dcb643', width: 0.44, depth: 0.44, height: 0.5, shape: 'triangle', supportId: 'table-mint-round', local: new THREE.Vector3(-0.42, 0, 0.3), tags: ['yellow', 'triangle'] },
      { id: 'cylinder-teal', kind: 'cylinder', label: 'teal-cylinder', color: 'teal', hex: '#4ca4a0', width: 0.34, depth: 0.34, height: 0.52, shape: 'cylinder', supportId: 'table-mint-round', local: new THREE.Vector3(0.62, 0, -0.52), tags: ['teal'] },
      { id: 'sphere-purple', kind: 'sphere', label: 'purple-sphere', color: 'purple', hex: '#8d5cb1', radius: 0.24, supportId: 'table-rose-square', local: new THREE.Vector3(-0.45, 0, -0.4), tags: ['purple'] },
      { id: 'cube-red', kind: 'cube', label: 'red-cube', color: 'red', hex: '#c35456', width: 0.38, depth: 0.38, height: 0.38, shape: 'cube', supportId: 'table-rose-square', local: new THREE.Vector3(0.5, 0, 0.4), tags: ['red'] },
      { id: 'sphere-blue', kind: 'sphere', label: 'blue-sphere', color: 'blue', hex: '#4f80d9', radius: 0.18, supportId: 'table-rose-square', local: new THREE.Vector3(0.05, 0, -0.15), tags: ['blue'] }
    ] as const;

    for (const config of itemConfigs) {
      const support = this.supports.get(config.supportId);
      if (!support) {
        continue;
      }
      const mesh = this.createItemMesh(config.kind, config.hex, config);
      mesh.position.set(support.data.position.x + config.local.x, support.data.position.y + 0.08 + supportHeight(config), support.data.position.z + config.local.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      const data: SceneObject = {
        id: config.id,
        kind: config.kind,
        label: config.label,
        color: config.color,
        shape: 'shape' in config ? config.shape : config.kind,
        radius: 'radius' in config ? config.radius : undefined,
        width: 'width' in config ? config.width : undefined,
        depth: 'depth' in config ? config.depth : undefined,
        height: 'height' in config ? config.height : undefined,
        position: vectorToObject(mesh.position),
        tags: [...config.tags, config.supportId],
        supportId: config.supportId
      };
      this.items.set(config.id, {
        mesh,
        data,
        homePosition: mesh.position.clone(),
        homeQuaternion: mesh.quaternion.clone(),
        hoverSeed: Math.random() * Math.PI * 2,
        homeSupportId: config.supportId,
        restingSupportId: config.supportId
      });
    }
  }

  private createItemMesh(kind: string, color: string, config: Record<string, unknown>): THREE.Object3D {
    if (kind === 'apple') {
      const radius = Number(config.radius ?? 0.22);
      const apple = new THREE.Mesh(new THREE.SphereGeometry(radius, 28, 28), new THREE.MeshStandardMaterial({ color, roughness: 0.42, metalness: 0.04 }));
      const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 0.12), new THREE.MeshStandardMaterial({ color: '#5f3b1f' }));
      stem.position.set(0, radius + 0.06, 0);
      apple.add(stem);
      const leaf = new THREE.Mesh(new THREE.SphereGeometry(0.05, 12, 12), new THREE.MeshStandardMaterial({ color: '#3d9d41' }));
      leaf.scale.set(1.6, 0.4, 0.8);
      leaf.position.set(0.05, radius + 0.1, 0);
      apple.add(leaf);
      return apple;
    }
    if (kind === 'cube') {
      const size = Number(config.width ?? 0.35);
      return new THREE.Mesh(new THREE.BoxGeometry(size, size, size), new THREE.MeshStandardMaterial({ color, roughness: 0.38, metalness: 0.12 }));
    }
    if (kind === 'pyramid') {
      return new THREE.Mesh(new THREE.ConeGeometry(Number(config.width ?? 0.38), Number(config.height ?? 0.5), 4), new THREE.MeshStandardMaterial({ color, roughness: 0.46, metalness: 0.08 }));
    }
    if (kind === 'cylinder') {
      return new THREE.Mesh(new THREE.CylinderGeometry(Number(config.width ?? 0.18), Number(config.depth ?? 0.18), Number(config.height ?? 0.5), 24), new THREE.MeshStandardMaterial({ color, roughness: 0.36, metalness: 0.18 }));
    }
    return new THREE.Mesh(new THREE.SphereGeometry(Number(config.radius ?? 0.22), 24, 24), new THREE.MeshStandardMaterial({ color, roughness: 0.34, metalness: 0.12 }));
  }

  private addRobot(): void {
    this.robotRoot.position.set(-6.8, 0, -5.6);
    this.robotRoot.rotation.y = Math.PI / 4;
    this.scene.add(this.robotRoot);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.86, 0.92, 0.34, 32), new THREE.MeshStandardMaterial({ color: '#374151', metalness: 0.45, roughness: 0.48 }));
    base.position.y = 0.17;
    base.castShadow = true;
    this.robotRoot.add(base);
    for (const offset of [-0.45, 0.45]) {
      const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.18, 0.16, 18), new THREE.MeshStandardMaterial({ color: '#1f2937', roughness: 0.55 }));
      wheel.rotation.z = Math.PI / 2;
      wheel.position.set(offset, 0.16, 0.56);
      this.robotRoot.add(wheel);
      const wheelBack = wheel.clone();
      wheelBack.position.z = -0.56;
      this.robotRoot.add(wheelBack);
    }
    this.robotRoot.add(this.robotUpper);
    const torso = new THREE.Mesh(new THREE.BoxGeometry(0.96, 1.25, 0.82), new THREE.MeshStandardMaterial({ color: '#dbe4ed', metalness: 0.18, roughness: 0.42 }));
    torso.position.y = 1.02;
    torso.castShadow = true;
    this.robotUpper.add(torso);
    const chest = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.26, 0.06), new THREE.MeshStandardMaterial({ color: '#0f172a', emissive: '#16324f', emissiveIntensity: 0.45 }));
    chest.position.set(0, 1.07, 0.45);
    this.robotUpper.add(chest);
    const neck = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.28, 16), new THREE.MeshStandardMaterial({ color: '#576273', metalness: 0.54, roughness: 0.4 }));
    neck.position.y = 1.78;
    this.robotUpper.add(neck);
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.42, 0.52), new THREE.MeshStandardMaterial({ color: '#e5eef5', metalness: 0.12, roughness: 0.38 }));
    head.position.set(0, 2.08, 0.02);
    this.robotUpper.add(head);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.14, 0.08), new THREE.MeshStandardMaterial({ color: '#111827', emissive: '#1b3250', emissiveIntensity: 0.68 }));
    visor.position.set(0, 2.1, 0.29);
    this.robotUpper.add(visor);
    this.headMount.position.set(0, 2.22, 0.18);
    this.robotUpper.add(this.headMount);
    this.eyeCamera.position.set(0, 0.08, 0.08);
    this.headMount.add(this.eyeCamera);
    this.eyeLookTarget.position.set(0, 0.12, 4.8);
    this.headMount.add(this.eyeLookTarget);
    const shoulderBase = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.18, 0.24), new THREE.MeshStandardMaterial({ color: '#101827', metalness: 0.58, roughness: 0.28 }));
    shoulderBase.position.copy(ARM_SHOULDER_OFFSET);
    this.robotUpper.add(shoulderBase);
    this.shoulderPivot.position.copy(ARM_SHOULDER_OFFSET);
    this.robotUpper.add(this.shoulderPivot);
    const upperArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.62, 8, 16), new THREE.MeshStandardMaterial({ color: '#6b7280', metalness: 0.52, roughness: 0.35 }));
    upperArm.position.y = -ARM_UPPER_LENGTH * 0.5;
    upperArm.castShadow = true;
    this.shoulderPivot.add(upperArm);
    this.elbowPivot.position.y = -ARM_UPPER_LENGTH;
    this.shoulderPivot.add(this.elbowPivot);
    const forearm = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.56, 8, 16), new THREE.MeshStandardMaterial({ color: '#8c97a3', metalness: 0.48, roughness: 0.34 }));
    forearm.position.y = -ARM_FOREARM_LENGTH * 0.5;
    forearm.castShadow = true;
    this.elbowPivot.add(forearm);
    this.wristPivot.position.y = -ARM_FOREARM_LENGTH;
    this.elbowPivot.add(this.wristPivot);
    const wristHousing = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.2, 0.18), new THREE.MeshStandardMaterial({ color: '#1f2937', metalness: 0.55, roughness: 0.32 }));
    wristHousing.position.y = -0.08;
    this.wristPivot.add(wristHousing);
    const palm = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.12, 0.2), new THREE.MeshStandardMaterial({ color: '#2d3748', metalness: 0.48, roughness: 0.3 }));
    palm.position.y = -0.18;
    palm.castShadow = true;
    this.wristPivot.add(palm);
    const wristBrace = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.18, 18), new THREE.MeshStandardMaterial({ color: '#8c97a3', metalness: 0.56, roughness: 0.28 }));
    wristBrace.rotation.z = Math.PI / 2;
    wristBrace.position.set(0, -0.11, 0);
    this.wristPivot.add(wristBrace);
    this.gripperMount.position.y = -0.12;
    this.wristPivot.add(this.gripperMount);
    const fingerGeometry = new THREE.BoxGeometry(0.055, 0.28, 0.1);
    const fingerMaterial = new THREE.MeshStandardMaterial({ color: '#111827', metalness: 0.46, roughness: 0.28 });
    const padMaterial = new THREE.MeshStandardMaterial({ color: '#f59e0b', roughness: 0.62, metalness: 0.04 });
    this.leftFinger.geometry = fingerGeometry;
    this.leftFinger.material = fingerMaterial;
    this.leftFinger.position.set(-0.065, -0.14, 0);
    this.leftFinger.castShadow = true;
    this.gripperMount.add(this.leftFinger);
    const leftPad = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, 0.08), padMaterial);
    leftPad.position.set(0.018, -0.07, 0);
    this.leftFinger.add(leftPad);
    this.rightFinger.geometry = fingerGeometry;
    this.rightFinger.material = fingerMaterial;
    this.rightFinger.position.set(0.065, -0.14, 0);
    this.rightFinger.castShadow = true;
    this.gripperMount.add(this.rightFinger);
    const rightPad = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.15, 0.08), padMaterial);
    rightPad.position.set(-0.018, -0.07, 0);
    this.rightFinger.add(rightPad);
    this.setArmPose({ stage: 'home', baseYaw: this.robotRoot.rotation.y, shoulder: -0.32, elbow: 1.05, wrist: -0.73, gripper: 0.05 });
    this.staticObjects.set('robot-01', { id: 'robot-01', kind: 'robot', label: 'robot', position: vectorToObject(this.robotRoot.position) });
  }

  private async performPickSequence(item: ItemEntity, onStatus: (message: string) => void): Promise<void> {
    const objectWorld = item.mesh.getWorldPosition(new THREE.Vector3());
    const objectHeight = this.getItemHeight(item);
    const footprint = this.getItemFootprint(item);
    const approachDirection = new THREE.Vector3(objectWorld.x - this.robotRoot.position.x, 0, objectWorld.z - this.robotRoot.position.z);
    if (approachDirection.lengthSq() < 1e-6) {
      approachDirection.set(Math.sin(this.robotRoot.rotation.y), 0, Math.cos(this.robotRoot.rotation.y));
    }
    approachDirection.normalize();
    const sideOffset = footprint + 0.28;
    const contactOffset = Math.max(0.03, footprint * 0.12);
    const preGrasp = objectWorld.clone().sub(approachDirection.clone().multiplyScalar(sideOffset));
    preGrasp.y = objectWorld.y + objectHeight * 0.42 + 0.08;
    const contact = objectWorld.clone().sub(approachDirection.clone().multiplyScalar(contactOffset));
    contact.y = objectWorld.y + objectHeight * 0.42;
    const lift = contact.clone();
    lift.y += Math.max(0.22, objectHeight * 0.9);
    const retreat = lift.clone().sub(approachDirection.clone().multiplyScalar(0.22));
    retreat.y += 0.04;
    const baseYaw = Math.atan2(objectWorld.x - this.robotRoot.position.x, objectWorld.z - this.robotRoot.position.z);

    onStatus('机器人对准目标并确认抓取姿态。');
    await this.moveArmToWorldTarget(preGrasp, { stage: 'pick_scan', durationMs: 460, baseYaw, gripper: 0.05, wristBias: -0.08 });
    onStatus('机械臂沿侧向轨迹平滑接近目标。');
    await this.moveArmToWorldTarget(contact, { stage: 'pick_approach', durationMs: 520, baseYaw, gripper: 0.034, wristBias: -0.02, toolLength: 0.14 });
    onStatus('夹爪贴合目标表面并逐步闭合。');
    await this.animateGripperTo(this.getClosedGripValue(item), 240, 'pick_grasp');
    await this.attachItem(item, onStatus);
    onStatus('机械臂抬升目标并离开支撑面。');
    await this.moveArmToWorldTarget(lift, { stage: 'pick_lift', durationMs: 360, baseYaw, gripper: this.getClosedGripValue(item), wristBias: -0.18 });
    onStatus('机械臂携带目标后撤到安全姿态。');
    await this.moveArmToWorldTarget(retreat, { stage: 'pick_retreat', durationMs: 320, baseYaw, gripper: this.getClosedGripValue(item), wristBias: -0.2 });
  }

  private async performPlaceSequence(
    item: ItemEntity,
    targetBoxId: string,
    placementRelation: 'inside' | 'near',
    onStatus: (message: string) => void
  ): Promise<void> {
    const box = this.supports.get(targetBoxId);
    if (!box) {
      return;
    }
    const placeOnTable = box.data.kind === 'table';
    const settlePosition = placeOnTable
      ? this.resolveTablePlacementPosition(box, item)
      : placementRelation === 'near'
        ? this.resolveNearPlacementPosition(box, item)
        : this.resolveBoxDropPosition(box, item);
    const approachPosition = placeOnTable
      ? this.resolveTablePlacementApproach(box, item, settlePosition)
      : placementRelation === 'near'
        ? this.resolveNearPlacementApproach(box, item, settlePosition)
        : this.resolveBoxApproachPosition(box, item, settlePosition);
    const hoverPosition = approachPosition.clone();
    hoverPosition.y += placementRelation === 'near' ? 0.08 : 0.16;
    const insertPosition = placeOnTable || placementRelation === 'near'
      ? hoverPosition.clone()
      : new THREE.Vector3(settlePosition.x, hoverPosition.y - 0.04, settlePosition.z);
    const lowerPosition = settlePosition.clone();
    lowerPosition.y += Math.max(0.08, this.getItemHeight(item) * (placementRelation === 'near' ? 0.28 : 0.5));
    const baseYaw = Math.atan2(box.data.position.x - this.robotRoot.position.x, box.data.position.z - this.robotRoot.position.z);
    const closedGrip = this.getClosedGripValue(item);

    onStatus(placementRelation === 'near' ? '机械臂在箱体旁侧上方稳定悬停。' : placeOnTable ? '机械臂在桌面上方稳定悬停。' : '机械臂先在箱口外侧稳定悬停。');
    await this.moveArmToWorldTarget(hoverPosition, { stage: 'place_approach', durationMs: 460, baseYaw, gripper: closedGrip, wristBias: -0.18 });

    if (!placeOnTable && placementRelation !== 'near') {
      onStatus('机械臂仅沿箱口开口方向短距离伸入。');
      await this.moveArmToWorldTarget(insertPosition, { stage: 'place_insert', durationMs: 260, baseYaw, gripper: closedGrip, wristBias: -0.2 });
    }

    onStatus(placementRelation === 'near' ? '机械臂在箱旁缓慢下放目标。' : placeOnTable ? '机械臂在桌面上缓慢下放目标。' : '机械臂沿箱口垂直下放目标。');
    await this.moveArmToWorldTarget(lowerPosition, { stage: 'place_lower', durationMs: 320, baseYaw, gripper: closedGrip, wristBias: -0.24 });
    await this.releaseItem(item, targetBoxId, placementRelation, onStatus);
    onStatus('机械臂松手后平稳回撤。');
    await this.moveArmToWorldTarget(hoverPosition, { stage: 'place_retreat', durationMs: 300, baseYaw, gripper: 0.05, wristBias: -0.12 });
  }

  private async attachItem(item: ItemEntity, onStatus: (message: string) => void): Promise<void> {
    const previousSupportId = item.restingSupportId;
    if (previousSupportId?.startsWith('box-')) {
      const sourceBox = this.supports.get(previousSupportId);
      if (sourceBox) {
        sourceBox.containedItemIds = sourceBox.containedItemIds.filter((id) => id !== item.data.id);
        sourceBox.data.containedItemIds = [...sourceBox.containedItemIds];
      }
    }

    const heldPosition = this.getHeldLocalPosition(item);
    const heldQuaternion = this.getHeldLocalQuaternion(item);
    const worldStart = item.mesh.getWorldPosition(new THREE.Vector3());
    const startQuaternion = item.mesh.getWorldQuaternion(new THREE.Quaternion());
    const gripQuaternion = this.gripperMount.getWorldQuaternion(new THREE.Quaternion());
    const heldWorldQuaternion = gripQuaternion.clone().multiply(heldQuaternion.clone());
    const heldWorldPosition = this.gripperMount.localToWorld(heldPosition.clone());
    const latchPosition = worldStart.clone().lerp(heldWorldPosition, 0.82);

    onStatus('夹爪闭合后将目标轻压入手爪中心。');
    await this.tween(180, (progress) => {
      item.mesh.position.lerpVectors(worldStart, latchPosition, progress);
      item.mesh.quaternion.slerpQuaternions(startQuaternion, heldWorldQuaternion, progress * 0.8);
    });

    this.carriedItemId = item.data.id;
    item.restingSupportId = undefined;
    item.data.supportId = undefined;
    item.mesh.position.copy(heldWorldPosition);
    item.mesh.quaternion.copy(heldWorldQuaternion);
    this.scene.attach(item.mesh);
    this.gripperMount.attach(item.mesh);
    item.mesh.position.copy(heldPosition);
    item.mesh.quaternion.copy(heldQuaternion);
  }

  private async releaseItem(
    item: ItemEntity,
    targetBoxId: string,
    placementRelation: 'inside' | 'near',
    onStatus: (message: string) => void
  ): Promise<void> {
    const box = this.supports.get(targetBoxId);
    if (!box) {
      this.carriedItemId = undefined;
      return;
    }
    const placeOnTable = box.data.kind === 'table';
    const settlePosition = placeOnTable
      ? this.resolveTablePlacementPosition(box, item)
      : placementRelation === 'near'
        ? this.resolveNearPlacementPosition(box, item)
        : this.resolveBoxDropPosition(box, item);
    const settleQuaternion = (placementRelation === 'near' || placeOnTable)
      ? item.homeQuaternion.clone()
      : new THREE.Quaternion().setFromEuler(new THREE.Euler(0, Math.random() * Math.PI, 0));
    const currentWorldPosition = item.mesh.getWorldPosition(new THREE.Vector3());
    const currentWorldQuaternion = item.mesh.getWorldQuaternion(new THREE.Quaternion());
    this.scene.attach(item.mesh);
    item.mesh.position.copy(currentWorldPosition);
    item.mesh.quaternion.copy(currentWorldQuaternion);

    const dropHeight = placementRelation === 'near' || placeOnTable ? 0.02 : 0.08;
    const dropStart = currentWorldPosition.clone();
    const dropEnd = settlePosition.clone();
    dropEnd.y = Math.max(dropEnd.y, settlePosition.y);

    onStatus(placementRelation === 'near' ? '夹爪松开，目标稳定停放在箱体旁边。' : placeOnTable ? '夹爪松开，目标稳定停放在桌面上。' : '夹爪张开，目标缓慢落入箱体内部。');
    await this.tween(300, (progress) => {
      const eased = smootherstep(progress);
      item.mesh.position.lerpVectors(dropStart, dropEnd.clone().setY(dropEnd.y + (1 - eased) * dropHeight), eased);
      item.mesh.quaternion.slerpQuaternions(currentWorldQuaternion, settleQuaternion, eased);
    });
    await this.animateGripperTo(0.05, 180, 'release_open');

    item.mesh.position.copy(settlePosition);
    item.mesh.quaternion.copy(settleQuaternion);
    item.restingSupportId = placeOnTable || placementRelation === 'inside' ? targetBoxId : undefined;
    item.data.supportId = item.restingSupportId;
    if (!placeOnTable && placementRelation === 'inside') {
      if (!box.containedItemIds.includes(item.data.id)) {
        box.containedItemIds.push(item.data.id);
      }
      box.data.containedItemIds = [...box.containedItemIds];
    }
    this.carriedItemId = undefined;
  }

  private async setBoxLidState(box: SupportEntity, closed: boolean): Promise<void> {
    if (!box.lidPivot || box.lidClosed === closed) {
      return;
    }
    const start = box.lidPivot.rotation.x;
    const end = closed ? 0 : -Math.PI * 0.92;
    await this.tween(320, (progress) => {
      box.lidPivot!.rotation.x = THREE.MathUtils.lerp(start, end, smootherstep(progress));
    });
    box.lidClosed = closed;
    box.data.lidClosed = closed;
  }

  private resolveTablePlacementApproach(table: SupportEntity, item: ItemEntity, settlePosition: THREE.Vector3): THREE.Vector3 {
    return settlePosition.clone().setY(settlePosition.y + this.getItemHeight(item) * 0.9 + 0.18);
  }

  private resolveTablePlacementPosition(table: SupportEntity, item: ItemEntity): THREE.Vector3 {
    const sideDirection = new THREE.Vector3(this.robotRoot.position.x - table.data.position.x, 0, this.robotRoot.position.z - table.data.position.z);
    if (sideDirection.lengthSq() < 1e-6) {
      sideDirection.set(1, 0, 0);
    }
    sideDirection.normalize();
    const tangent = new THREE.Vector3(-sideDirection.z, 0, sideDirection.x);
    const radial = Math.min(Math.max(0.18, supportSearchRadius(table.data) * 0.35), 0.62);
    return new THREE.Vector3(
      table.data.position.x + tangent.x * radial,
      table.data.position.y + (table.data.height ?? 1.0) * 0.5 + this.getItemHeight(item) * 0.5 + 0.02,
      table.data.position.z + tangent.z * radial
    );
  }

  private resolveNearPlacementApproach(box: SupportEntity, item: ItemEntity, settlePosition: THREE.Vector3): THREE.Vector3 {
    return settlePosition.clone().setY(settlePosition.y + this.getItemHeight(item) * 0.9 + 0.16);
  }

  private resolveNearPlacementPosition(box: SupportEntity, item: ItemEntity): THREE.Vector3 {
    const sideDirection = new THREE.Vector3(this.robotRoot.position.x - box.data.position.x, 0, this.robotRoot.position.z - box.data.position.z);
    if (sideDirection.lengthSq() < 1e-6) {
      sideDirection.set(1, 0, 0);
    }
    sideDirection.normalize();
    const tangent = new THREE.Vector3(-sideDirection.z, 0, sideDirection.x);
    const offset = supportSearchRadius(box.data) + this.getItemFootprint(item) + 0.28;
    return new THREE.Vector3(
      box.data.position.x + sideDirection.x * offset + tangent.x * 0.18,
      0.06 + this.getItemHeight(item) * 0.5,
      box.data.position.z + sideDirection.z * offset + tangent.z * 0.18
    );
  }
  private resolveBoxApproachPosition(box: SupportEntity, item: ItemEntity, settlePosition: THREE.Vector3): THREE.Vector3 {
    const sideDirection = new THREE.Vector3(this.robotRoot.position.x - box.data.position.x, 0, this.robotRoot.position.z - box.data.position.z);
    if (sideDirection.lengthSq() < 1e-6) {
      sideDirection.set(1, 0, 0);
    }
    sideDirection.normalize();
    const outsideOffset = supportSearchRadius(box.data) + this.getItemFootprint(item) * 0.7 + 0.42;
    return new THREE.Vector3(
      box.data.position.x + sideDirection.x * outsideOffset,
      box.data.position.y + (box.data.height ?? 1.0) * 0.5 + this.getItemHeight(item) * 0.5 + 0.34,
      box.data.position.z + sideDirection.z * outsideOffset
    );
  }

  private resolveBoxDropPosition(box: SupportEntity, item: ItemEntity): THREE.Vector3 {
    box.stackedCount += 1;
    const index = box.stackedCount - 1;
    const sideDirection = new THREE.Vector3(this.robotRoot.position.x - box.data.position.x, 0, this.robotRoot.position.z - box.data.position.z);
    if (sideDirection.lengthSq() < 1e-6) {
      sideDirection.set(1, 0, 0);
    }
    sideDirection.normalize();
    const tangent = new THREE.Vector3(-sideDirection.z, 0, sideDirection.x);
    const footprint = this.getItemFootprint(item);
    const halfWidth = (box.data.width ?? 1.6) * 0.5 - 0.18;
    const halfDepth = (box.data.depth ?? 1.6) * 0.5 - 0.18;
    const inwardOffset = Math.max(0.04, Math.min(halfWidth, halfDepth) - footprint - 0.3);
    const lateralBand = Math.min(Math.max(0.0, Math.min(halfWidth, halfDepth) - footprint - 0.12), 0.16);
    const lateralOffset = index % 2 === 0 ? -lateralBand : lateralBand;
    const itemHeight = this.getItemHeight(item);
    const floorY = box.data.position.y - (box.data.height ?? 1.0) * 0.5 + 0.14;
    const stackLift = Math.floor(index / 2) * (itemHeight * 0.65 + 0.05);
    return new THREE.Vector3(
      box.data.position.x + sideDirection.x * inwardOffset + tangent.x * lateralOffset,
      floorY + itemHeight * 0.5 + stackLift,
      box.data.position.z + sideDirection.z * inwardOffset + tangent.z * lateralOffset
    );
  }

  private getHeldLocalPosition(item: ItemEntity): THREE.Vector3 {
    const itemHeight = this.getItemHeight(item);
    const offsetY = -0.14 - Math.min(0.11, itemHeight * 0.16);
    return new THREE.Vector3(0, offsetY, 0);
  }

  private getHeldLocalQuaternion(item: ItemEntity): THREE.Quaternion {
    const euler = new THREE.Euler(0, 0, 0);
    if (item.data.kind === 'pyramid') {
      euler.z = Math.PI * 0.25;
    } else if (item.data.kind === 'cylinder') {
      euler.z = Math.PI * 0.08;
    }
    return new THREE.Quaternion().setFromEuler(euler);
  }

  private getItemHeight(item: ItemEntity): number {
    return item.data.height ?? (item.data.radius ? item.data.radius * 2 : item.data.width ?? 0.32);
  }

  private getItemFootprint(item: ItemEntity): number {
    if (item.data.radius) {
      return item.data.radius;
    }
    return Math.max(item.data.width ?? 0.18, item.data.depth ?? 0.18) * 0.5;
  }

  private getClosedGripValue(item: ItemEntity): number {
    const footprint = this.getItemFootprint(item);
    return THREE.MathUtils.clamp(footprint * 0.018, 0.004, 0.014);
  }
  private async animateAlongPath(path: PathNode[]): Promise<void> {
    if (path.length < 2) {
      return;
    }
    const points = path.map((node) => new THREE.Vector3(node.x, 0, node.z));
    const curve = new THREE.CatmullRomCurve3(points, false, 'catmullrom', 0.14);
    const samples = curve.getPoints(Math.max(48, path.length * 10));
    const distances = [0];
    for (let index = 1; index < samples.length; index += 1) {
      distances[index] = distances[index - 1] + samples[index].distanceTo(samples[index - 1]);
    }
    const totalLength = distances[distances.length - 1] || 0;
    if (totalLength <= 0.001) {
      return;
    }

    await this.tween(Math.max(1500, totalLength * 360), (progress) => {
      const travelled = progress * totalLength;
      let segmentIndex = 1;
      while (segmentIndex < distances.length && distances[segmentIndex] < travelled) {
        segmentIndex += 1;
      }
      const prevIndex = Math.max(0, segmentIndex - 1);
      const nextIndex = Math.min(samples.length - 1, segmentIndex);
      const startDistance = distances[prevIndex];
      const endDistance = distances[nextIndex] || totalLength;
      const span = Math.max(endDistance - startDistance, 1e-6);
      const localT = THREE.MathUtils.clamp((travelled - startDistance) / span, 0, 1);
      const position = samples[prevIndex].clone().lerp(samples[nextIndex], localT);
      const lookAhead = samples[Math.min(samples.length - 1, nextIndex + 2)] ?? samples[nextIndex];
      this.robotRoot.position.set(position.x, 0, position.z);
      const targetYaw = Math.atan2(lookAhead.x - position.x, lookAhead.z - position.z);
      this.robotRoot.rotation.y = dampAngle(this.robotRoot.rotation.y, targetYaw, 0.28);
      this.robotUpper.position.y = Math.sin(progress * totalLength * 3.2) * 0.04;
      this.headMount.rotation.x = -0.02 + Math.sin(progress * totalLength * 1.6) * 0.025;
    });

    const finalPoint = samples[samples.length - 1];
    this.robotRoot.position.set(finalPoint.x, 0, finalPoint.z);
    const robot = this.staticObjects.get('robot-01');
    if (robot) {
      robot.position = vectorToObject(this.robotRoot.position);
    }
    this.robotUpper.position.y = 0;
  }

  private async rotateRobotTo(targetYaw: number): Promise<void> {
    const start = this.robotRoot.rotation.y;
    const delta = shortestAngle(targetYaw - start);
    const duration = THREE.MathUtils.clamp(320 + Math.abs(delta) * 260, 320, 760);
    await this.tween(duration, (progress) => {
      this.robotRoot.rotation.y = start + delta * easeInOut(progress);
      this.headMount.rotation.y = Math.sin(progress * Math.PI) * 0.045;
    });
    this.headMount.rotation.y = 0;
  }

  private async animateArmTrajectory(
    trajectory: ArmJointTarget[],
    onStatus: (message: string) => void,
    onAfterStage?: (target: ArmJointTarget) => Promise<void> | void
  ): Promise<void> {
    for (const target of trajectory) {
      if (target.stage.includes('scan')) {
        onStatus('机器人对准目标并确认识别结果。');
      } else if (target.stage.includes('approach')) {
        onStatus('机械臂沿平滑轨迹前伸并贴近目标。');
      } else if (target.stage.includes('grasp')) {
        onStatus(target.stage.startsWith('place') ? '机械臂保持姿态并准备松开夹爪。' : '机械臂闭合夹爪并执行真实抓取。');
      } else if (target.stage.includes('lift')) {
        onStatus('机械臂抬升目标并离开支撑面。');
      } else if (target.stage.includes('retreat')) {
        onStatus('机械臂保持水平前伸姿态并回收到安全位置。');
      }
      const start = this.captureArmPose();
      const duration = target.stage.includes('scan') ? 440 : target.stage.includes('approach') ? 620 : target.stage.includes('grasp') ? 280 : target.stage.includes('retreat') ? 420 : 540;
      await this.tween(duration, (progress) => {
        const eased = smootherstep(progress);
        this.setArmPose({
          stage: target.stage,
          baseYaw: THREE.MathUtils.lerp(start.baseYaw, target.baseYaw, eased),
          shoulder: THREE.MathUtils.lerp(start.shoulder, target.shoulder, eased),
          elbow: THREE.MathUtils.lerp(start.elbow, target.elbow, eased),
          wrist: THREE.MathUtils.lerp(start.wrist, target.wrist, eased),
          gripper: THREE.MathUtils.lerp(start.gripper, target.gripper, eased)
        });
        this.robotUpper.rotation.z = Math.sin(eased * Math.PI) * (target.stage.includes('approach') ? 0.035 : 0.02);
        this.robotUpper.position.y = Math.sin(eased * Math.PI) * (target.stage.includes('lift') ? 0.03 : 0.015);
        this.headMount.rotation.y = Math.sin(eased * Math.PI) * 0.05;
        this.headMount.rotation.x = -Math.sin(eased * Math.PI) * 0.03;
      });
      this.robotUpper.rotation.z = 0;
      this.robotUpper.position.y = 0;
      this.headMount.rotation.y = 0;
      this.headMount.rotation.x = 0;
      if (onAfterStage) {
        await onAfterStage(target);
      }
      await this.pause(target.stage.includes('grasp') ? 150 : 80);
    }
  }

  private async returnArmHome(): Promise<void> {
    const start = this.captureArmPose();
    const home = { stage: 'return_home', baseYaw: this.robotRoot.rotation.y, shoulder: -0.32, elbow: 1.05, wrist: -0.73, gripper: 0.05 };
    await this.tween(520, (progress) => {
      this.setArmPose({
        stage: home.stage,
        baseYaw: THREE.MathUtils.lerp(start.baseYaw, home.baseYaw, progress),
        shoulder: THREE.MathUtils.lerp(start.shoulder, home.shoulder, progress),
        elbow: THREE.MathUtils.lerp(start.elbow, home.elbow, progress),
        wrist: THREE.MathUtils.lerp(start.wrist, home.wrist, progress),
        gripper: THREE.MathUtils.lerp(start.gripper, home.gripper, progress)
      });
    });
  }

  private captureArmPose(): ArmJointTarget {
    return {
      stage: 'snapshot',
      baseYaw: this.robotRoot.rotation.y,
      shoulder: this.shoulderPivot.rotation.z,
      elbow: this.elbowPivot.rotation.z,
      wrist: this.wristPivot.rotation.z,
      gripper: currentGripperValue(this.leftFinger.position.x, this.rightFinger.position.x)
    };
  }

  private setArmPose(target: ArmJointTarget): void {
    this.robotRoot.rotation.y = target.baseYaw;
    const stage = target.stage;
    const chestLean = stage.includes('approach') || stage.includes('grasp') || stage.includes('release')
      ? 0.08
      : stage.includes('lift')
        ? 0.04
        : 0.015;

    this.robotUpper.rotation.x = -chestLean;
    this.shoulderPivot.position.copy(ARM_SHOULDER_OFFSET);
    this.elbowPivot.position.set(0, -ARM_UPPER_LENGTH, 0);
    this.wristPivot.position.set(0, -ARM_FOREARM_LENGTH, 0);
    this.gripperMount.position.set(0, -0.12, 0);

    this.shoulderPivot.rotation.set(0, ARM_PLANE_YAW, target.shoulder);
    this.elbowPivot.rotation.set(0, 0, target.elbow);
    this.wristPivot.rotation.set(0, 0, target.wrist);

    const open = THREE.MathUtils.clamp(target.gripper, 0, 0.05);
    this.leftFinger.position.x = -0.03 - open * 1.2;
    this.rightFinger.position.x = 0.03 + open * 1.2;
  }

  private getShoulderWorldPosition(baseYaw = this.robotRoot.rotation.y): THREE.Vector3 {
    const rotated = ARM_SHOULDER_OFFSET.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), baseYaw);
    return new THREE.Vector3(
      this.robotRoot.position.x + rotated.x,
      this.robotRoot.position.y + this.robotUpper.position.y + rotated.y,
      this.robotRoot.position.z + rotated.z
    );
  }

  private solveArmPoseForWorldTarget(
    worldTarget: THREE.Vector3,
    options: { stage: string; baseYaw?: number; gripper?: number; wristBias?: number; toolLength?: number }
  ): ArmJointTarget {
    const baseYaw = options.baseYaw ?? Math.atan2(worldTarget.x - this.robotRoot.position.x, worldTarget.z - this.robotRoot.position.z);
    const shoulderWorld = this.getShoulderWorldPosition(baseYaw);
    const dx = worldTarget.x - shoulderWorld.x;
    const dz = worldTarget.z - shoulderWorld.z;
    const horizontal = Math.hypot(dx, dz);
    const vertical = worldTarget.y - shoulderWorld.y;
    const toolLength = options.toolLength ?? ARM_TOOL_LENGTH;
    const wristX = Math.max(0.06, horizontal - toolLength);
    const wristY = vertical;
    const maxReach = ARM_UPPER_LENGTH + ARM_FOREARM_LENGTH - 0.04;
    const minReach = Math.abs(ARM_UPPER_LENGTH - ARM_FOREARM_LENGTH) + 0.02;
    const rawReach = Math.hypot(wristX, wristY);
    const reach = THREE.MathUtils.clamp(rawReach, minReach, maxReach);
    const reachScale = rawReach > 1e-5 ? reach / rawReach : 1;
    const targetX = wristX * reachScale;
    const targetY = wristY * reachScale;
    const elbow = Math.acos(
      THREE.MathUtils.clamp(
        (targetX * targetX + targetY * targetY - ARM_UPPER_LENGTH * ARM_UPPER_LENGTH - ARM_FOREARM_LENGTH * ARM_FOREARM_LENGTH)
          / (2 * ARM_UPPER_LENGTH * ARM_FOREARM_LENGTH),
        -1,
        1
      )
    );
    const theta1 = Math.atan2(targetY, targetX) - Math.atan2(ARM_FOREARM_LENGTH * Math.sin(elbow), ARM_UPPER_LENGTH + ARM_FOREARM_LENGTH * Math.cos(elbow));
    const shoulder = THREE.MathUtils.clamp(theta1 + Math.PI / 2, -1.25, 1.45);
    const wrist = THREE.MathUtils.clamp((options.wristBias ?? -0.06) - (shoulder + elbow) * 0.92, -1.8, 0.8);
    return {
      stage: options.stage,
      baseYaw,
      shoulder,
      elbow: THREE.MathUtils.clamp(elbow, 0.08, 2.45),
      wrist,
      gripper: options.gripper ?? currentGripperValue(this.leftFinger.position.x, this.rightFinger.position.x)
    };
  }

  private async moveArmToWorldTarget(
    worldTarget: THREE.Vector3,
    options: { stage: string; durationMs: number; baseYaw?: number; gripper?: number; wristBias?: number; toolLength?: number }
  ): Promise<void> {
    const startGrip = currentGripperValue(this.leftFinger.position.x, this.rightFinger.position.x);
    const startWorld = this.gripperMount.getWorldPosition(new THREE.Vector3());
    const startYaw = this.robotRoot.rotation.y;
    const targetYaw = options.baseYaw ?? Math.atan2(worldTarget.x - this.robotRoot.position.x, worldTarget.z - this.robotRoot.position.z);
    await this.tween(options.durationMs, (progress) => {
      const waypoint = startWorld.clone().lerp(worldTarget, progress);
      const yaw = startYaw + shortestAngle(targetYaw - startYaw) * progress;
      const grip = THREE.MathUtils.lerp(startGrip, options.gripper ?? startGrip, progress);
      const pose = this.solveArmPoseForWorldTarget(waypoint, {
        stage: options.stage,
        baseYaw: yaw,
        gripper: grip,
        wristBias: options.wristBias,
        toolLength: options.toolLength
      });
      this.setArmPose(pose);
    });
  }

  private async animateGripperTo(targetGrip: number, durationMs: number, stage: string): Promise<void> {
    const start = this.captureArmPose();
    await this.tween(durationMs, (progress) => {
      this.setArmPose({
        stage,
        baseYaw: start.baseYaw,
        shoulder: start.shoulder,
        elbow: start.elbow,
        wrist: start.wrist,
        gripper: THREE.MathUtils.lerp(start.gripper, targetGrip, progress)
      });
    });
  }

  private tween(durationMs: number, update: (progress: number) => void): Promise<void> {
    return new Promise((resolve) => {
      const start = performance.now();
      const step = (now: number) => {
        const progress = Math.min((now - start) / durationMs, 1);
        update(easeInOut(progress));
        if (progress < 1) {
          requestAnimationFrame(step);
        } else {
          resolve();
        }
      };
      requestAnimationFrame(step);
    });
  }

  private pause(durationMs: number): Promise<void> {
    return new Promise((resolve) => {
      window.setTimeout(resolve, durationMs);
    });
  }

  private isVisiblePoint(point: THREE.Vector3, frustum: THREE.Frustum, maxDistance: number): boolean {
    if (this.eyeCamera.getWorldPosition(new THREE.Vector3()).distanceTo(point) > maxDistance) {
      return false;
    }
    return frustum.containsPoint(point);
  }

  private isVisibleVolume(center: THREE.Vector3, radius: number, frustum: THREE.Frustum, maxDistance: number): boolean {
    const eyePosition = this.eyeCamera.getWorldPosition(new THREE.Vector3());
    if (eyePosition.distanceTo(center) > maxDistance) {
      return false;
    }
    if (frustum.intersectsSphere(new THREE.Sphere(center.clone(), radius))) {
      return true;
    }
    const offsets = [
      new THREE.Vector3(radius, 0, 0),
      new THREE.Vector3(-radius, 0, 0),
      new THREE.Vector3(0, 0, radius),
      new THREE.Vector3(0, 0, -radius),
      new THREE.Vector3(0, radius * 0.5, 0),
      new THREE.Vector3(0, -radius * 0.5, 0)
    ];
    return offsets.some((offset) => frustum.containsPoint(center.clone().add(offset)));
  }

  private addVisionMarker(sourceId: string, color: number, kind: VisionMarker['kind']): void {
    const markerGroup = new THREE.Group();
    const height = kind === 'container' ? 0.82 : kind === 'support' ? 0.66 : 0.48;
    const ringRadius = kind === 'selected' ? 0.22 : kind === 'support' ? 0.34 : 0.15;
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, height, 12), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.32 }));
    pole.position.y = height / 2;
    markerGroup.add(pole);
    const orb = new THREE.Mesh(new THREE.SphereGeometry(kind === 'selected' ? 0.09 : 0.06, 18, 18), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.86 }));
    orb.position.y = height + 0.04;
    markerGroup.add(orb);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(ringRadius, 0.02, 10, 32), new THREE.MeshStandardMaterial({ color, emissive: color, emissiveIntensity: 0.55 }));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.06;
    markerGroup.add(ring);
    this.scene.add(markerGroup);
    this.visionMarkers.set(sourceId, { group: markerGroup, sourceId, seed: Math.random() * Math.PI * 2, kind });
  }

  private createFocusLine(): void {
    if (this.focusLine) {
      this.scene.remove(this.focusLine);
      this.focusLine.geometry.dispose();
      (this.focusLine.material as THREE.Material).dispose();
    }
    this.focusLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), new THREE.Vector3()]), new THREE.LineDashedMaterial({ color: 0x38bdf8, dashSize: 0.14, gapSize: 0.08 }));
    this.scene.add(this.focusLine);
  }

  private resolveSourcePosition(sourceId: string): THREE.Vector3 | null {
    const item = this.items.get(sourceId);
    if (item) {
      return item.mesh.getWorldPosition(this.tempWorldPosition.clone());
    }
    const support = this.supports.get(sourceId);
    if (support) {
      return new THREE.Vector3(support.data.position.x, support.data.position.y, support.data.position.z);
    }
    const sceneObject = this.staticObjects.get(sourceId);
    return sceneObject ? new THREE.Vector3(sceneObject.position.x, sceneObject.position.y, sceneObject.position.z) : null;
  }

  private updateFloatingItems(now: number): void {
    for (const entry of this.items.values()) {
      if (entry.data.id === this.carriedItemId || entry.mesh.parent !== this.scene || entry.restingSupportId?.startsWith('box-')) {
        continue;
      }
      entry.mesh.position.y = entry.homePosition.y + Math.sin(now * 0.0014 + entry.hoverSeed) * 0.012;
      entry.mesh.rotation.y += 0.003;
    }
  }

  private updateVisionPreview(now: number): void {
    this.updateFloatingItems(now);
    for (const marker of this.visionMarkers.values()) {
      const sourcePosition = this.resolveSourcePosition(marker.sourceId);
      if (!sourcePosition) {
        continue;
      }
      marker.group.position.copy(sourcePosition);
      marker.group.position.y += marker.kind === 'container' ? 0.28 : marker.kind === 'support' ? 0.12 : 0.08;
      const pulse = 0.94 + Math.sin(now * 0.004 + marker.seed) * 0.08;
      marker.group.scale.setScalar(marker.kind === 'selected' ? pulse * 1.08 : pulse);
      marker.group.rotation.y += marker.kind === 'selected' ? 0.015 : 0.006;
    }
    if (!this.focusLine || !this.focusTargetId) {
      return;
    }
    const target = this.resolveSourcePosition(this.focusTargetId);
    if (!target) {
      return;
    }
    this.headMount.getWorldPosition(this.tempHeadPosition);
    this.tempHeadPosition.y += 0.02;
    target.y += this.focusTargetId.startsWith('box-') ? 0.7 : this.focusTargetId.startsWith('table-') ? 0.28 : 0.18;
    this.focusLine.geometry.dispose();
    this.focusLine.geometry = new THREE.BufferGeometry().setFromPoints([this.tempHeadPosition.clone(), target.clone()]);
    this.focusLine.computeLineDistances();
  }

  private drawPath(path: PathNode[], color: number): void {
    this.clearPath();
    if (path.length < 2) {
      return;
    }
    const curve = new THREE.CatmullRomCurve3(path.map((node) => new THREE.Vector3(node.x, 0.06, node.z)), false, 'catmullrom', 0.18);
    this.pathLine = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(Math.max(24, path.length * 10))), new THREE.LineBasicMaterial({ color }));
    this.scene.add(this.pathLine);
  }

  private clearPath(): void {
    if (!this.pathLine) {
      return;
    }
    this.scene.remove(this.pathLine);
    this.pathLine.geometry.dispose();
    (this.pathLine.material as THREE.Material).dispose();
    this.pathLine = undefined;
  }


  private renderLoop = (): void => {
    this.animationFrame = requestAnimationFrame(this.renderLoop);
    const now = performance.now();
    this.controls.update();
    this.updateVisionPreview(now);
    this.eyeCamera.lookAt(this.eyeLookTarget.getWorldPosition(this.tempLookTarget));
    this.renderer.render(this.scene, this.camera);
    this.eyeRenderer.render(this.scene, this.eyeCamera);
  };

  private handleResize = (): void => {
    const mainWidth = this.mainContainer.clientWidth;
    const mainHeight = this.mainContainer.clientHeight;
    this.camera.aspect = mainWidth / mainHeight;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(mainWidth, mainHeight);
    const eyeWidth = this.eyeContainer.clientWidth;
    const eyeHeight = this.eyeContainer.clientHeight;
    this.eyeCamera.aspect = eyeWidth / eyeHeight;
    this.eyeCamera.updateProjectionMatrix();
    this.eyeRenderer.setSize(eyeWidth, eyeHeight);
  };
}

function supportSearchRadius(item: SceneObject): number {
  return item.radius ?? Math.max(item.width ?? 1.2, item.depth ?? 1.2) * 0.55;
}

function horizontalDistance2D(ax: number, az: number, bx: number, bz: number): number {
  return Math.hypot(ax - bx, az - bz);
}

function roundSearchCoord(value: number): number {
  return Math.round(value * 10) / 10;
}

function supportHeight(config: Record<string, unknown>): number {
  if (typeof config.radius === 'number') return config.radius;
  if (typeof config.height === 'number') return config.height / 2;
  if (typeof config.width === 'number') return config.width / 2;
  return 0.2;
}

function vectorToObject(vector: THREE.Vector3): Vec3 {
  return { x: Number(vector.x.toFixed(3)), y: Number(vector.y.toFixed(3)), z: Number(vector.z.toFixed(3)) };
}

function currentGripperValue(leftX: number, rightX: number): number {
  return Math.max(0, ((rightX - leftX) - 0.06) / 2.4);
}

function disposeObject3D(object: THREE.Object3D): void {
  object.traverse((node) => {
    const mesh = node as THREE.Mesh;
    if (mesh.geometry) {
      mesh.geometry.dispose();
    }
    const material = mesh.material;
    if (Array.isArray(material)) {
      material.forEach((entry) => entry.dispose());
    } else if (material) {
      material.dispose();
    }
  });
}

function smootherstep(value: number): number {
  const t = THREE.MathUtils.clamp(value, 0, 1);
  return t * t * t * (t * (t * 6 - 15) + 10);
}

function shortestAngle(angle: number): number {
  let current = angle;
  while (current > Math.PI) current -= Math.PI * 2;
  while (current < -Math.PI) current += Math.PI * 2;
  return current;
}

function dampAngle(current: number, target: number, factor: number): number {
  return current + shortestAngle(target - current) * factor;
}

function easeInOut(value: number): number {
  const t = THREE.MathUtils.clamp(value, 0, 1);
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}















