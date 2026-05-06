from __future__ import annotations

from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


ROOT = Path(__file__).resolve().parents[1]
OUT_DIR = ROOT / "docs" / "figures"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def load_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont:
    candidates = [
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
        "C:/Windows/Fonts/simsun.ttc",
    ]
    for candidate in candidates:
        path = Path(candidate)
        if path.exists():
            return ImageFont.truetype(str(path), size=size)
    return ImageFont.load_default()


TITLE_FONT = load_font(34, bold=True)
BOX_FONT = load_font(24, bold=True)
TEXT_FONT = load_font(20)


def canvas() -> tuple[Image.Image, ImageDraw.ImageDraw]:
    img = Image.new("RGB", (1600, 900), "white")
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle((20, 20, 1580, 880), radius=24, outline="#CBD5E1", width=3)
    return img, draw


def box(draw: ImageDraw.ImageDraw, xy, text: str, fill: str, outline: str = "#334155", font=BOX_FONT):
    draw.rounded_rectangle(xy, radius=22, fill=fill, outline=outline, width=3)
    x1, y1, x2, y2 = xy
    w = x2 - x1
    h = y2 - y1
    bbox = draw.multiline_textbbox((0, 0), text, font=font, spacing=6, align="center")
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    draw.multiline_text((x1 + (w - tw) / 2, y1 + (h - th) / 2), text, font=font, fill="#0F172A", spacing=6, align="center")


def arrow(draw: ImageDraw.ImageDraw, start, end, color="#2563EB", width=5):
    draw.line([start, end], fill=color, width=width)
    ex, ey = end
    sx, sy = start
    dx = ex - sx
    dy = ey - sy
    length = max((dx * dx + dy * dy) ** 0.5, 1)
    ux = dx / length
    uy = dy / length
    px = -uy
    py = ux
    size = 16
    p1 = (ex, ey)
    p2 = (ex - ux * size - px * size * 0.6, ey - uy * size - py * size * 0.6)
    p3 = (ex - ux * size + px * size * 0.6, ey - uy * size + py * size * 0.6)
    draw.polygon([p1, p2, p3], fill=color)


def title(draw: ImageDraw.ImageDraw, text: str):
    bbox = draw.textbbox((0, 0), text, font=TITLE_FONT)
    tw = bbox[2] - bbox[0]
    draw.text(((1600 - tw) / 2, 42), text, font=TITLE_FONT, fill="#111827")


def figure_architecture():
    img, draw = canvas()
    title(draw, "图 3-1 系统总体架构图")
    box(draw, (80, 170, 310, 270), "用户输入\n中文指令", "#FDE68A")
    box(draw, (380, 130, 680, 270), "前端交互展示层\nVite + TypeScript + Three.js", "#DBEAFE")
    box(draw, (380, 330, 680, 470), "场景对象池\n机器人眼睛视角帧", "#E0F2FE")
    box(draw, (770, 190, 1060, 410), "后端服务层\nFastAPI", "#EDE9FE")
    box(draw, (1140, 90, 1490, 210), "自然语言解析\nDeepSeek / 规则回退", "#DCFCE7")
    box(draw, (1140, 260, 1490, 380), "视觉感知模块\nYOLO + 轮廓识别\n+ 场景回退", "#FCE7F3")
    box(draw, (1140, 450, 1490, 610), "任务匹配与规划模块\nA* + 逆运动学\n+ 碰撞检测", "#E9D5FF")
    box(draw, (770, 560, 1060, 720), "实验日志与评估模块", "#FDE2E2")
    box(draw, (380, 600, 680, 740), "执行结果、解释信息\n动作驱动与前端展示", "#D1FAE5")

    arrow(draw, (310, 220), (380, 200))
    arrow(draw, (530, 270), (530, 330))
    arrow(draw, (680, 220), (770, 250))
    arrow(draw, (680, 400), (770, 350))
    arrow(draw, (1060, 240), (1140, 150))
    arrow(draw, (1060, 330), (1140, 320))
    arrow(draw, (1210, 210), (1210, 450))
    arrow(draw, (1320, 380), (1320, 450))
    arrow(draw, (1140, 530), (1060, 630))
    arrow(draw, (770, 640), (680, 670))
    arrow(draw, (530, 600), (530, 470))
    arrow(draw, (915, 410), (915, 560))
    img.save(OUT_DIR / "figure_3_1.png")


def figure_flow():
    img, draw = canvas()
    title(draw, "图 3-2 系统任务执行流程图")
    steps = [
        ((620, 105, 980, 170), "输入自然语言指令", "#FDE68A"),
        ((620, 195, 980, 260), "解析任务意图", "#DBEAFE"),
        ((620, 285, 980, 350), "采集当前视野与场景对象", "#DBEAFE"),
        ((620, 375, 980, 440), "执行视觉检测与对象关联", "#E0F2FE"),
        ((570, 475, 1030, 565), "当前视野是否满足目标、桌面、箱体约束", "#FEF3C7"),
        ((160, 630, 520, 695), "进入搜索与记忆阶段", "#FCE7F3"),
        ((160, 735, 520, 800), "移动到候选观察位并均匀扫视", "#FCE7F3"),
        ((1080, 630, 1440, 695), "生成目标匹配结果", "#DCFCE7"),
        ((1080, 735, 1440, 815), "底盘路径规划 + 机械臂轨迹规划\n+ 碰撞检测", "#DCFCE7"),
    ]
    for xy, text, fill in steps:
        box(draw, xy, text, fill)
    box(draw, (1080, 835, 1440, 860), "机器人执行抓取与放置", "#D1FAE5", font=TEXT_FONT)
    box(draw, (160, 825, 520, 860), "更新记忆对象池，返回继续判断", "#FDE2E2", font=TEXT_FONT)
    arrow(draw, (800, 170), (800, 195))
    arrow(draw, (800, 260), (800, 285))
    arrow(draw, (800, 350), (800, 375))
    arrow(draw, (800, 440), (800, 475))
    arrow(draw, (570, 520), (520, 660), color="#DC2626")
    arrow(draw, (1030, 520), (1080, 660), color="#16A34A")
    arrow(draw, (340, 695), (340, 735))
    arrow(draw, (340, 800), (340, 825))
    arrow(draw, (520, 842), (620, 842), color="#7C3AED")
    arrow(draw, (1080, 775), (800, 775), color="#16A34A")
    arrow(draw, (1260, 815), (1260, 835))
    draw.text((1040, 565), "是", font=TEXT_FONT, fill="#166534")
    draw.text((540, 565), "否", font=TEXT_FONT, fill="#991B1B")
    img.save(OUT_DIR / "figure_3_2.png")


def figure_use_case():
    img, draw = canvas()
    title(draw, "图 3-3 系统用例图")
    box(draw, (640, 120, 1120, 780), "机器人抓取系统", "#EFF6FF")
    actor_font = load_font(28, bold=True)
    draw.ellipse((120, 280, 220, 380), outline="#0F172A", width=4)
    draw.line((170, 380, 170, 520), fill="#0F172A", width=4)
    draw.line((120, 430, 220, 430), fill="#0F172A", width=4)
    draw.line((170, 520, 120, 610), fill="#0F172A", width=4)
    draw.line((170, 520, 220, 610), fill="#0F172A", width=4)
    draw.text((135, 625), "用户", font=actor_font, fill="#111827")

    use_cases = [
        ((720, 180, 1040, 250), "输入自然语言指令"),
        ((720, 280, 1040, 350), "选择示例任务"),
        ((720, 380, 1040, 450), "查看机器人眼睛视角"),
        ((720, 480, 1040, 550), "查看匹配看板与时间线"),
        ((720, 580, 1040, 650), "重置场景"),
        ((720, 680, 1040, 750), "查看实验日志"),
    ]
    for xy, text in use_cases:
        draw.ellipse(xy, outline="#2563EB", width=3, fill="#DBEAFE")
        bbox = draw.textbbox((0, 0), text, font=TEXT_FONT)
        tw = bbox[2] - bbox[0]
        th = bbox[3] - bbox[1]
        x1, y1, x2, y2 = xy
        draw.text((x1 + ((x2 - x1) - tw) / 2, y1 + ((y2 - y1) - th) / 2), text, font=TEXT_FONT, fill="#111827")
        arrow(draw, (220, (y1 + y2) // 2), (720, (y1 + y2) // 2), color="#475569", width=3)
    img.save(OUT_DIR / "figure_3_3.png")


def figure_frontend_impl():
    img, draw = canvas()
    title(draw, "图 4-4 前端界面实现结构图")
    draw.rounded_rectangle((90, 120, 1510, 800), radius=24, fill="#F8FAFC", outline="#CBD5E1", width=3)
    box(draw, (130, 155, 540, 255), "顶部指令输入区\n中文任务、示例任务、执行/重置按钮", "#FEF3C7")
    box(draw, (580, 155, 1460, 255), "页面状态区\n任务摘要、执行阶段、关键指标", "#DBEAFE")
    box(draw, (130, 305, 770, 590), "全局视角\n显示机器人、桌子、箱体、路径和抓取动画", "#E0F2FE")
    box(draw, (820, 305, 1460, 590), "机器人眼睛视角\n显示当前可见对象、检测框和搜索状态", "#DCFCE7")
    box(draw, (130, 650, 500, 755), "规划仪表盘\n目标、路径、轨迹、耗时", "#EDE9FE")
    box(draw, (615, 650, 985, 755), "感知总览\n当前视野对象 + 搜索记忆", "#FCE7F3")
    box(draw, (1090, 650, 1460, 755), "匹配图表\n候选物体、桌子、箱体命中原因", "#D1FAE5")

    arrow(draw, (340, 255), (450, 305), color="#2563EB")
    arrow(draw, (1010, 255), (1140, 305), color="#2563EB")
    arrow(draw, (450, 590), (315, 650), color="#7C3AED")
    arrow(draw, (1140, 590), (800, 650), color="#7C3AED")
    arrow(draw, (1140, 590), (1275, 650), color="#7C3AED")
    draw.text((145, 105), "src/main.ts 组织页面交互，src/scene/RobotWorld.ts 负责三维渲染与动画。", font=TEXT_FONT, fill="#475569")
    img.save(OUT_DIR / "figure_4_4.png")


def figure_backend_impl():
    img, draw = canvas()
    title(draw, "图 4-5 后端规划流水线实现图")
    lanes = [
        ((80, 150, 310, 250), "PlanRequest\n指令 / 视野帧\n场景对象池", "#FDE68A"),
        ((390, 125, 640, 280), "感知服务\nYOLO + 轮廓识别\n+ 场景回退", "#FCE7F3"),
        ((720, 125, 970, 280), "语言解析\nDeepSeek\n+ 规则回退", "#DCFCE7"),
        ((1050, 125, 1300, 280), "候选筛选\n类型、颜色、来源\n和大小过滤", "#DBEAFE"),
        ((390, 420, 640, 575), "运动规划\nA* 路径\n+ 平面逆运动学", "#EDE9FE"),
        ((720, 420, 970, 575), "仿真工件\n导出规划 JSON", "#E0F2FE"),
        ((1050, 420, 1300, 575), "实验记录\n写入 task_runs.jsonl", "#FDE2E2"),
        ((1360, 270, 1510, 465), "PlanResponse\n规划结果\n返回前端", "#D1FAE5"),
    ]
    for xy, text, fill in lanes:
        box(draw, xy, text, fill)
    arrow(draw, (310, 200), (390, 200))
    arrow(draw, (640, 200), (720, 200))
    arrow(draw, (970, 200), (1050, 200))
    arrow(draw, (1175, 280), (520, 420), color="#7C3AED")
    arrow(draw, (640, 498), (720, 498), color="#7C3AED")
    arrow(draw, (970, 498), (1050, 498), color="#7C3AED")
    arrow(draw, (1300, 200), (1360, 330), color="#16A34A")
    arrow(draw, (1300, 498), (1360, 405), color="#16A34A")

    files = [
        (410, 295, "backend/app/perception.py\nbackend/app/vision_yolo.py"),
        (730, 295, "backend/app/llm_parser.py"),
        (1030, 295, "backend/app/pipeline.py"),
        (380, 585, "backend/app/planner.py"),
        (710, 585, "backend/app/simulation.py"),
        (1030, 585, "backend/app/evaluation.py"),
    ]
    for x, y, text in files:
        draw.multiline_text((x, y), text, font=TEXT_FONT, fill="#475569", spacing=6)
    img.save(OUT_DIR / "figure_4_5.png")


def main():
    figure_architecture()
    figure_flow()
    figure_use_case()
    figure_frontend_impl()
    figure_backend_impl()
    print(OUT_DIR.resolve())


if __name__ == "__main__":
    main()
