"""Turn the main site's model catalog into controls and request validation rules."""

import re

from .client import Problem

# Match the gateway's imageSizesByRatio mapping for models using an OpenAI pixel size.
SIZES = {
    "1K": {
        "1:1": "1024x1024",
        "4:3": "1280x960",
        "3:4": "960x1280",
        "16:9": "1536x864",
        "9:16": "864x1536",
        "3:1": "1536x512",
        "1:3": "512x1536",
    },
    "2K": {
        "1:1": "2048x2048",
        "4:3": "1600x1200",
        "3:4": "1200x1600",
        "16:9": "2560x1440",
        "9:16": "1440x2560",
        "3:1": "3072x1024",
        "1:3": "1024x3072",
    },
    "4K": {
        "1:1": "3072x3072",
        "4:3": "2560x1920",
        "3:4": "1920x2560",
        "16:9": "3840x2160",
        "9:16": "2160x3840",
        "3:1": "4608x1536",
        "1:3": "1536x4608",
    },
}
RATIO = r"\b(?:\d{1,2}:\d{1,2}|adaptive|auto)\b"
QUALITIES = ["auto", "low", "medium", "high"]

# Some catalog entries have newer settings than the default LecAPI driver. Its
# fixed-output models reject an explicit resolution. Only use their declared
# default, never retry a paid POST with a different set of fields.
FIXED_OUTPUTS = {
    "nw-nano-banana-2-1": "1K",
    "hn-minimax-h3-max": "768p",
    "zy-muse": "720p",
    "mj-seedance-2-5-bd-720p": "720p",
    "mm-seedance-2-5-full": "720p",
    "vp-seedance-2-5-301010-49": "720p",
    "jw-seedance-2-5-full": "720p",
    "tk-magi-2-official": "1080p",
    "vr-seedance-2-5": "720p",
}
RESOLUTION_OPTIONS = {"tinysnow-banana-3-1": ("1K", "2K", "4K"), "ll-seedance-2-5": ("480p", "720p")}
URL_ONLY = {"md-seedance-2-0-900-720p", "haya-seedance-2-5-m"}
STANDARD_RATIOS_ONLY = {
    "tinysnow-banana-3",
    "tinysnow-banana-3-1",
    "nw-image-2",
    "nw-image-2-5",
    "nw-image-2-6",
}


def _seconds(controls, note):
    # Some main-site offers publish a discrete list in the parameter notes only.
    choices = re.search(r"可选\s*(\d+(?:\s*/\s*\d+)*)\s*秒", note)
    bounds = re.search(r"(\d+)\s*[–—~-]\s*(\d+)\s*秒", note)
    if choices:
        seconds = [int(s) for s in choices[1].split("/")]
    else:
        low = controls.get("minSeconds") or (int(bounds[1]) if bounds else 0)
        high = controls.get("maxSeconds") or (int(bounds[2]) if bounds else 0)
        if not (1 <= low <= high <= 3600):
            return []
        seconds = list(range(low, high + 1))
    return [s for s in seconds if 1 <= s <= 3600]


def _profile(kind, model, endpoints):
    name = model["model_name"]
    description = model.get("description") or ""
    notes = dict(re.findall(r"(?:^|[；;]\s*)([a-z_]+)[：:]\s*([^；;]+)", description))
    rows = model.get(kind + "_specs") or []
    options = []
    if name == "ap-minimax-h3":  # the default driver cannot enforce the requested duration
        return None
    fixed = FIXED_OUTPUTS.get(name)
    if fixed and "resolution" in notes and not re.search(r"默认\s*" + fixed + r"\b", notes["resolution"]):
        return None
    gpt = kind == "image" and name.startswith("gpt-image-2")
    ark = kind == "video" and "ark-video" in endpoints
    file_pool = kind == "video" and bool(re.match(r"^sd(?:2|25)-.+-per-video(?:-|$)", name))
    if gpt and not rows:
        rows = [{"resolution": size, "maxImages": 16} for size in SIZES]
    for row in rows:
        if row.get("requiresSourceTask") or row.get("action"):
            continue
        resolution = row.get("resolution", row.get("imageSize", ""))
        if fixed and resolution != fixed:
            continue
        if name in RESOLUTION_OPTIONS and resolution not in RESOLUTION_OPTIONS[name]:
            continue
        controls = row.get("controls") or {}
        ratios = controls.get("aspectRatios") or list(
            dict.fromkeys(re.findall(RATIO, notes.get("aspect_ratio", "")))
        )
        if name in STANDARD_RATIOS_ONLY:
            ratios = [r for r in ratios if r in {"1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"}]
            if not ratios:
                continue
        option = {
            "value": resolution,
            "ratios": ratios,
            "preferred": bool(row.get("preferred")),
            "fixedOutput": bool(fixed),
        }
        if kind == "image":
            option.update(
                minImages=row.get("minImages", 0),
                maxImages=row.get("maxImages"),
                sizeField="image_size" if "imageSize" in row else "resolution",
            )
            if gpt:
                if resolution not in SIZES:
                    continue
                option["ratios"] = list(SIZES[resolution])
        else:
            combinations = [c for c in row.get("combinations", []) if not c.get("requiresSourceTask")]
            seconds = _seconds(controls, notes.get("duration", ""))
            if not combinations or not seconds:
                continue
            option.update(seconds=seconds, combinations=combinations, controls=controls)
        options.append(option)
    if not options:
        return None

    local, file_limits, total_seconds = {}, {}, {}
    for field in ("images", "videos", "audios", "first_frame", "last_frame"):
        note = notes.get(field, "").lower()
        size = re.search(r"每个文件(小于|不超过)\s*(\d+)\s*mib", note)
        if size:
            file_limits[field] = int(size[2]) * 1024 * 1024 - int(size[1] == "小于")
        duration = re.search(r"合计最长\s*(\d+)\s*秒", note)
        if duration:
            total_seconds[field] = int(duration[1])
        if name in URL_ONLY:
            continue
        if file_pool:
            if field in ("images", "videos", "audios"):
                index = ("images", "videos", "audios").index(field)
                if not any(c["maxima"][index] for o in options for c in o["combinations"]):
                    continue
                local[field] = "files"
        elif ark and field in {"images", "first_frame", "last_frame"}:
            local[field] = "data"
        elif (gpt and field == "images") or "multipart" in note:
            local[field] = "multipart"
        elif "base64 data" in note:
            local[field] = "data"

    if kind == "video":
        # Do not advertise an option which requires a remote-only input in a local project.
        inputs = ("images", "videos", "audios")
        options = [
            o
            for o in options
            if any(
                all(not count or inputs[i] in local for i, count in enumerate(c.get("minima", [])))
                for c in o["combinations"]
            )
        ]
    elif "images" not in local:
        options = [o for o in options if not o["minImages"]]
    if not options:
        return None
    prompt_limit = re.search(r"最多\s*(\d+)\s*个字符", notes.get("prompt", ""))
    quality = QUALITIES if gpt else [q for q in QUALITIES if q in notes.get("quality", "")]
    return {
        "id": name,
        "title": model.get("display_name") or name,
        "options": options,
        "quality": quality,
        "local": local,
        "fileLimits": file_limits,
        "totalSeconds": total_seconds,
        "promptLimit": int(prompt_limit[1]) if prompt_limit else (45000 if file_pool else None),
        "audioNeedsVisual": "须搭配图片或视频" in description or (ark and "-2-5-" not in name),
        "frames": ark
        or "first_frame" in notes
        or any(row.get("controls", {}).get("frameInputs") for row in rows),
        "gpt": gpt,
        "ark": ark,
    }


def profiles(kind, available, pricing):
    if not isinstance(available, list) or not isinstance(pricing, list):
        raise Problem("主站模型目录格式无效。")
    endpoint = {"image": "image-generation", "video": "openai-video"}[kind]
    public = {m["model_name"]: m for m in pricing if isinstance(m, dict) and m.get("model_name")}
    result = {}
    for item in available:
        if not isinstance(item, dict) or not isinstance(item.get("id"), str):
            continue
        name = item["id"]
        model = public.get(name, {"model_name": name})
        endpoints = item.get("supported_endpoint_types") or model.get("supported_endpoint_types") or []
        if endpoint not in endpoints:
            continue
        profile = _profile(kind, model, endpoints)
        if profile:
            result[name] = profile
    return result
