import math
import re

from .client import MIB, SITE, Problem
from .media import attach_media, references

QUERY = "/v1/videos"
EXTENSIONS = ("mp4", "webm", "mov")


def request(context, params, profile, option, body):
    duration = params["duration"]
    if duration == "scene":
        value = context.get("scene_duration")
        if type(value) not in (int, float) or not 0 < value <= 3600:
            raise Problem("分镜没有有效时长，请在插件中选择固定秒数。")
        duration = math.ceil(value)
    elif isinstance(duration, str) and re.fullmatch(r"[1-9]\d{0,3}", duration):
        duration = int(duration)
    if type(duration) is not int or not 1 <= duration <= 3600 or duration not in option["seconds"]:
        raise Problem("时长超出模型支持范围，请选择允许的固定秒数。")

    body["duration"] = duration
    if not option["fixedOutput"]:
        body["resolution"] = option["value"]
    if params["aspect_ratio"]:
        body["aspect_ratio"] = params["aspect_ratio"]

    media = references(context)
    first, last = context.get("first_frame_path"), context.get("end_frame_path")
    if last and not first:
        raise Problem("使用尾帧时需要同时提供首帧。")
    if first:
        if not profile["frames"]:
            raise Problem("此模型不支持首尾帧，请改用普通参考图或更换模型。")
        if media:
            raise Problem("首尾帧与普通参考素材不能混用，请选择一种输入方式。")
        media["first_frame"] = [first]
        if last:
            media["last_frame"] = [last]

    images = len(media.get("images", ())) + int(bool(first)) + int(bool(last))
    videos, audios = len(media.get("videos", ())), len(media.get("audios", ()))
    counts = [images, videos, audios]
    possible = any(
        sum(counts) <= c["total"]
        and all(c.get("minima", [0, 0, 0])[i] <= n <= c["maxima"][i] for i, n in enumerate(counts))
        for c in option["combinations"]
    )
    if not possible:
        raise Problem(f"当前规格不支持这组参考素材（图片 {images}、视频 {videos}、音频 {audios}）。")
    controls = option["controls"]
    if "maxAudioVideo" in controls and videos + audios > controls["maxAudioVideo"]:
        raise Problem("参考音频与视频合计超过模型上限。")
    if duration < controls.get("fullReferenceMinSeconds", 0) and (
        videos or audios or images > controls.get("shortMaxImages", 0)
    ):
        raise Problem("当前时长不支持这些参考素材，请延长时长或减少素材。")
    if profile["audioNeedsVisual"] and audios and not images + videos:
        raise Problem("此模型使用参考音频时还需图片或视频。")

    files = attach_media(body, profile, media)
    if profile["ark"] and first:
        # The /v1/videos Doubao adapter passes structured frame roles through metadata.content.
        content = []
        for field, role in (("first_frame", "first_frame"), ("last_frame", "last_frame")):
            if field in body:
                content.append({"type": "image_url", "role": role, "image_url": {"url": body.pop(field)}})
        body["metadata"] = {"content": content}
    return QUERY, files


def write_result(client, result, stream, timeout):
    import cv2

    url = SITE + QUERY + "/" + result["id"] + "/content"
    client.download(url, stream, limit=512 * MIB, timeout=timeout, authenticated=True)
    stream.flush()
    stream.seek(0)
    header = stream.read(32)
    if header[4:8] == b"ftyp":
        ext = "mov" if header[8:12] == b"qt  " else "mp4"
    elif header.startswith(b"\x1a\x45\xdf\xa3"):
        ext = "webm"
    else:
        raise Problem("主站返回的文件不是 MP4、MOV 或 WebM 视频。")
    # Restrict probing to a local binary container. A cover image or error page must never
    # become a successful video slot, even when its Content-Type says video/mp4.
    reader = cv2.VideoCapture(str(stream.name), cv2.CAP_FFMPEG)
    try:
        if not reader.isOpened() or not reader.grab():
            raise Problem("生成的视频无法解码，请稍后重新取回。")
    finally:
        reader.release()
    return ext
