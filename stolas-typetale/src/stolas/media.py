"""Validate the host's paths and the content behind every local reference."""

import math
import re
from base64 import b64encode
from io import BytesIO
from pathlib import Path

from PIL import Image, UnidentifiedImageError

from .client import MIB, Problem, public_url

FORMATS = {"PNG": ("png", "image/png"), "JPEG": ("jpg", "image/jpeg"), "WEBP": ("webp", "image/webp")}
LABELS = {"images": "图片", "videos": "视频", "audios": "音频", "first_frame": "首帧", "last_frame": "尾帧"}


def output_base(context):
    project = Path(context.get("project_path") or context.get("output_dir") or "")
    name = context.get("unique_name")
    slots = context.get("output_position")
    if not project.is_absolute() or not project.is_dir() or not re.fullmatch(r"[\w-]{1,150}", name or ""):
        raise Problem("作品目录或分镜标识无效。")
    # Both plugins declare images_per_batch=1. The host splits a batch into individual invocations.
    if not isinstance(slots, list) or len(slots) != 1:
        raise Problem("每次生成需要一个输出槽位，请由字字动画分配批量任务。")
    viewer, generation, position = context.get("viewer_index"), context.get("generation_round"), slots[0]
    if any(type(v) is not int or v < 0 for v in (viewer, generation, position)):
        raise Problem("分镜编号、轮次或输出槽位无效。")
    return project.resolve() / f"{viewer:04d}_{name}_{generation}_{position}"


def references(context):
    result = {}
    limits = (context.get("model_family") or {}).get("limits") or {}
    for group in ("images", "videos", "audios"):
        media = context.get("reference_" + group) or {}
        if not isinstance(media, dict) or not all(str(k).isdigit() for k in media):
            raise Problem("分镜参考素材编号无效。")
        ordered = sorted(media, key=int)
        if [int(k) for k in ordered] != list(range(len(media))) or any(not media[k] for k in ordered):
            raise Problem("分镜参考素材缺失，请检查引用编号。")
        cap = limits.get(group)
        if cap is not None and len(media) > cap:
            raise Problem(f"参考{LABELS[group]}超过字字动画所选模型族的上限 {cap}，请调整后再试。")
        if ordered:
            result[group] = [media[k] for k in ordered]
    return result


def image_format(source):
    try:
        with Image.open(source, formats=tuple(FORMATS)) as image:
            if image.width * image.height > 72_000_000 or getattr(image, "is_animated", False):
                raise Problem("仅支持 7200 万像素以内的静态图片。")
            image.load()
            return FORMATS[image.format]
    except (UnidentifiedImageError, OSError, ValueError, Image.DecompressionBombError, SyntaxError, KeyError):
        raise Problem("图片无效或不完整，需要 PNG、JPEG 或 WebP。") from None


def _local_media(field, value, remaining):
    path = Path(value)
    if not path.is_absolute() or str(path).startswith("\\\\") or not path.is_file():
        raise Problem(f"找不到本地{LABELS[field]}文件。")
    if not 0 < path.stat().st_size <= remaining:
        raise Problem("参考文件为空或总大小超过 64 MiB。")
    with path.open("rb") as stream:
        data = stream.read(remaining + 1)
    if not data or len(data) > remaining:
        raise Problem("参考文件读取失败或过大。")
    duration = 0
    if field == "videos":
        if data[4:8] != b"ftyp" or path.suffix.lower() not in {".mp4", ".mov"}:
            raise Problem("参考视频需要 MP4 或 MOV。")
        import cv2

        reader = cv2.VideoCapture(str(path), cv2.CAP_FFMPEG)
        try:
            fps = reader.get(cv2.CAP_PROP_FPS)
            if not reader.isOpened() or fps <= 0 or not reader.grab():
                raise Problem("参考视频无法解码。")
            duration = reader.get(cv2.CAP_PROP_FRAME_COUNT) / fps
        finally:
            reader.release()
        ext, mime = ("mov", "video/quicktime") if path.suffix.lower() == ".mov" else ("mp4", "video/mp4")
    elif field == "audios":
        from mutagen import MutagenError
        from mutagen.mp3 import MP3
        from mutagen.wave import WAVE

        if data.startswith(b"RIFF") and data[8:12] == b"WAVE":
            ext, mime, codec = "wav", "audio/wav", WAVE
        elif data.startswith(b"ID3") or (len(data) > 1 and data[0] == 255 and data[1] & 224 == 224):
            ext, mime, codec = "mp3", "audio/mpeg", MP3
        else:
            raise Problem("参考音频需要 WAV 或 MP3。")
        try:
            duration = codec(BytesIO(data)).info.length
        except (MutagenError, ValueError, OSError):
            raise Problem("参考音频无法解码。") from None
    else:
        ext, mime = image_format(BytesIO(data))
    if field in {"videos", "audios"} and (not math.isfinite(duration) or duration <= 0):
        raise Problem(f"无法确定参考{LABELS[field]}时长。")
    return ext, mime, data, duration


def attach_media(body, profile, groups, *, image=False):
    """Keep independent host numbering. Do not silently turn a frame into a generic reference."""
    files = []
    remaining = 64 * MIB
    for field, items in groups.items():
        values = []
        total = 0
        for index, item in enumerate(items, 1):
            if isinstance(item, str) and item.startswith("https://"):
                values.append(public_url(item))
                continue
            method = profile["local"].get(field)
            if not method:
                raise Problem(f"此模型不支持直接上传本地{LABELS[field]}，请选择标注支持该素材的模型。")
            ext, mime, data, duration = _local_media(field, item, remaining)
            total += duration
            cap = profile["totalSeconds"].get(field)
            if cap and total > cap + 1e-6:
                raise Problem(f"参考{LABELS[field]}合计时长超过模型上限 {cap} 秒。")
            if len(data) > profile["fileLimits"].get(field, remaining):
                raise Problem(f"第 {index} 个{LABELS[field]}超过模型的单文件大小限制。")
            remaining -= len(data)
            if method == "data":
                values.append(f"data:{mime};base64," + b64encode(data).decode("ascii"))
            else:
                upload = "files[]" if method == "files" else field
                if image:
                    upload = "image[]" if len(items) > 1 else "image"
                files.append((upload, (f"{field}-{index}.{ext}", data, mime)))
        if values:
            if files or len(values) != len(items):
                raise Problem("不能在一次上传中混用链接和本地文件。")
            if field in ("first_frame", "last_frame"):
                body[field] = values[0]
            else:
                body[field] = values
    if files and any(field in body for field in groups):
        raise Problem("不能在一次上传中混用链接和本地文件。")
    return files
