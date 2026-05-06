from __future__ import annotations

import argparse
import os
from pathlib import Path


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Train a YOLO model for the robot-world scene.')
    parser.add_argument('--data', type=Path, default=Path('backend/datasets/robot_world_yolo/dataset.yaml'))
    parser.add_argument('--weights', type=Path, default=Path('backend/yolov8n.pt'))
    parser.add_argument('--epochs', type=int, default=60)
    parser.add_argument('--imgsz', type=int, default=960)
    parser.add_argument('--batch', type=int, default=8)
    parser.add_argument('--device', type=str, default='cpu')
    parser.add_argument('--project', type=Path, default=Path('backend/models/runs/detect'))
    parser.add_argument('--name', type=str, default='robot_world_yolo')
    parser.add_argument('--patience', type=int, default=20)
    return parser.parse_args()


def main() -> None:
    args = parse_args()
    os.environ.setdefault('YOLO_CONFIG_DIR', str(Path.cwd()))

    data_path = args.data.resolve()
    weights_path = args.weights.resolve()
    project_path = args.project.resolve()

    if not data_path.exists():
        raise SystemExit(f'Dataset yaml not found: {data_path}')
    if not weights_path.exists():
        raise SystemExit(f'Initial weights not found: {weights_path}')

    from ultralytics import YOLO  # type: ignore

    model = YOLO(str(weights_path))
    result = model.train(
        data=str(data_path),
        epochs=args.epochs,
        imgsz=args.imgsz,
        batch=args.batch,
        device=args.device,
        project=str(project_path),
        name=args.name,
        patience=args.patience,
        workers=0,
        cache=False,
        exist_ok=True,
        amp=False,
    )

    best_path = Path(result.save_dir) / 'weights' / 'best.pt'
    if best_path.exists():
        model = YOLO(str(best_path))
        metrics = model.val(data=str(data_path), imgsz=args.imgsz, batch=max(1, min(args.batch, 4)), device=args.device, workers=0)
        print(f'best_weights={best_path.as_posix()}')
        print(f'metrics={metrics.results_dict}')
    else:
        print(f'weights_not_found_in={result.save_dir}')


if __name__ == '__main__':
    main()
