from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

BASE_DIR = Path(__file__).resolve().parents[1]
ROOT_DIR = BASE_DIR.parent
DEFAULT_TRAINED_MODEL = BASE_DIR / 'models' / 'runs' / 'detect' / 'robot_world_yolo' / 'weights' / 'best.pt'
DEFAULT_FALLBACK_MODEL = BASE_DIR / 'yolov8n.pt'

for dotenv_path in (
    ROOT_DIR / '.env',
    ROOT_DIR / '.env.local',
    BASE_DIR / '.env',
    BASE_DIR / '.env.local',
):
    if dotenv_path.exists():
        load_dotenv(dotenv_path=dotenv_path, override=False)

os.environ.setdefault('YOLO_CONFIG_DIR', str(ROOT_DIR))


@dataclass
class Settings:
    deepseek_api_key: str
    deepseek_base_url: str
    deepseek_model: str
    vision_backend: str
    vision_service_url: str
    vision_model_path: str
    vision_confidence: float
    vision_image_size: int
    experiment_log_dir: str


_settings: Optional[Settings] = None


def get_settings() -> Settings:
    global _settings
    if _settings is None:
        _settings = Settings(
            deepseek_api_key=os.getenv('DEEPSEEK_API_KEY', ''),
            deepseek_base_url=os.getenv('DEEPSEEK_BASE_URL', 'https://api.deepseek.com'),
            deepseek_model=os.getenv('DEEPSEEK_MODEL', 'deepseek-chat'),
            vision_backend=os.getenv('VISION_BACKEND', 'scene_graph'),
            vision_service_url=os.getenv('VISION_SERVICE_URL', ''),
            vision_model_path=os.getenv('VISION_MODEL_PATH', str(resolve_default_vision_model_path())),
            vision_confidence=float(os.getenv('VISION_CONFIDENCE', '0.25')),
            vision_image_size=int(os.getenv('VISION_IMAGE_SIZE', '512')),
            experiment_log_dir=os.getenv('EXPERIMENT_LOG_DIR', 'backend/logs'),
        )
    return _settings


def resolve_default_vision_model_path() -> Path:
    if DEFAULT_TRAINED_MODEL.exists():
        return DEFAULT_TRAINED_MODEL
    return DEFAULT_FALLBACK_MODEL
