"""Offline integration tests against the actual ZIPs, with only HTTP and credential entry stubbed."""

import base64
import importlib.util
import io
import json
import sys
import tempfile
import unittest
import uuid
import wave
import zipfile
from pathlib import Path
from unittest.mock import patch
from urllib.parse import urlsplit

import cv2
import numpy as np
import requests
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import build

KEY = "sk-fake-for-offline-tests"
SPECS = [
    {
        "resolution": "720p",
        "preferred": True,
        "controls": {"minSeconds": 4, "maxSeconds": 15, "aspectRatios": ["16:9", "9:16"]},
        "combinations": [{"maxima": [9, 3, 3], "minima": [0, 0, 0], "total": 12}],
    }
]
CATALOG = [
    {"model_name": "gpt-image-2", "supported_endpoint_types": ["image-generation"]},
    {
        "model_name": "ac-seedream-5-0-lite",
        "supported_endpoint_types": ["image-generation"],
        "description": "aspect_ratio：可选 16:9 / 9:16；images：也支持 multipart 文件上传",
        "image_specs": [{"resolution": "2K", "maxImages": 2}],
    },
    {
        "model_name": "sd25-full-per-video",
        "supported_endpoint_types": ["openai-video"],
        "video_specs": SPECS,
        "description": "audios：参考音频，合计最长 30 秒；videos：参考视频，合计最长 30 秒",
    },
    {
        "model_name": "doubao-seedance-2-0-260128",
        "supported_endpoint_types": ["ark-video", "openai-video"],
        "video_specs": SPECS,
    },
    {"model_name": "remote-only", "supported_endpoint_types": ["openai-video"], "video_specs": SPECS},
    {
        "model_name": "md-seedance-2-0-900-720p",
        "supported_endpoint_types": ["openai-video"],
        "description": "duration：可选 5 / 10 / 15 秒；aspect_ratio：可选 16:9 / 9:16；images：也支持 Base64 data URL",
        "video_specs": [{**SPECS[0], "controls": {}}],
    },
    {"model_name": "blocked", "supported_endpoint_types": ["image-generation"]},
    {"model_name": "chat", "supported_endpoint_types": ["openai"]},
]


def png(color):
    stream = io.BytesIO()
    Image.new("RGBA", (32, 24), color).save(stream, "PNG")
    return stream.getvalue()


def response(body, status=200, **headers):
    reply = requests.Response()
    reply.status_code = status
    reply._content = body if isinstance(body, bytes) else json.dumps(body).encode()
    reply._content_consumed = True
    reply.headers.update(headers)
    return reply


def unpack(kind, root):
    with zipfile.ZipFile(build.build(kind)) as package:
        package.extractall(root)
    path = root / ("stolas_ai_" + kind) / "main.py"
    spec = importlib.util.spec_from_file_location(kind + "_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class BundleTest(unittest.TestCase):
    def test_published_bundle_installs_both_standalone_plugins_and_guide(self):
        manifest = json.loads((build.WEB / "src/features/typetale/release.json").read_text("utf-8"))
        bundle = build.build_bundle()
        self.assertEqual(manifest["version"], build.VERSION)
        self.assertEqual(manifest["fileName"], bundle.name)
        expected = {"安装与使用.md": (ROOT / "安装与使用.md").read_text("utf-8").encode()}
        for kind in ("image", "video"):
            with zipfile.ZipFile(build.build(kind)) as single:
                for name in single.namelist():
                    expected[f"{kind}_plugins/{name}"] = single.read(name)

        for path in (bundle, build.WEB / "public/stolas/typetale" / manifest["fileName"]):
            with self.subTest(path=path), zipfile.ZipFile(path) as package:
                self.assertCountEqual(package.namelist(), expected)
                self.assertIn("image_plugins/stolas_ai_image/main.py", package.namelist())
                self.assertIn("video_plugins/stolas_ai_video/main.py", package.namelist())
                for name, content in expected.items():
                    self.assertEqual(package.read(name), content, name)


class PluginTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        root = Path(tmp.name)
        cls.image = unpack("image", root)
        cls.video = unpack("video", root)
        clip = root / "clip.mp4"
        writer = cv2.VideoWriter(str(clip), cv2.VideoWriter_fourcc(*"mp4v"), 4, (64, 64))
        writer.write(np.full((64, 64, 3), 120, dtype=np.uint8))
        writer.release()
        cls.mp4 = clip.read_bytes()

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.calls, self.responses, self.progress = [], [], []
        self.auth_status = 200
        self.catalog = list(CATALOG)
        self.first, self.second = self.root / "a.png", self.root / "b.png"
        self.first.write_bytes(png("red"))
        self.second.write_bytes(png("blue"))
        self.expected = self.root / "0007_scene_2_3"
        for module in (self.image, self.video):
            module._plugin.folder = self.root / module.get_info()["type"]
            module._plugin._catalog = None
            self.enterContext(patch.object(module._runtime.credentials, "read", return_value=KEY))
        self.enterContext(patch.object(requests.Session, "send", side_effect=self.http))

    def http(self, request, **kwargs):
        self.assertFalse(kwargs["allow_redirects"])
        self.assertTrue(kwargs.get("verify", True))
        self.assertEqual(urlsplit(request.url).scheme, "https")
        self.calls.append(request)
        if request.url == "https://stolas.cc/api/pricing":
            self.assertNotIn("Authorization", request.headers)
            return response({"data": self.catalog})
        if request.url.startswith("https://stolas.cc/v1/"):
            self.assertEqual(request.headers["Authorization"], "Bearer " + KEY)
        else:
            self.assertNotIn("Authorization", request.headers)
        if request.url == "https://stolas.cc/v1/models":
            return response(
                {"data": [{"id": m["model_name"]} for m in self.catalog if m["model_name"] != "blocked"]},
                self.auth_status,
            )
        reply = self.responses.pop(0)
        if isinstance(reply, Exception):
            raise reply
        return reply

    def context(self, module, model=None, **overrides):
        video = module is self.video
        params = module.get_params()
        params.update(
            account_tag=module._runtime.credentials.account(KEY),
            model=model or ("sd25-full-per-video" if video else "gpt-image-2"),
            resolution="720p" if video else "1K",
            aspect_ratio="16:9",
        )
        params.update(overrides)
        return {
            "project_path": str(self.root),
            "prompt": "灯塔",
            "unique_name": "scene",
            "viewer_index": 7,
            "generation_round": 2,
            "output_position": [3],
            "is_video": video,
            "scene_duration": 4.3,
            "plugin_params": params,
            "progress_callback": lambda *args: self.progress.append(args),
        }

    def posts(self):
        return [req for req in self.calls if req.method == "POST"]

    def test_catalog_intersects_permissions_and_filters_protocols(self):
        image = self.image.handle_action("refresh")
        video = self.video.handle_action("refresh")
        self.assertTrue(image["ok"] and video["ok"])
        self.assertEqual([row["id"] for row in image["models"]], ["gpt-image-2", "ac-seedream-5-0-lite"])
        self.assertEqual(video["models"][-1]["options"][0]["seconds"], [5, 10, 15])
        self.assertNotIn(KEY, str([image, video, self.video.get_params()]))

    def test_key_rejection_keeps_previous_key_and_masks_diagnostics(self):
        self.auth_status = 401
        cred = self.image._runtime.credentials
        with patch.object(cred, "prompt", return_value=KEY), patch.object(cred, "save") as save:
            reply = self.image.handle_action("connect")
            self.assertFalse(reply["ok"])
            self.assertIn("401", reply["error"])
            self.assertNotIn(KEY, str(reply))
            save.assert_not_called()
        with patch.object(cred, "forget") as forget:
            self.assertFalse(self.image.handle_action("disconnect")["ok"])
            forget.assert_not_called()
        result = self.image.handle_action("refresh")
        self.assertTrue(result["has_credential"])
        self.assertFalse(result["ok"])
        self.assertNotIn(KEY, str(result))

    def test_fixed_output_drivers_and_url_only_inputs(self):
        fixed = {
            "model_name": "jw-seedance-2-5-full",
            "description": "resolution：可选 720p / 1080p，默认 720p",
            "supported_endpoint_types": ["openai-video"],
            "video_specs": SPECS + [{**SPECS[0], "resolution": "1080p"}],
        }
        self.catalog.append(fixed)
        models = {row["id"]: row for row in self.video.handle_action("refresh")["models"]}
        self.assertFalse(models["md-seedance-2-0-900-720p"]["local"])
        self.assertEqual([r["value"] for r in models[fixed["model_name"]]["options"]], ["720p"])
        self.responses = [response({"id": "fixed"}), response({"status": "completed"}), response(self.mp4)]
        self.video.generate(self.context(self.video, model=fixed["model_name"]))
        body = json.loads(self.posts()[0].body)
        self.assertNotIn("resolution", body)
        self.assertEqual(body["duration"], 5)

    def test_image_control_limits_follow_both_catalog_and_driver(self):
        self.catalog.append(
            {
                "model_name": "tinysnow-banana-3-1",
                "supported_endpoint_types": ["image-generation"],
                "description": "aspect_ratio：可选 1:1 / 21:9 / 16:9",
                "image_specs": [{"resolution": "512"}, {"resolution": "1K"}],
            }
        )
        options = self.image.handle_action("refresh")["models"][-1]["options"]
        self.assertEqual([(row["value"], row["ratios"]) for row in options], [("1K", ["1:1", "16:9"])])

    def test_same_shot_allows_image_and_video_with_partial_snapshots(self):
        still = self.context(self.image, resolution="4K", aspect_ratio="9:16")
        video = self.context(self.video)
        for context in (still, video):
            for name in ("timeout", "poll_interval", "max_poll_attempts"):
                del context["plugin_params"][name]
        self.responses = [
            response({"data": [{"b64_json": base64.b64encode(png("blue")).decode()}]}),
            response({"id": "task_still"}),
            response({"status": "completed"}),
            response(self.mp4),
        ]
        image_path = self.image.generate(still)[0]
        self.assertEqual(json.loads(self.posts()[0].body)["size"], "2160x3840")
        video["reference_images"] = {0: image_path}
        movie_path = self.video.generate(video)[0]
        self.assertEqual(Path(movie_path).stem, Path(image_path).stem)
        self.assertEqual(Path(image_path).read_bytes(), png("blue"))
        self.assertEqual(Path(movie_path).read_bytes(), self.mp4)

    def test_expired_or_switched_key_and_invalid_input_block_submission(self):
        self.auth_status = 401
        with self.assertRaisesRegex(RuntimeError, "已过期"):
            self.video.generate(self.context(self.video))
        self.auth_status = 200
        with self.assertRaisesRegex(RuntimeError, "密钥已切换"):
            self.video.generate(self.context(self.video, account_tag="other"))
        self.assertEqual(self.posts(), [])

    def test_image_save_and_single_submit(self):
        self.responses = [
            response(
                {
                    "data": [
                        {"revised_prompt": "text"},
                        {"url": "https://unused.invalid/file"},
                        {"b64_json": base64.b64encode(png("red")).decode()},
                    ]
                }
            )
        ]
        context = self.context(self.image, quality="high")
        self.assertEqual(self.image.generate(context), [str(self.expected.with_suffix(".png"))])
        self.assertEqual(self.expected.with_suffix(".png").read_bytes(), png("red"))
        self.assertEqual(self.progress[-1][-1], 100)
        with self.assertRaisesRegex(RuntimeError, "已有生成结果"):
            self.image.generate(context)
        self.assertEqual(len(self.posts()), 1)
        self.assertEqual(self.posts()[0].url, "https://stolas.cc/v1/images/generations")
        self.assertEqual(
            json.loads(self.posts()[0].body),
            {
                "model": "gpt-image-2",
                "prompt": "灯塔",
                "size": "1536x864",
                "quality": "high",
                "n": 1,
            },
        )

    def test_multipart_edit_preserves_numbering(self):
        context = self.context(self.image, "ac-seedream-5-0-lite", resolution="2K")
        context["reference_images"] = {"1": str(self.second), "0": str(self.first)}
        self.responses = [response({"data": {"b64_json": base64.b64encode(png("blue")).decode()}})]
        self.image.generate(context)
        request = self.posts()[0]
        self.assertTrue(request.url.endswith("/images/edits"))
        self.assertEqual(request.body.count(b'name="image[]"'), 2)
        self.assertLess(request.body.index(png("red")), request.body.index(png("blue")))
        self.assertNotIn(str(self.root).encode(), request.body)
        self.assertIn(b'name="resolution"\r\n\r\n2K', request.body)

    def test_async_image_public_download_never_receives_key(self):
        self.responses = [
            response({"id": "task_one", "status": "queued"}, 202),
            response({"status": "completed", "data": [{"url": "https://file.example/show?access=signed"}]}),
            response(png("red")),
        ]
        with patch("socket.getaddrinfo", return_value=[(0, 0, 0, "", ("8.8.8.8", 443))]):
            self.image.generate(self.context(self.image, image_mode="async"))
        self.assertTrue(self.posts()[0].url.endswith("/images/tasks"))
        self.assertEqual(self.calls[-1].url, "https://file.example/show?access=signed")
        self.assertNotIn("Authorization", self.calls[-1].headers)

    def test_video_resume_and_verified_redirect(self):
        context = self.context(self.video, max_poll_attempts=1)
        context["reference_images"] = {0: str(self.first)}
        self.responses = [
            response({"id": "task_v", "status": "queued"}),
            response({"id": "task_v", "status": "in_progress", "progress": "45%"}),
        ]
        with self.assertRaisesRegex(RuntimeError, "已保留编号"):
            self.video.generate(context)
        self.assertIn(("生成中", 45), self.progress)
        self.assertIn(b'name="files[]"', self.posts()[0].body)
        self.assertIn(b'name="duration"\r\n\r\n5', self.posts()[0].body)
        record = next(self.root.glob("video/*/*.json")).read_text("utf-8")
        for value in ("灯塔", KEY, str(self.first)):
            self.assertNotIn(value, record)
        self.responses = [
            response({"id": "task_v", "status": "completed"}),
            response(b"", 302, Location="https://file.example/clip"),
            response(self.mp4),
        ]
        with patch("socket.getaddrinfo", return_value=[(0, 0, 0, "", ("8.8.8.8", 443))]):
            self.assertEqual(self.video.generate(context), [str(self.expected.with_suffix(".mp4"))])
        self.assertEqual(len(self.posts()), 1)
        self.assertEqual(self.calls[-2].url, "https://stolas.cc/v1/videos/task_v/content")
        self.assertEqual(self.calls[-1].url, "https://file.example/clip")
        self.assertFalse(self.video.handle_action("pending")["pending"])

    def test_frame_roles_and_one_click_recovery(self):
        context = self.context(self.video, "doubao-seedance-2-0-260128", duration="8")
        context.update(first_frame_path=str(self.first), end_frame_path=str(self.second))
        self.responses = [
            response({"id": "task_frames"}),
            response({"status": "completed"}),
            response(png("red")),
        ]
        with self.assertRaisesRegex(RuntimeError, "视频"):
            self.video.generate(context)
        self.assertFalse(list(self.root.glob("*.part")))
        self.assertFalse(self.expected.with_suffix(".mp4").exists())
        body = json.loads(self.posts()[0].body)
        frames = body["metadata"]["content"]
        self.assertEqual([entry["role"] for entry in frames], ["first_frame", "last_frame"])
        self.assertEqual(
            [base64.b64decode(entry["image_url"]["url"].split(",")[1]) for entry in frames],
            [png("red"), png("blue")],
        )
        self.responses = [response({"status": "completed"}), response(self.mp4)]
        pending = self.video.handle_action("pending")["pending"]
        recovered = self.video.handle_action("recover", {"slot": pending[0]["slot"]})
        self.assertTrue(recovered["ok"], recovered)
        self.assertFalse(recovered["pending"])
        self.assertEqual(self.expected.with_suffix(".mp4").read_bytes(), self.mp4)
        self.assertEqual(len(self.posts()), 1)

    def test_mixed_local_references_and_audio_duration_cap(self):
        audio = self.root / "参考音频.wav"
        with wave.open(str(audio), "wb") as stream:
            stream.setparams((1, 1, 8000, 0, "NONE", ""))
            stream.writeframes(b"\x80" * (8000 * 16))
        clip = self.root / "参考视频.mp4"
        clip.write_bytes(self.mp4)
        context = self.context(self.video)
        context.update(
            reference_images={0: str(self.first)},
            reference_videos={0: str(clip)},
            reference_audios={0: str(audio), 1: str(audio)},
        )
        with self.assertRaisesRegex(RuntimeError, "超过模型上限 30 秒"):
            self.video.generate(context)
        self.assertFalse(self.posts())
        del context["reference_audios"][1]
        self.responses = [response({"id": "media"}), response({"status": "completed"}), response(self.mp4)]
        self.video.generate(context)
        payload = self.posts()[0].body
        self.assertEqual(payload.count(b'name="files[]"'), 3)
        self.assertLess(payload.index(png("red")), payload.index(self.mp4))
        self.assertLess(payload.index(self.mp4), payload.index(audio.read_bytes()))

    def test_failed_task_is_terminal(self):
        self.responses = [
            response({"id": "task_bad"}),
            response({"status": "failed", "error": {"message": KEY}}),
        ]
        with self.assertRaisesRegex(RuntimeError, "任务失败") as failure:
            self.video.generate(self.context(self.video))
        self.assertNotIn(KEY, str(failure.exception))
        self.assertFalse(self.video.handle_action("pending")["pending"])
        self.assertFalse(list(self.root.glob("*.mp4")))

    def test_ambiguous_submission_never_auto_replays(self):
        self.responses = [requests.Timeout("secret:" + KEY)]
        context = self.context(self.image)
        for _ in range(2):
            with self.assertRaisesRegex(RuntimeError, "未确认|待确认") as failure:
                self.image.generate(context)
            self.assertNotIn(KEY, str(failure.exception))
        self.assertEqual(len(self.posts()), 1)
        item = self.image.handle_action("pending")["pending"][0]
        self.assertFalse(self.image.handle_action("discard", item)["ok"])
        self.assertTrue(self.image.handle_action("discard", {"slot": item["slot"], "confirm": True})["ok"])

    def test_concurrent_click_on_same_slot_cannot_submit_twice(self):
        context = self.context(self.image)
        self.responses = [response({"data": [{"b64_json": base64.b64encode(png("blue")).decode()}]})]

        def during_request(req, **kwargs):
            if req.method == "POST":
                with self.assertRaisesRegex(RuntimeError, "正在执行"):
                    self.image.generate(context)
            return self.http(req, **kwargs)

        with patch.object(requests.Session, "send", side_effect=during_request):
            self.image.generate(context)
        self.assertEqual(len(self.posts()), 1)
        self.assertEqual(self.expected.with_suffix(".png").read_bytes(), png("blue"))

    def test_invalid_media_and_parameters_stop_before_post(self):
        for module, params, inputs in [
            (self.video, {"duration": 3601}, {}),
            (self.video, {"model": "md-seedance-2-0-900-720p", "duration": "7"}, {}),
            (self.video, {"model": "remote-only"}, {"reference_images": {0: str(self.first)}}),
            (self.video, {}, {"end_frame_path": str(self.first)}),
            (self.image, {}, {"output_position": [0, 1]}),
            (self.image, {"quality": "invalid"}, {}),
            (self.image, {"resolution": "100K"}, {}),
            (self.image, {"account_tag": "changed"}, {}),
            (self.image, {}, {"unique_name": "../escape"}),
            (
                self.image,
                {},
                {"reference_images": {0: str(self.first)}, "model_family": {"limits": {"images": 0}}},
            ),
            (self.image, {}, {"reference_images": {0: "https://127.0.0.1/sample"}}),
        ]:
            with (
                self.subTest(params=params, inputs=inputs),
                self.assertRaisesRegex(RuntimeError, "^PLUGIN_ERROR:::"),
            ):
                module.generate({**self.context(module, **params), **inputs})
        self.assertEqual(self.posts(), [])

    def test_download_downgrade_and_bad_image_never_publish(self):
        for image in ({"url": "http://file.example/private"}, {"b64_json": "bm90IGltYWdl"}):
            context = self.context(self.image)
            context["unique_name"] = "test_" + str(len(self.calls))
            self.responses = [response({"data": [image]})]
            with self.assertRaisesRegex(RuntimeError, "HTTPS|图片无效"):
                self.image.generate(context)
        self.assertFalse(list(self.root.glob("*.part")))
        self.assertFalse(list(self.root.glob("0007_*")))


@unittest.skipUnless(sys.platform == "win32", "Windows credential service")
class WindowsVaultTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        tmp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(tmp.cleanup)
        cls.cred = unpack("image", Path(tmp.name))._runtime.credentials

    def test_cancel_or_invalid_input_does_not_save(self):
        cred = self.cred
        with patch.object(cred.ctypes, "WinDLL") as dll, patch.object(cred, "save") as save:
            show = dll.return_value.CredUIPromptForCredentialsW
            show.return_value = 1223
            with self.assertRaisesRegex(cred.Problem, "已取消"):
                cred.prompt()
            show.return_value = 0
            with self.assertRaisesRegex(cred.Problem, "API Key"):
                cred.prompt()
            save.assert_not_called()

    def test_windows_vault_round_trip_with_isolated_target(self):
        cred = self.cred
        with patch.object(cred, "TARGET", "Stolas/TypeTale/Test/" + uuid.uuid4().hex):
            self.assertEqual(cred.read(), "")
            try:
                cred.save(KEY)
                self.assertEqual(cred.read(), KEY)
            finally:
                cred.forget()
            self.assertEqual(cred.read(), "")


if __name__ == "__main__":
    unittest.main()
