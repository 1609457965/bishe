import './style.css';
import { requestPerception, requestPlan } from './api';
import { buildFallbackPlan, parseInstruction } from './planner';
import { RobotWorld } from './scene/RobotWorld';
import type { EyeDetectionOverlay, PerceptionSummary, PlanResponse, SceneObject, TaskIntent } from './types';

interface MatchEntry {
  item: SceneObject;
  matched: boolean;
  reasons: string[];
  score: number;
  hitCount: number;
  missCount: number;
}

interface DashboardStat {
  label: string;
  value: string;
  hint?: string;
  tone?: ToneName;
}

type ToneName = 'blue' | 'green' | 'amber' | 'red' | 'slate';
type LayoutMode = 'demo' | 'debug';

const COLOR_TEXT: Record<string, string> = {
  amber: '琥珀色',
  beige: '米色',
  blue: '蓝色',
  green: '绿色',
  ivory: '米色',
  mint: '薄荷绿',
  navy: '深蓝色',
  orange: '橙色',
  purple: '紫色',
  red: '红色',
  rose: '玫瑰红',
  teal: '青绿色',
  yellow: '黄色'
};

const KIND_TEXT: Record<string, string> = {
  apple: '苹果',
  box: '箱子',
  cube: '正方体',
  cylinder: '圆柱体',
  object: '物体',
  pyramid: '三角锥',
  robot: '机器人',
  sphere: '球体',
  table: '桌子'
};

const TABLE_TEXT: Record<string, string> = {
  round: '圆桌',
  square: '方桌'
};

const BACKEND_TEXT: Record<string, string> = {
  backend: '后端服务',
  deepseek: 'DeepSeek',
  'deepseek-chat': 'DeepSeek',
  fallback: '本地回退',
  idle: '待机',
  live_view: '实时视野',
  perception_only: '仅视觉感知',
  scene_graph: '场景图感知',
  scene_graph_fallback: '场景图回退',
  yolo_hybrid: 'YOLO 混合感知'
};

const DIRECTION_TOKENS = new Set(['front', 'rear', 'left', 'right', 'far']);
const SIZE_TOKEN_TEXT: Record<string, string> = { large: '大', small: '小', largest: '最大', smallest: '最小' };

const app = document.querySelector<HTMLDivElement>('#app');

if (!app) {
  throw new Error('App root not found');
}

app.innerHTML = `
  <div class="layout">
    <section class="hero">
      <div class="hero-copy">
        <p class="eyebrow">Three.js + TypeScript + Python + YOLO</p>
        <h1>机器人自然语言抓取演示</h1>
        <p class="lede">
          页面提供全局视角和机器人眼睛视角。机器人会优先依据当前视野内看到的桌子、箱子和物体做识别；如果当前视野没有找到目标，就会沿周围区域搜索，并把搜索过程中见过的对象加入记忆后再决策。
        </p>
      </div>
      <div class="hero-actions">
        <div class="mode-switch" aria-label="页面模式切换">
          <button class="mode-toggle active" data-mode="demo">演示模式</button>
          <button class="mode-toggle" data-mode="debug">调试模式</button>
        </div>
        <label class="field">
          <span>自然语言指令</span>
          <textarea id="instruction">从琥珀色圆桌上取最大的红苹果，放进米色箱子里</textarea>
        </label>
        <div class="button-row">
          <button id="executeButton">执行任务</button>
          <button id="resetButton" class="ghost">重置场景</button>
        </div>
        <div class="chips">
          <button class="chip" data-prompt="从琥珀色圆桌上取最大的红苹果，放进米色箱子里">抓红苹果</button>
          <button class="chip" data-prompt="把蓝色方桌上的蓝色正方体放到绿色箱子里">抓蓝色方块</button>
          <button class="chip" data-prompt="拿绿色圆桌上的黄色三角锥，放进蓝色箱子旁边">抓三角锥</button>
          <button class="chip" data-prompt="取一个紫色球体放到绿色箱子里">抓球体</button>
        </div>
      </div>
    </section>

    <section class="workspace">
      <div class="viewport-panel">
        <div class="view-grid">
          <div class="view-card view-card-global">
            <div class="view-header">
              <h2>全局视角</h2>
              <p>观察机器人整体移动、绕障、搜索与抓取动作。</p>
            </div>
            <div id="viewport" class="viewport viewport-global"></div>
          </div>
          <div class="view-card view-card-secondary">
            <div class="view-header">
              <h2>机器人眼睛视角</h2>
              <p>观察当前视野、视觉识别、搜索过程与决策摘要。</p>
            </div>
            <div class="eye-stage">
              <div class="eye-frame">
                <div id="eyeViewport" class="viewport viewport-eye"></div>
                <div id="eyeOverlay" class="eye-overlay"></div>
              </div>
              <div id="eyeHud" class="vision-hud"></div>
            </div>
          </div>
        </div>
        <div class="summary-dock">
          <div class="summary-main">
            <div class="card-header">
              <h2>任务摘要</h2>
              <p>固定显示当前阶段、目标和最近关键事件</p>
            </div>
            <div id="statusText" class="status-view" data-state="idle">等待指令。</div>
          </div>
          <div id="summaryMetrics" class="summary-metrics"></div>
          <div id="summaryTimeline" class="summary-timeline"></div>
        </div>
      </div>

      <section class="detail-shell">
        <div class="detail-shell-head">
          <div class="card-header">
            <h2>任务详情</h2>
            <p>按页查看规划、感知与匹配信息，避免滚动干扰观察过程。</p>
          </div>
          <div class="detail-tabs">
            <button class="detail-tab active" data-tab="plan">任务规划</button>
            <button class="detail-tab" data-tab="perception">视觉感知</button>
            <button class="detail-tab" data-tab="match">匹配原因</button>
          </div>
        </div>
        <div class="detail-panels">
        <div class="card card-plan detail-panel active" data-panel="plan">
          <div class="card-header">
            <h2>规划仪表盘</h2>
            <p>目标、路径、动作和关键指标</p>
          </div>
          <div id="planText" class="detail-list"></div>
        </div>

        <div class="card card-vision detail-panel" data-panel="perception">
          <div class="card-header">
            <h2>感知总览</h2>
            <p>当前视野对象与搜索记忆</p>
          </div>
          <div id="detectionText" class="detail-list"></div>
        </div>

        <div class="card card-match detail-panel" data-panel="match">
          <div class="card-header">
            <h2>匹配图表</h2>
            <p>候选目标、支撑物约束与命中程度</p>
          </div>
          <div id="matchBoard" class="detail-list"></div>
        </div>
        </div>
      </section>
    </section>
  </div>
`;

const viewport = document.querySelector<HTMLDivElement>('#viewport');
const eyeViewport = document.querySelector<HTMLDivElement>('#eyeViewport');
const eyeOverlay = document.querySelector<HTMLDivElement>('#eyeOverlay');
const eyeHud = document.querySelector<HTMLDivElement>('#eyeHud');
const executeButton = document.querySelector<HTMLButtonElement>('#executeButton');
const resetButton = document.querySelector<HTMLButtonElement>('#resetButton');
const instructionInput = document.querySelector<HTMLTextAreaElement>('#instruction');
const statusText = document.querySelector<HTMLDivElement>('#statusText');
const planText = document.querySelector<HTMLDivElement>('#planText');
const detectionText = document.querySelector<HTMLDivElement>('#detectionText');
const matchBoard = document.querySelector<HTMLDivElement>('#matchBoard');
const summaryMetrics = document.querySelector<HTMLDivElement>('#summaryMetrics');
const summaryTimeline = document.querySelector<HTMLDivElement>('#summaryTimeline');
const detailTabs = [...document.querySelectorAll<HTMLButtonElement>('.detail-tab')];
const detailPanels = [...document.querySelectorAll<HTMLElement>('.detail-panel')];
const modeToggles = [...document.querySelectorAll<HTMLButtonElement>('.mode-toggle')];

if (!viewport || !eyeViewport || !eyeOverlay || !eyeHud || !executeButton || !resetButton || !instructionInput || !statusText || !planText || !detectionText || !matchBoard || !summaryMetrics || !summaryTimeline) {
  throw new Error('UI bootstrap failed');
}

const world = new RobotWorld(viewport, eyeViewport);
const executeButtonEl = executeButton;
const resetButtonEl = resetButton;
const instructionInputEl = instructionInput;
const statusTextEl = statusText;
const planTextEl = planText;
const detectionTextEl = detectionText;
const matchBoardEl = matchBoard;
const summaryMetricsEl = summaryMetrics;
const summaryTimelineEl = summaryTimeline;
const eyeViewportEl = eyeViewport;
const eyeOverlayEl = eyeOverlay;
const eyeHudEl = eyeHud;

let currentPlan: PlanResponse | null = null;
let currentPerception: PerceptionSummary | null = null;
let currentStatus = '等待指令。';
let currentTimeline: string[] = ['等待指令。'];
let rememberedObjects: SceneObject[] = [];
let activeDetailTab: 'plan' | 'perception' | 'match' = 'plan';
let currentLayoutMode: LayoutMode = 'demo';
const PERCEPTION_FRAME_WIDTH = 512;
const TASK_TIMEOUT_MS = 90000;
let currentExecutionToken: number | null = null;
let nextExecutionToken = 0;

planTextEl.innerHTML = renderEmptyStatePanel('等待任务', '执行任务后，这里会展示路径、动作和决策图表。');
renderDetections();
renderEyeOverlay();
renderVisionHud();
renderMatchBoard();
renderSummaryCard();
setLayoutMode(currentLayoutMode);

for (const tab of detailTabs) {
  tab.addEventListener('click', () => {
    const tabName = (tab.dataset.tab as 'plan' | 'perception' | 'match' | undefined) ?? 'plan';
    setActiveDetailTab(tabName);
  });
}

for (const chip of document.querySelectorAll<HTMLButtonElement>('.chip')) {
  chip.addEventListener('click', () => {
    instructionInputEl.value = chip.dataset.prompt ?? instructionInputEl.value;
    renderMatchBoard();
  });
}

for (const toggle of modeToggles) {
  toggle.addEventListener('click', () => {
    const mode = (toggle.dataset.mode as LayoutMode | undefined) ?? 'demo';
    setLayoutMode(mode);
  });
}

instructionInputEl.addEventListener('input', () => {
  renderMatchBoard();
});

executeButtonEl.addEventListener('click', async () => {
  const instruction = instructionInputEl.value.trim();
  if (!instruction) {
    setStatus('请输入自然语言指令。');
    return;
  }

  try {
    parseInstruction(instruction);
  } catch (error) {
    const message = error instanceof Error ? error.message : '指令解析失败';
    planTextEl.innerHTML = renderEmptyStatePanel('本次未生成有效规划', message);
    setStatus(`执行失败: ${message}`);
    renderDetections();
    renderEyeOverlay();
    renderVisionHud();
    renderMatchBoard();
    return;
  }

  const executionToken = ++nextExecutionToken;
  currentExecutionToken = executionToken;
  const isExecutionActive = (): boolean => currentExecutionToken === executionToken;
  const guardedStatus = (message: string): void => {
    if (!isExecutionActive()) {
      return;
    }
    setStatus(message);
  };

  setBusy(true);
  currentPlan = null;
  currentPerception = null;
  world.clearPlanPreview();
  planTextEl.innerHTML = renderEmptyStatePanel('正在生成规划', '系统正在分析当前视野并组织抓取路径。');
  renderEyeOverlay();
  renderVisionHud();
  guardedStatus('正在采集机器人当前视野并请求视觉与规划服务。');
  renderDetections();
  renderMatchBoard();

  try {
    const plan = await withTimeout(
      planWithSearch(instruction, guardedStatus, isExecutionActive),
      TASK_TIMEOUT_MS,
      '任务执行超时，已自动解除锁定。请重试或重置场景。'
    );
    if (!isExecutionActive()) {
      return;
    }
    currentPlan = plan;
    currentPerception = plan.perception;
    world.showPlanPreview(plan);
    renderPlan(plan);
    renderDetections();
    renderVisionHud();
    renderMatchBoard();
    guardedStatus(`规划完成，当前使用${plan.source === 'backend' ? 'Python 后端' : '前端本地回退'}。`);
    await world.executePlan(plan, guardedStatus);
    if (!isExecutionActive()) {
      return;
    }
    mergeIntoMemory(new Map(rememberedObjects.map((item) => [item.id, item])), world.getSceneObjects());
    renderDetections();
    renderEyeOverlay();
    renderVisionHud();
    renderMatchBoard();
  } catch (error) {
    if (!isExecutionActive()) {
      return;
    }
    const message = error instanceof Error ? error.message : '未知错误';
    currentPlan = null;
    world.clearPlanPreview();
    planTextEl.innerHTML = renderEmptyStatePanel('本次未生成有效规划', message);
    renderDetections();
    renderEyeOverlay();
    renderVisionHud();
    renderMatchBoard();
    guardedStatus(`执行失败: ${message}`);
  } finally {
    if (currentExecutionToken === executionToken) {
      currentExecutionToken = null;
    }
    setBusy(false);
  }
});

resetButtonEl.addEventListener('click', () => {
  currentExecutionToken = null;
  currentPlan = null;
  currentPerception = null;
  rememberedObjects = [];
  world.reset();
  world.clearPlanPreview();
  planTextEl.innerHTML = renderEmptyStatePanel('场景已重置', '重新输入指令后即可再次执行。');
  renderDetections();
  renderEyeOverlay();
  renderVisionHud();
  renderMatchBoard();
  setStatus('等待指令。');
});

window.addEventListener('resize', () => {
  renderEyeOverlay();
});

window.addEventListener('beforeunload', () => {
  world.dispose();
});

function renderDetections(): void {
  const objects = world.getVisibleSceneObjects().filter((item) => item.kind !== 'robot');
  const memoryOnly = rememberedObjects.filter((item) => item.kind !== 'robot' && !objects.some((visible) => visible.id === item.id));
  const tables = objects.filter((item) => item.kind === 'table');
  const boxes = objects.filter((item) => item.kind === 'box');
  const items = objects.filter((item) => item.kind !== 'table' && item.kind !== 'box');

  detectionTextEl.innerHTML = `
    ${renderStatGrid([
      { label: '视野桌面', value: `${tables.length}`, hint: '当前可见', tone: 'blue' },
      { label: '视野箱体', value: `${boxes.length}`, hint: '当前可见', tone: 'green' },
      { label: '视野物体', value: `${items.length}`, hint: '可抓取对象', tone: 'amber' },
      { label: '记忆对象', value: `${memoryOnly.length}`, hint: '搜索已记录', tone: 'slate' }
    ], 4)}
    <div class="panel-grid panel-grid-2">
      ${renderObjectGroup('视野桌面', tables, '当前还没有看到桌面。', 'blue')}
      ${renderObjectGroup('视野箱体', boxes, '当前还没有看到箱子。', 'green')}
      ${renderObjectGroup('视野物体', items, '当前还没有看到可抓取物体。', 'amber')}
      ${renderObjectGroup('搜索记忆', memoryOnly, '暂时没有记忆对象。', 'slate')}
    </div>
  `;
  renderSummaryCard();
}

function renderPlan(plan: PlanResponse): void {
  const selected = lookupObject(plan.motionPlan.selectedObjectId, plan.perception.detectedObjects);
  const sourceTable = lookupObject(plan.motionPlan.sourceTableId, plan.perception.detectedObjects);
  const targetBox = lookupObject(plan.motionPlan.targetBoxId, plan.perception.detectedObjects);
  const pathMax = Math.max(plan.motionPlan.pathToPick.length, plan.motionPlan.pathToPlace.length, 1);
  const armMax = Math.max(plan.motionPlan.armPickTrajectory.length, plan.motionPlan.armPlaceTrajectory.length, 1);
  const allObjects = plan.perception.detectedObjects;

  planTextEl.innerHTML = `
    ${renderStatGrid([
      {
        label: '规划来源',
        value: localizeBackendLabel(plan.source),
        hint: plan.backends ? localizeBackendLabel(plan.backends.languageModel) : '本地生成',
        tone: 'blue'
      },
      {
        label: '目标物体',
        value: selected ? readableObjectName(selected) : localizeIntentObject(plan.intent),
        hint: localizeIntentObject(plan.intent),
        tone: 'amber'
      },
      {
        label: '源支撑物',
        value: sourceTable ? readableObjectName(sourceTable) : localizeAnchor(plan.intent.sourceAnchor),
        hint: '抓取位置',
        tone: 'slate'
      },
      {
        label: '目标支撑物',
        value: targetBox ? readableObjectName(targetBox) : localizeAnchor(plan.intent.targetContainer),
        hint: plan.intent.placementRelation === 'near' ? '放置到旁边' : '放置到内部',
        tone: 'green'
      }
    ], 4)}

    <div class="panel-grid panel-grid-2">
      <section class="viz-section">
        <div class="section-head">
          <h3>路径与动作负载</h3>
          <span class="soft-pill tone-blue">抓取 ${plan.motionPlan.pathToPick.length} / 放置 ${plan.motionPlan.pathToPlace.length}</span>
        </div>
        <div class="chart-block">
          <h4>底盘路径</h4>
          <div class="chart-stack">
            ${renderBarRows([
              { label: '前往抓取位', value: plan.motionPlan.pathToPick.length, max: pathMax, suffix: '点', tone: 'blue' },
              { label: '前往放置位', value: plan.motionPlan.pathToPlace.length, max: pathMax, suffix: '点', tone: 'green' }
            ])}
          </div>
        </div>
        <div class="chart-block">
          <h4>机械臂轨迹</h4>
          <div class="chart-stack">
            ${renderBarRows([
              { label: '抓取动作', value: plan.motionPlan.armPickTrajectory.length, max: armMax, suffix: '段', tone: 'amber' },
              { label: '放置动作', value: plan.motionPlan.armPlaceTrajectory.length, max: armMax, suffix: '段', tone: 'red' }
            ])}
          </div>
        </div>
      </section>

      <section class="viz-section">
        <div class="section-head">
          <h3>执行指标</h3>
          <span class="soft-pill tone-slate">${plan.motionPlan.collisionCheck.collisionFree ? '碰撞检测通过' : '存在碰撞风险'}</span>
        </div>
        ${renderInfoGrid([
          { label: '抓取坐标', value: formatPose(plan.motionPlan.pickPose.x, plan.motionPlan.pickPose.z) },
          { label: '放置坐标', value: formatPose(plan.motionPlan.placePose.x, plan.motionPlan.placePose.z) },
          { label: '最小净空', value: formatMetric(plan.motionPlan.collisionCheck.minClearance, 3, 'm') },
          { label: '总耗时', value: plan.metrics ? formatMetric(plan.metrics.totalLatencyMs, 1, 'ms') : '未返回' },
          { label: '路径长度', value: plan.metrics ? formatMetric(plan.metrics.pathLength, 2) : '未返回' },
          { label: '操控后端', value: plan.backends ? localizeBackendLabel(plan.backends.manipulator) : '本地规划' }
        ], 2)}
      </section>
    </div>

    <section class="viz-section">
      <div class="section-head">
        <h3>决策结论</h3>
        <span class="soft-pill tone-amber">${plan.reasoning.length} 条判断</span>
      </div>
      <div class="timeline-list">
        ${plan.reasoning.map((line) => renderTimelineItem(translateMixedText(line, allObjects))).join('')}
      </div>
    </section>
  `;
  renderSummaryCard();
}

function renderVisionHud(): void {
  const liveVisible = world.getVisibleSceneObjects().filter((item) => item.kind !== 'robot');
  const perception = currentPlan?.perception ?? currentPerception;
  const detected = perception?.detectedObjects.filter((item) => item.kind !== 'robot') ?? liveVisible;
  const movable = detected.filter((item) => !['table', 'box'].includes(item.kind));
  const tables = detected.filter((item) => item.kind === 'table');
  const boxes = detected.filter((item) => item.kind === 'box');
  const candidates = currentPlan?.perception.matchedCandidates ?? currentPerception?.matchedCandidates ?? [];
  const selected = currentPlan ? lookupObject(currentPlan.motionPlan.selectedObjectId, detected) : null;
  const sourceTable = currentPlan ? lookupObject(currentPlan.motionPlan.sourceTableId, detected) : null;
  const targetBox = currentPlan ? lookupObject(currentPlan.motionPlan.targetBoxId, detected) : null;
  const reasoning = currentPlan?.reasoning
    ?? (currentPerception ? ['已获得当前视野的视觉结果，正在判断是否满足执行条件。'] : ['等待任务下发。']);
  const detectorDebug = perception?.detectorDebug ?? [
    liveVisible.length > 0 ? '当前显示的是机器人实时视野中的对象。' : '机器人当前视野里没有看到可识别对象。'
  ];
  const rememberedCount = rememberedObjects.filter((item) => item.kind !== 'robot').length;
  const overlayCount = buildEyeOverlayEntries().length;
  const languageBadge = localizeBackendLabel(currentPlan?.backends?.languageModel ?? (currentPerception ? 'perception_only' : 'idle'));
  const perceptionBadge = localizeBackendLabel(perception?.source ?? 'live_view');
  const compactHud = currentLayoutMode === 'demo';

  eyeHudEl.innerHTML = `
    <div class="hud-chip-row">
      <span class="hud-chip">${escapeHtml(languageBadge)}</span>
      <span class="hud-chip">${escapeHtml(perceptionBadge)}</span>
      <span class="hud-chip">叠加框 ${overlayCount}</span>
    </div>
    <div class="hud-kpi-grid">
      <div class="hud-kpi"><span>桌面</span><strong>${tables.length}</strong></div>
      <div class="hud-kpi"><span>箱体</span><strong>${boxes.length}</strong></div>
      <div class="hud-kpi"><span>物体</span><strong>${movable.length}</strong></div>
      <div class="hud-kpi"><span>记忆</span><strong>${rememberedCount}</strong></div>
    </div>
    <div class="hud-section">
      <h3>当前阶段</h3>
      <p>${escapeHtml(currentStatus)}</p>
    </div>
    <div class="hud-section">
      <h3>识别摘要</h3>
      <p>候选目标 ${candidates.length} 个，当前目标 ${selected ? readableObjectName(selected) : '未确定'}。</p>
      <p>源支撑物 ${sourceTable ? readableObjectName(sourceTable) : '待定'}，目标支撑物 ${targetBox ? readableObjectName(targetBox) : '待定'}。</p>
    </div>
    ${compactHud ? '' : `
    <div class="hud-section">
      <h3>视觉调试</h3>
      ${detectorDebug.slice(0, 3).map((line) => `<p>${escapeHtml(translateMixedText(line, detected))}</p>`).join('')}
    </div>
    <div class="hud-section">
      <h3>决策摘要</h3>
      ${reasoning.slice(0, 4).map((line) => `<p>${escapeHtml(translateMixedText(line, detected))}</p>`).join('')}
    </div>
    <div class="hud-section">
      <h3>过程时间线</h3>
      ${currentTimeline.slice(0, 6).map((line) => `<p>${escapeHtml(line)}</p>`).join('')}
    </div>`}
  `;
  eyeHudEl.dataset.mode = currentLayoutMode;
  renderSummaryCard();
}

function renderEyeOverlay(): void {
  const canvas = eyeViewportEl.querySelector<HTMLCanvasElement>('canvas');
  const entries = buildEyeOverlayEntries();
  if (!canvas || entries.length === 0) {
    eyeOverlayEl.innerHTML = '<div class="overlay-empty">等待视觉检测结果</div>';
    return;
  }

  const sourceAspect = Math.max(canvas.width, 1) / Math.max(canvas.height, 1);
  const perceptionHeight = Math.max(288, Math.round(PERCEPTION_FRAME_WIDTH / sourceAspect));
  const scaleX = canvas.clientWidth / PERCEPTION_FRAME_WIDTH;
  const scaleY = canvas.clientHeight / perceptionHeight;

  eyeOverlayEl.innerHTML = entries.map((entry) => {
    const left = entry.bbox2d.x * scaleX;
    const top = entry.bbox2d.y * scaleY;
    const width = entry.bbox2d.width * scaleX;
    const height = entry.bbox2d.height * scaleY;
    const classes = [
      'overlay-box',
      entry.isSelected ? 'selected' : '',
      entry.isCandidate ? 'candidate' : '',
      entry.isTargetBox ? 'target-box' : '',
      entry.isSourceTable ? 'source-table' : ''
    ].filter(Boolean).join(' ');
    const badge = entry.isSelected
      ? '目标'
      : entry.isTargetBox
        ? '箱体'
        : entry.isSourceTable
          ? '桌面'
          : entry.isCandidate
            ? '候选'
            : localizeKind(entry.kind);
    const confidence = isFiniteNumber(entry.confidence) ? ` ${(entry.confidence * 100).toFixed(0)}%` : '';
    return `
      <div class="${classes}" style="left:${left.toFixed(1)}px;top:${top.toFixed(1)}px;width:${width.toFixed(1)}px;height:${height.toFixed(1)}px;">
        <div class="overlay-label">
          <span class="overlay-badge">${escapeHtml(badge)}</span>
          <span>${escapeHtml(readableNameFromParts(entry.label, entry.kind, entry.color))}${confidence}</span>
        </div>
      </div>
    `;
  }).join('');
}

function renderMatchBoard(): void {
  const instruction = instructionInputEl.value.trim();
  if (!instruction) {
    matchBoardEl.innerHTML = renderEmptyStatePanel('等待指令', '输入自然语言指令后，将显示目标匹配图表。');
    return;
  }

  let intent: TaskIntent;
  try {
    intent = currentPlan?.intent ?? parseInstruction(instruction);
  } catch (error) {
    const message = error instanceof Error ? error.message : '指令解析失败';
    matchBoardEl.innerHTML = renderEmptyStatePanel('匹配图表暂不可用', message);
    return;
  }
  const pool = getMatchingPool();
  const movables = pool.filter((item) => !['table', 'box'].includes(item.kind));
  const tables = pool.filter((item) => item.kind === 'table');
  const boxes = pool.filter((item) => item.kind === 'box');
  const movableEntries = rankEntries(movables.map((item) => evaluateMovableMatch(item, intent)));
  const tableEntries = rankEntries(tables.map((item) => evaluateSupportMatch(item, intent.sourceAnchor, 'table')));
  const boxEntries = rankEntries(boxes.map((item) => evaluateSupportMatch(item, intent.targetContainer, 'box')));

  matchBoardEl.innerHTML = `
    ${renderStatGrid([
      { label: '解析目标', value: localizeIntentObject(intent), hint: '目标筛选条件', tone: 'amber' },
      { label: '源支撑物', value: localizeAnchor(intent.sourceAnchor), hint: '抓取位置约束', tone: 'blue' },
      { label: '目标支撑物', value: localizeAnchor(intent.targetContainer), hint: '放置位置约束', tone: 'green' },
      { label: '对象池', value: `${pool.length}`, hint: '参与匹配对象数', tone: 'slate' }
    ], 4)}

    <div class="panel-grid panel-grid-3">
      ${renderMatchSection('目标物体候选', movableEntries, '当前没有可匹配物体。', 'amber')}
      ${renderMatchSection('源支撑物候选', tableEntries, '当前没有可匹配桌面。', 'blue')}
      ${renderMatchSection('目标支撑物候选', boxEntries, '当前没有可匹配箱体。', 'green')}
    </div>
  `;
  renderSummaryCard();
}

function renderSummaryCard(): void {
  const perception = currentPlan?.perception ?? currentPerception;
  const detected = perception?.detectedObjects.filter((item) => item.kind !== 'robot') ?? [];
  const selected = currentPlan ? lookupObject(currentPlan.motionPlan.selectedObjectId, detected) : null;
  const sourceSupport = currentPlan ? lookupObject(currentPlan.motionPlan.sourceTableId, detected) : null;
  const targetSupport = currentPlan ? lookupObject(currentPlan.motionPlan.targetBoxId, detected) : null;
  const candidateCount = currentPlan?.perception.matchedCandidates.length ?? currentPerception?.matchedCandidates.length ?? 0;
  const rememberedCount = rememberedObjects.filter((item) => item.kind !== 'robot').length;
  const visibleCount = world.getVisibleSceneObjects().filter((item) => item.kind !== 'robot').length;
  const timelineLimit = currentLayoutMode === 'demo' ? 2 : 3;

  summaryMetricsEl.innerHTML = `
    ${renderStatGrid([
      { label: '当前目标', value: selected ? readableObjectName(selected) : '待确定', hint: `${candidateCount} 个候选`, tone: 'amber' },
      { label: '抓取来源', value: sourceSupport ? readableObjectName(sourceSupport) : '待确定', hint: '源支撑物', tone: 'blue' },
      { label: '放置位置', value: targetSupport ? readableObjectName(targetSupport) : '待确定', hint: '目标支撑物', tone: 'green' },
      { label: '记忆/视野', value: `${rememberedCount} / ${visibleCount}`, hint: '对象数量', tone: 'slate' }
    ], 4)}
  `;
  summaryTimelineEl.innerHTML = `
    <section class="viz-section summary-log">
      <div class="section-head">
        <h3>最近事件</h3>
        <span class="soft-pill tone-slate">${currentTimeline.length} 条</span>
      </div>
      <div class="timeline-list compact">
        ${currentTimeline.slice(0, timelineLimit).map((line) => renderTimelineItem(line)).join('')}
      </div>
    </section>
  `;
}

function renderObjectGroup(title: string, items: SceneObject[], emptyText: string, tone: ToneName): string {
  return `
    <section class="viz-section">
      <div class="section-head">
        <h3>${escapeHtml(title)}</h3>
        <span class="soft-pill tone-${tone}">${items.length} 个</span>
      </div>
      ${items.length > 0
        ? `<div class="object-grid">${items.map((item) => renderObjectCard(item)).join('')}</div>`
        : `<div class="empty-block">${escapeHtml(emptyText)}</div>`}
    </section>
  `;
}

function renderObjectCard(item: SceneObject): string {
  const tone = toneForObject(item);
  const tags = [
    item.color ? localizeColor(item.color) : '',
    item.kind === 'table' && item.tableShape ? TABLE_TEXT[item.tableShape] : '',
    item.kind !== 'table' && item.kind !== 'box' ? localizeKind(item.kind) : '',
    isFiniteNumber(item.confidence) ? `置信度 ${(item.confidence * 100).toFixed(0)}%` : ''
  ].filter(Boolean);

  return `
    <article class="scene-card tone-${tone}">
      <div class="scene-card-head">
        <strong>${escapeHtml(readableObjectName(item))}</strong>
        <span class="kind-badge tone-${tone}">${escapeHtml(kindBadgeText(item))}</span>
      </div>
      <p class="scene-card-size">${escapeHtml(formatSizeText(item))}</p>
      <div class="tag-row">
        ${tags.map((tag) => `<span class="info-tag">${escapeHtml(tag)}</span>`).join('')}
      </div>
    </article>
  `;
}

function renderStatGrid(stats: DashboardStat[], columns: 2 | 3 | 4): string {
  return `
    <div class="stat-grid columns-${columns}">
      ${stats.map((stat) => `
        <article class="stat-card tone-${stat.tone ?? 'slate'}">
          <span class="stat-card-label">${escapeHtml(stat.label)}</span>
          <strong class="stat-card-value">${escapeHtml(stat.value)}</strong>
          <span class="stat-card-hint">${escapeHtml(stat.hint ?? '')}</span>
        </article>
      `).join('')}
    </div>
  `;
}

function renderInfoGrid(items: DashboardStat[], columns: 2 | 3 = 2): string {
  return `
    <div class="info-grid columns-${columns}">
      ${items.map((item) => `
        <article class="info-cell">
          <span class="info-cell-label">${escapeHtml(item.label)}</span>
          <strong class="info-cell-value">${escapeHtml(item.value)}</strong>
        </article>
      `).join('')}
    </div>
  `;
}

function renderBarRows(rows: Array<{ label: string; value: number; max: number; suffix: string; tone: ToneName }>): string {
  return rows.map((row) => {
    const width = row.max <= 0 ? 0 : Math.max((row.value / row.max) * 100, row.value > 0 ? 10 : 0);
    return `
      <div class="bar-row tone-${row.tone}">
        <div class="bar-row-head">
          <span>${escapeHtml(row.label)}</span>
          <strong>${row.value} ${escapeHtml(row.suffix)}</strong>
        </div>
        <div class="bar-track">
          <span class="bar-fill" style="width:${width.toFixed(1)}%"></span>
        </div>
      </div>
    `;
  }).join('');
}

function renderTimelineItem(text: string): string {
  return `
    <div class="timeline-item">
      <span class="timeline-dot"></span>
      <p>${escapeHtml(text)}</p>
    </div>
  `;
}

function renderMatchSection(title: string, entries: MatchEntry[], emptyText: string, tone: ToneName): string {
  const shown = entries.slice(0, 6);
  const matchedCount = entries.filter((entry) => entry.matched).length;

  return `
    <section class="viz-section">
      <div class="section-head">
        <h3>${escapeHtml(title)}</h3>
        <span class="soft-pill tone-${tone}">${matchedCount}/${entries.length || 0} 命中</span>
      </div>
      ${shown.length > 0 ? `
        <div class="match-list">
          ${shown.map((entry) => renderMatchRow(entry, tone)).join('')}
        </div>
      ` : `<div class="empty-block">${escapeHtml(emptyText)}</div>`}
    </section>
  `;
}

function renderMatchRow(entry: MatchEntry, tone: ToneName): string {
  const rowTone = entry.matched ? tone : 'slate';
  const reasons = entry.reasons.slice(0, 2).join('；');
  return `
    <article class="match-row ${entry.matched ? 'matched' : 'missed'} tone-${rowTone}">
      <div class="match-row-head">
        <strong>${escapeHtml(readableObjectName(entry.item))}</strong>
        <span class="match-score">${entry.score}%</span>
      </div>
      <div class="match-bar">
        <span class="match-bar-fill" style="width:${entry.score}%"></span>
      </div>
      <p class="match-note">${escapeHtml(reasons)}</p>
    </article>
  `;
}

function renderEmptyStatePanel(title: string, description: string): string {
  return `
    <div class="empty-panel">
      <strong>${escapeHtml(title)}</strong>
      <p>${escapeHtml(translateMixedText(description))}</p>
    </div>
  `;
}

function rankEntries(entries: MatchEntry[]): MatchEntry[] {
  return entries.sort((left, right) => {
    if (left.matched !== right.matched) {
      return Number(right.matched) - Number(left.matched);
    }
    return right.score - left.score;
  });
}

function evaluateMovableMatch(item: SceneObject, intent: TaskIntent): MatchEntry {
  const reasons: string[] = [];
  let hitCount = 0;
  let missCount = 0;
  let criteriaCount = 0;

  if (intent.objectKind !== 'object') {
    criteriaCount += 1;
    if (item.kind === intent.objectKind) {
      hitCount += 1;
      reasons.push(`类型命中：${localizeKind(item.kind)}`);
    } else {
      missCount += 1;
      reasons.push(`类型不符：需要${localizeKind(intent.objectKind)}，当前${localizeKind(item.kind)}`);
    }
  } else {
    reasons.push(`类型开放：${localizeKind(item.kind)}`);
  }

  if (intent.color) {
    criteriaCount += 1;
    if (item.color === intent.color) {
      hitCount += 1;
      reasons.push(`颜色命中：${localizeColor(item.color)}`);
    } else {
      missCount += 1;
      reasons.push(`颜色不符：需要${localizeColor(intent.color)}，当前${localizeColor(item.color)}`);
    }
  } else {
    reasons.push(`颜色开放：${item.color ? localizeColor(item.color) : '未指定'}`);
  }

  if (criteriaCount === 0) {
    criteriaCount = 1;
    hitCount = 1;
    reasons.push('未指定筛选条件，保留为可选目标');
  }

  return {
    item,
    matched: missCount === 0,
    reasons,
    score: Math.round((hitCount / criteriaCount) * 100),
    hitCount,
    missCount
  };
}

function evaluateSupportMatch(item: SceneObject, anchor: string | undefined, kind: 'table' | 'box'): MatchEntry {
  if (!anchor) {
    return {
      item,
      matched: true,
      reasons: ['未指定约束，保留为可选支撑物'],
      score: 100,
      hitCount: 1,
      missCount: 0
    };
  }

  const tokens = anchor.split(/\s+/).filter(Boolean);
  const haystack = [item.id, item.label, item.color, item.tableShape, ...(item.tags ?? []), kind].filter(Boolean).join(' ');
  const matchedTokens = tokens.filter((token) => haystack.includes(token));
  const missingTokens = tokens.filter((token) => !haystack.includes(token));
  const reasons: string[] = [];

  if (matchedTokens.length > 0) {
    reasons.push(`命中：${matchedTokens.map(localizeToken).join('、')}`);
  }
  if (missingTokens.length > 0) {
    reasons.push(`缺少：${missingTokens.map(localizeToken).join('、')}`);
  }
  if (reasons.length === 0) {
    reasons.push('当前没有命中约束');
  }

  return {
    item,
    matched: missingTokens.length === 0,
    reasons,
    score: tokens.length > 0 ? Math.round((matchedTokens.length / tokens.length) * 100) : 100,
    hitCount: matchedTokens.length,
    missCount: missingTokens.length
  };
}

function getMatchingPool(): SceneObject[] {
  const liveVisible = world.getVisibleSceneObjects().filter((item) => item.kind !== 'robot');
  const perceptionObjects = (currentPerception?.detectedObjects ?? []).filter((item) => item.kind !== 'robot');
  const pool = new Map<string, SceneObject>();
  for (const item of [...rememberedObjects, ...perceptionObjects, ...liveVisible]) {
    if (item.kind !== 'robot') {
      pool.set(item.id, item);
    }
  }
  return [...pool.values()];
}

function buildEyeOverlayEntries(): EyeDetectionOverlay[] {
  const perception = currentPlan?.perception ?? currentPerception;
  if (!perception) {
    return [];
  }

  const candidateIds = new Set((currentPlan?.perception.matchedCandidates ?? currentPerception?.matchedCandidates ?? []).map((item) => item.id));
  const selectedId = currentPlan?.motionPlan.selectedObjectId;
  const targetBoxId = currentPlan?.motionPlan.targetBoxId;
  const sourceTableId = currentPlan?.motionPlan.sourceTableId;

  return perception.detectedObjects
    .filter((item) => item.kind !== 'robot' && item.bbox2d)
    .map((item) => ({
      id: item.id,
      label: item.label,
      kind: item.kind,
      color: item.color,
      confidence: item.confidence,
      bbox2d: item.bbox2d!,
      isCandidate: candidateIds.has(item.id),
      isSelected: item.id === selectedId,
      isTargetBox: item.id === targetBoxId,
      isSourceTable: item.id === sourceTableId
    }))
    .sort((left, right) => {
      const leftPriority = Number(left.isSelected) * 4 + Number(left.isTargetBox) * 3 + Number(left.isSourceTable) * 2 + Number(left.isCandidate);
      const rightPriority = Number(right.isSelected) * 4 + Number(right.isTargetBox) * 3 + Number(right.isSourceTable) * 2 + Number(right.isCandidate);
      return leftPriority - rightPriority;
    });
}

async function planWithSearch(
  instruction: string,
  onStatus: (message: string) => void,
  isActive: () => boolean
): Promise<PlanResponse> {
  const memory = new Map<string, SceneObject>(rememberedObjects.map((item) => [item.id, item]));

  const attempt = async (visibleObjects: SceneObject[], frame: string): Promise<PlanResponse> => {
    if (!isActive()) {
      throw new Error('任务已取消。');
    }
    mergeIntoMemory(memory, visibleObjects);
    const perception = await requestPerception(visibleObjects, frame);
    if (!isActive()) {
      throw new Error('任务已取消。');
    }
    if (perception) {
      currentPerception = perception;
      mergeIntoMemory(memory, perception.detectedObjects);
      renderEyeOverlay();
      renderVisionHud();
      renderMatchBoard();
    }

    const memoryObjects = [...memory.values()];
    if (memoryObjects.length === 0) {
      throw new Error('当前视野内没有可识别目标。');
    }

    const localPlan = tryBuildLocalPlan(instruction, memoryObjects);
    if (!localPlan) {
      throw new Error('搜索记忆尚未满足执行条件。');
    }

    onStatus('已看到目标桌面、箱体和物体，正在立即生成执行规划。');
    void requestPlanWithTimeout(instruction, memoryObjects, frame, localPlan, 1200).catch((error) => {
      console.warn('Backend planning failed after local fallback was already selected.', error);
    });
    return localPlan;
  };

  try {
    if (!isActive()) {
      throw new Error('任务已取消。');
    }
    return await attempt(world.getVisibleSceneObjects(), world.capturePerceptionFrame());
  } catch (error) {
    if (isTerminalPlanningError(error)) {
      throw error;
    }
    if (!isActive()) {
      throw error;
    }
    const searched = await world.searchForPlan(attempt, onStatus, isActive);
    if (searched) {
      return searched;
    }
    if (rememberedObjects.length > 0) {
      const localPlan = tryBuildLocalPlan(instruction, rememberedObjects);
      if (localPlan) {
        onStatus('搜索阶段已积累足够记忆，正在直接执行本地规划。');
        return localPlan;
      }
    }
    throw new Error('机器人在当前区域搜索后仍未找到符合指令的桌子、箱子或目标物体。');
  }
}

function tryBuildLocalPlan(instruction: string, sceneObjects: SceneObject[]): PlanResponse | null {
  try {
    return buildFallbackPlan(instruction, sceneObjects);
  } catch (error) {
    if (isTerminalPlanningError(error)) {
      throw error;
    }
    return null;
  }
}

function isTerminalPlanningError(error: unknown): error is Error {
  return error instanceof Error && /暂不支持识别|不支持识别/.test(error.message);
}

async function requestPlanWithTimeout(
  instruction: string,
  sceneObjects: SceneObject[],
  frame: string,
  fallbackPlan: PlanResponse,
  timeoutMs: number
): Promise<PlanResponse> {
  const backendPromise = requestPlan(instruction, sceneObjects, frame);
  const timeoutPromise = new Promise<PlanResponse>((resolve) => {
    window.setTimeout(() => resolve(fallbackPlan), timeoutMs);
  });
  return Promise.race([backendPromise, timeoutPromise]);
}

function mergeIntoMemory(memory: Map<string, SceneObject>, objects: SceneObject[]): void {
  for (const object of objects) {
    memory.set(object.id, object);
  }
  rememberedObjects = [...memory.values()];
  renderDetections();
  renderVisionHud();
  renderMatchBoard();
}

function lookupObject(id: string, objects: SceneObject[]): SceneObject | null {
  return objects.find((item) => item.id === id) ?? null;
}

function setStatus(message: string): void {
  currentStatus = message;
  const timestamp = new Date().toLocaleTimeString('zh-CN', { hour12: false });
  const entry = `${timestamp} ${message}`;
  if (currentTimeline[0] !== entry) {
    currentTimeline = [entry, ...currentTimeline.filter((item) => !item.endsWith(message))].slice(0, 8);
  }
  statusTextEl.textContent = message;
  statusTextEl.dataset.state = message.includes('失败')
    ? 'error'
    : message.includes('完成')
      ? 'success'
      : message.includes('等待')
        ? 'idle'
        : 'active';
  try {
    renderEyeOverlay();
  } catch (error) {
    console.warn('Eye overlay refresh failed during status update.', error);
  }
  try {
    renderVisionHud();
  } catch (error) {
    console.warn('Vision HUD refresh failed during status update.', error);
  }
  try {
    renderMatchBoard();
  } catch (error) {
    console.warn('Match board refresh failed during status update.', error);
  }
  renderSummaryCard();
}

function setBusy(isBusy: boolean): void {
  executeButtonEl.disabled = isBusy;
  resetButtonEl.disabled = false;
  instructionInputEl.disabled = false;
}

function setLayoutMode(mode: LayoutMode): void {
  currentLayoutMode = mode;
  document.body.dataset.layoutMode = mode;
  for (const toggle of modeToggles) {
    toggle.classList.toggle('active', toggle.dataset.mode === mode);
  }
  renderVisionHud();
  renderSummaryCard();
}

function setActiveDetailTab(tab: 'plan' | 'perception' | 'match'): void {
  activeDetailTab = tab;
  for (const button of detailTabs) {
    button.classList.toggle('active', button.dataset.tab === tab);
  }
  for (const panel of detailPanels) {
    panel.classList.toggle('active', panel.dataset.panel === tab);
  }
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return await Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(message)), timeoutMs);
    })
  ]);
}

function readableObjectName(item: SceneObject): string {
  return readableNameFromParts(item.label || item.id, item.kind, item.color, item.tableShape);
}

function readableNameFromParts(label: string, kind: string, color?: string, tableShape?: string): string {
  const tokens = tokenizeText(label);
  const sizeText = tokens.map((token) => SIZE_TOKEN_TEXT[token]).find(Boolean) ?? '';
  const colorText = optionalColorText(color ?? tokens.find((token) => token in COLOR_TEXT));

  if (kind === 'table') {
    const shape = tableShape ?? (tokens.includes('square') ? 'square' : tokens.includes('round') ? 'round' : undefined);
    return `${colorText}${shape ? TABLE_TEXT[shape] : '桌子'}` || '桌子';
  }

  if (kind === 'box') {
    return `${colorText}箱子` || '箱子';
  }

  return `${sizeText}${colorText}${localizeKind(kind)}` || localizeKind(kind);
}

function kindBadgeText(item: SceneObject): string {
  if (item.kind === 'table') return '桌面';
  if (item.kind === 'box') return '箱体';
  return '物体';
}

function toneForObject(item: SceneObject): ToneName {
  if (item.kind === 'table') return 'blue';
  if (item.kind === 'box') return 'green';
  return 'amber';
}

function localizeIntentObject(intent: TaskIntent): string {
  const sizeText = intent.sizeQualifier ? SIZE_TOKEN_TEXT[intent.sizeQualifier] ?? '' : '';
  const colorText = optionalColorText(intent.color);
  const kindText = intent.objectKind === 'object' ? '目标物体' : localizeKind(intent.objectKind);
  return `${sizeText}${colorText}${kindText}` || '目标物体';
}

function localizeAnchor(anchor: string | undefined): string {
  if (!anchor) return '未指定';
  const tokens = tokenizeText(anchor).filter((token) => !DIRECTION_TOKENS.has(token));
  const colorText = optionalColorText(tokens.find((token) => token in COLOR_TEXT));
  if (tokens.includes('table')) {
    if (tokens.includes('square')) return `${colorText}方桌` || '方桌';
    if (tokens.includes('round')) return `${colorText}圆桌` || '圆桌';
    return `${colorText}桌子` || '桌子';
  }
  if (tokens.includes('box')) {
    return `${colorText}箱子` || '箱子';
  }
  const sizeText = tokens.map((token) => SIZE_TOKEN_TEXT[token]).find(Boolean) ?? '';
  const kindText = tokens.find((token) => token in KIND_TEXT);
  return `${sizeText}${colorText}${kindText ? localizeKind(kindText) : '对象'}`;
}

function localizeKind(kind: string | undefined): string {
  if (!kind) return '对象';
  return KIND_TEXT[kind] ?? kind;
}

function localizeColor(color: string | undefined): string {
  if (!color) return '未指定';
  return COLOR_TEXT[color] ?? color;
}

function optionalColorText(color: string | undefined): string {
  if (!color) return '';
  return COLOR_TEXT[color] ?? color;
}

function localizeToken(token: string): string {
  if (token in COLOR_TEXT) return COLOR_TEXT[token];
  if (token in KIND_TEXT) return KIND_TEXT[token];
  if (token in TABLE_TEXT) return TABLE_TEXT[token];
  if (token in SIZE_TOKEN_TEXT) return SIZE_TOKEN_TEXT[token];
  if (token === 'inside') return '内部';
  if (token === 'near') return '旁边';
  return token;
}

function localizeBackendLabel(value: string | undefined): string {
  if (!value) return '未指定';
  return BACKEND_TEXT[value] ?? translateMixedText(value);
}

function translateMixedText(text: string, objects: SceneObject[] = []): string {
  let result = text;

  for (const item of [...objects].sort((left, right) => right.id.length - left.id.length)) {
    const patterns = [item.id, item.label].filter(Boolean);
    for (const pattern of patterns) {
      result = result.replace(new RegExp(escapeRegExp(pattern), 'g'), readableObjectName(item));
    }
  }

  const replacements: Array<[string, string]> = [
    ['deepseek-chat', 'DeepSeek'],
    ['scene_graph_fallback', '场景图回退'],
    ['yolo_hybrid', 'YOLO 混合感知'],
    ['perception_only', '仅视觉感知'],
    ['live_view', '实时视野'],
    ['fallback', '本地回退'],
    ['backend', '后端服务'],
    ['inside', '放入内部'],
    ['near', '放在旁边']
  ];

  for (const [from, to] of replacements) {
    result = result.replace(new RegExp(escapeRegExp(from), 'gi'), to);
  }

  for (const token of Object.keys(COLOR_TEXT)) {
    result = result.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi'), COLOR_TEXT[token]);
  }
  for (const token of Object.keys(KIND_TEXT)) {
    result = result.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi'), KIND_TEXT[token]);
  }
  for (const token of Object.keys(TABLE_TEXT)) {
    result = result.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi'), TABLE_TEXT[token]);
  }
  for (const token of Object.keys(SIZE_TOKEN_TEXT)) {
    result = result.replace(new RegExp(`\\b${escapeRegExp(token)}\\b`, 'gi'), SIZE_TOKEN_TEXT[token]);
  }

  return result.replace(/\s+\/\s+/g, ' / ');
}

function formatSizeText(item: SceneObject): string {
  if (isFiniteNumber(item.radius)) {
    return `半径 ${item.radius.toFixed(2)}`;
  }
  return `${safeNumber(item.width).toFixed(2)} × ${safeNumber(item.depth).toFixed(2)} × ${safeNumber(item.height).toFixed(2)}`;
}

function formatPose(x: number, z: number): string {
  return `X ${safeNumber(x).toFixed(1)} / Z ${safeNumber(z).toFixed(1)}`;
}

function formatMetric(value: number | null | undefined, digits: number, suffix = ''): string {
  if (!isFiniteNumber(value)) return '未返回';
  return `${value.toFixed(digits)}${suffix ? ` ${suffix}` : ''}`;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function safeNumber(value: number | null | undefined, fallback = 0): number {
  return isFiniteNumber(value) ? value : fallback;
}

function tokenizeText(value: string): string[] {
  return value.toLowerCase().split(/[-_\s]+/).filter(Boolean);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
