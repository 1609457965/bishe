# 机器人自然语言抓取毕设原型

这是一个面向本科毕设的机器人抓取系统原型，当前聚焦这几部分：

- 前端：`Vite + TypeScript + Three.js + three-stdlib`
- 后端：`FastAPI + DeepSeek(OpenAI SDK 兼容接口)`
- 规划能力：场景感知编排、目标筛选、底盘 A*、机械臂平面逆运动学、碰撞检测、实验日志
- 视觉能力：`YOLOv8` 自定义训练权重 + 轮廓识别补充 + 场景图回退

## 当前已接入的能力

1. 真实大模型自然语言解析
   - 后端优先调用 `DeepSeek` 解析用户指令。
   - 若未配置 `DEEPSEEK_API_KEY`，自动回退到本地规则解析。

2. YOLO 视觉识别
   - 默认支持读取自训练 YOLO 权重。
   - 若自训练权重不存在，会自动回退到 `backend/yolov8n.pt`。
   - 若 YOLO 推理失败，仍会优雅回退到轮廓识别和场景对象感知。

3. 机械臂规划扩展
   - 保留底盘二维 A* 路径规划。
   - 新增平面 2-link 机械臂逆运动学。
   - 新增抓取 / 放置阶段碰撞检测摘要。

4. 实验日志与评估指标
   - 每次规划结果都会记录到 `backend/logs/task_runs.jsonl`
   - 自动记录延迟、候选数、路径长度、IK 成功与碰撞结果
   - 额外导出本地规划工件 JSON，便于论文附录和调试

## DeepSeek 配置

项目会自动读取这些文件：
- `F:\bishe\.env`
- `F:\bishe\.env.local`
- `F:\bishe\backend\.env`
- `F:\bishe\backend\.env.local`

推荐你直接创建：
- `F:\bishe\backend\.env`

可参考：
- [backend/.env.example](/F:/bishe/backend/.env.example)

## 前端启动

```powershell
cd F:\bishe
npm.cmd install
npm.cmd run dev
```

前端地址：
- [http://127.0.0.1:5173](http://127.0.0.1:5173)

## 后端启动

```powershell
cd F:\bishe\backend
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000
```

健康检查：
- [http://127.0.0.1:8000/api/health](http://127.0.0.1:8000/api/health)

## YOLO 训练说明

### 先修正训练环境

你这个环境里如果已经装过 `NumPy 2.x`，建议先在 Anaconda PowerShell Prompt 里重装 YOLO 相关依赖：

```powershell
conda activate F:\pyenviroment\py39CNN
python -m pip uninstall -y numpy opencv-python opencv-python-headless ultralytics
python -m pip install "numpy>=1.26,<2" "opencv-python-headless>=4.10,<5" "ultralytics>=8.3,<9" -r requirements.txt
```

### 生成项目数据集

这个脚本会生成与你当前场景类别一致的 YOLO 数据集，包含：
- `apple`
- `cube`
- `pyramid`
- `cylinder`
- `sphere`
- `table`
- `box`

```powershell
cd F:\bishe
F:\pyenviroment\py39CNN\python.exe backend\tools\generate_robot_vision_dataset.py
```

默认输出到：
- `F:\bishe\backend\datasets\robot_world_yolo`

数据说明：
- 初始化权重使用公开 `COCO` 预训练的 `backend/yolov8n.pt`
- 项目专属类别通过本地生成数据继续微调
- 这是最适合你当前场景的做法，因为公开数据集很难完整覆盖彩色桌子、彩色箱子和几何体

### 合并公开 YOLO 数据集

`pip install` 不能自动帮你下载公开数据集。你需要先手动下载或导出成 YOLO 格式，再合并。

如果你后面拿到了额外的公开 YOLO 数据集，并且类名与本项目类名有交集，可以直接合并：

```powershell
cd F:\bishe
F:\pyenviroment\py39CNN\python.exe backend\tools\merge_yolo_datasets.py --overlay F:\your-public-dataset
```

默认会输出到：
- `F:\bishe\backend\datasets\robot_world_yolo_merged`

### 开始训练

只用项目数据训练：

```powershell
cd F:\bishe
F:\pyenviroment\py39CNN\python.exe backend\tools\train_robot_yolo.py --data backend\datasets\robot_world_yolo\dataset.yaml --epochs 60 --imgsz 960 --batch 8 --device cpu
```

如果你合并了公开数据，则改成：

```powershell
cd F:\bishe
F:\pyenviroment\py39CNN\python.exe backend\tools\train_robot_yolo.py --data backend\datasets\robot_world_yolo_merged\dataset.yaml --epochs 80 --imgsz 960 --batch 8 --device cpu
```

训练完成后，默认权重输出在：
- `F:\bishe\backend\models\runs\detect\robot_world_yolo\weights\best.pt`

## 视觉推理模型路径

后端通过这些配置控制视觉模型：

```env
VISION_BACKEND=yolo
VISION_MODEL_PATH=backend/models/runs/detect/robot_world_yolo/weights/best.pt
VISION_CONFIDENCE=0.25
```

如果 `VISION_MODEL_PATH` 指向的权重不存在，会回退到：
- `F:\bishe\backend\yolov8n.pt`

## 视觉服务接口

如果后面还要接真实 RGB / 深度图模型，可以把 `VISION_BACKEND` 改成 `remote_rgbd`，并设置：

```powershell
$env:VISION_BACKEND='remote_rgbd'
$env:VISION_SERVICE_URL='http://127.0.0.1:9000/detect'
```

视觉服务应返回：

```json
{
  "detected_objects": [
    {
      "id": "apple-01",
      "kind": "apple",
      "label": "red-apple",
      "color": "red",
      "confidence": 0.96,
      "position": {"x": 0.1, "y": 1.2, "z": 0.4},
      "pose6d": {
        "position": {"x": 0.1, "y": 1.2, "z": 0.4},
        "orientation": {"x": 0, "y": 0, "z": 0, "w": 1},
        "frameId": "camera"
      }
    }
  ]
}
```

## 实验输出

每次规划会生成：
- `backend/logs/task_runs.jsonl`
- `backend/logs/artifacts/<run_id>-planner.json`

## 当前验证结果

已完成这些本地验证：
- 前端 `vite build` 通过
- 后端 `compileall` 通过
- 后端可导入主应用
- YOLO 训练与数据生成脚本已接入工程
