from base64 import b64decode
from binascii import Error as Base64Error

from .catalog import SIZES
from .client import MIB, Problem
from .media import attach_media, image_format, references

QUERY = "/v1/images/tasks"
EXTENSIONS = ("png", "jpg", "jpeg", "webp")


def request(context, params, profile, option, body):
    if params["image_mode"] not in {"async", "sync"}:
        raise Problem("请重新选择文生图方式。")
    media = references(context)
    if set(media) - {"images"}:
        raise Problem("图片生成仅支持参考图，请移除音频或视频引用。")
    count = len(media.get("images", []))
    cap = option.get("maxImages")
    if count < option["minImages"] or (cap is not None and count > cap):
        raise Problem("参考图数量不符合当前模型和分辨率要求。")
    quality = params["quality"]
    if quality != "default":
        if quality not in profile["quality"]:
            raise Problem("此模型不支持所选质量，请切换为模型默认。")
        body["quality"] = quality
    resolution, ratio = option["value"], params["aspect_ratio"]
    if profile["gpt"]:
        body["size"] = SIZES[resolution][ratio or "1:1"]
    else:
        if resolution and not option["fixedOutput"]:
            body[option["sizeField"]] = resolution
        if ratio:
            body["aspect_ratio"] = ratio
    body["n"] = 1
    files = attach_media(body, profile, media, image=True)
    if count:
        return "/v1/images/edits", files
    if params["image_mode"] == "async":
        return QUERY, None
    return "/v1/images/generations", None


def write_result(client, result, stream, timeout):
    data = result.get("data")
    if isinstance(data, dict):
        data = [data]
    if not isinstance(data, list):
        raise Problem("主站没有返回图片。")
    entries = [d for d in data if isinstance(d, dict)]
    inline = next((d["b64_json"] for d in entries if d.get("b64_json")), "")
    link = next((d["url"] for d in entries if d.get("url")), "")
    if isinstance(link, str) and link.startswith("data:image/") and not inline:
        inline = link
    if isinstance(inline, str) and inline:
        try:
            raw = b64decode(inline.split(",", 1)[-1], validate=True)
        except (Base64Error, ValueError):
            raise Problem("图片编码无效。") from None
        if len(raw) > 64 * MIB:
            raise Problem("图片超过 64 MiB。")
        stream.write(raw)
    elif link:
        client.download(link, stream, limit=64 * MIB, timeout=timeout)
    else:
        raise Problem("结果中没有可用的图片内容。")
    stream.flush()
    stream.seek(0)
    return image_format(stream)[0]
