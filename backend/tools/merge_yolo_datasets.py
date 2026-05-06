from __future__ import annotations

import argparse
import shutil
from pathlib import Path
from typing import Dict, List

import yaml


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description='Merge public YOLO-format datasets into the project dataset.')
    parser.add_argument('--base', type=Path, default=Path('backend/datasets/robot_world_yolo'))
    parser.add_argument('--overlay', type=Path, nargs='+', required=True)
    parser.add_argument('--output', type=Path, default=Path('backend/datasets/robot_world_yolo_merged'))
    return parser.parse_args()


def load_names(dataset_yaml: Path) -> List[str]:
    data = yaml.safe_load(dataset_yaml.read_text(encoding='utf-8'))
    names = data.get('names', [])
    if isinstance(names, dict):
        return [names[index] for index in sorted(names)]
    return list(names)


def resolve_split_dir(dataset_root: Path, dataset_yaml: Path, split: str, kind: str) -> Path:
    data = yaml.safe_load(dataset_yaml.read_text(encoding='utf-8'))
    relative = data.get(split, f'images/{split}')
    image_dir = (dataset_root / relative).resolve()
    if kind == 'images':
        return image_dir
    return Path(str(image_dir).replace(str(dataset_root / 'images'), str(dataset_root / 'labels')))


def ensure_output_structure(output_root: Path) -> None:
    for split in ('train', 'val'):
        (output_root / 'images' / split).mkdir(parents=True, exist_ok=True)
        (output_root / 'labels' / split).mkdir(parents=True, exist_ok=True)


def copy_split(dataset_root: Path, dataset_yaml: Path, output_root: Path, source_prefix: str, class_mapping: Dict[int, int], split: str) -> int:
    image_dir = resolve_split_dir(dataset_root, dataset_yaml, split, 'images')
    label_dir = resolve_split_dir(dataset_root, dataset_yaml, split, 'labels')
    if not image_dir.exists() or not label_dir.exists():
        return 0

    copied = 0
    for label_path in sorted(label_dir.glob('*.txt')):
        image_path = None
        for suffix in ('.png', '.jpg', '.jpeg'):
            candidate = image_dir / f'{label_path.stem}{suffix}'
            if candidate.exists():
                image_path = candidate
                break
        if image_path is None:
            continue

        remapped_lines: List[str] = []
        for raw_line in label_path.read_text(encoding='utf-8').splitlines():
            parts = raw_line.strip().split()
            if len(parts) != 5:
                continue
            class_id = int(parts[0])
            if class_id not in class_mapping:
                continue
            remapped_lines.append(' '.join([str(class_mapping[class_id]), *parts[1:]]))
        if not remapped_lines:
            continue

        target_stem = f'{source_prefix}_{label_path.stem}'
        shutil.copy2(image_path, output_root / 'images' / split / f'{target_stem}{image_path.suffix.lower()}')
        (output_root / 'labels' / split / f'{target_stem}.txt').write_text('\n'.join(remapped_lines) + '\n', encoding='utf-8')
        copied += 1
    return copied


def write_dataset_yaml(output_root: Path, names: List[str]) -> None:
    yaml_text = (
        f"path: {output_root.as_posix()}\n"
        "train: images/train\n"
        "val: images/val\n"
        "names:\n"
        + ''.join(f"  {index}: {name}\n" for index, name in enumerate(names))
    )
    (output_root / 'dataset.yaml').write_text(yaml_text, encoding='utf-8')


def main() -> None:
    args = parse_args()
    base_yaml = args.base / 'dataset.yaml'
    if not base_yaml.exists():
        raise SystemExit(f'Base dataset yaml not found: {base_yaml}')

    base_names = load_names(base_yaml)
    ensure_output_structure(args.output)

    base_counts = {
        split: copy_split(args.base, base_yaml, args.output, 'base', {index: index for index in range(len(base_names))}, split)
        for split in ('train', 'val')
    }

    overlay_counts = {}
    for overlay_root in args.overlay:
        overlay_yaml = overlay_root / 'dataset.yaml'
        if not overlay_yaml.exists():
            raise SystemExit(f'Overlay dataset yaml not found: {overlay_yaml}')
        overlay_names = load_names(overlay_yaml)
        class_mapping = {index: base_names.index(name) for index, name in enumerate(overlay_names) if name in base_names}
        if not class_mapping:
            raise SystemExit(f'Overlay dataset shares no class names with base dataset: {overlay_root}')
        prefix = overlay_root.name.replace(' ', '_').replace('-', '_')
        overlay_counts[overlay_root.name] = {
            split: copy_split(overlay_root, overlay_yaml, args.output, prefix, class_mapping, split)
            for split in ('train', 'val')
        }

    write_dataset_yaml(args.output, base_names)
    print(f'merged_dataset={args.output.as_posix()}')
    print(f'base_counts={base_counts}')
    print(f'overlay_counts={overlay_counts}')


if __name__ == '__main__':
    main()
