"""TypeTale generation plugin boundary."""

import json
import os
import threading
import time
from pathlib import Path

from . import credentials
from .catalog import profiles
from .client import Client, Problem
from .jobs import Jobs
from .media import output_base


class Plugin:
    def __init__(self, kind, root):
        self.kind = kind
        self.root = root
        if kind == "image":
            from . import image as medium
        else:
            from . import video as medium
        self.medium = medium
        self.folder = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "Stolas" / "TypeTale" / kind
        self._catalog_lock = threading.Lock()
        self._catalog = None

    def defaults(self):
        defaults = {
            "model": "",
            "model_family": "",
            "account_tag": "",
            "resolution": "",
            "aspect_ratio": "",
            "poll_interval": 5,
            "max_poll_attempts": 360,
            "timeout": 900 if self.kind == "image" else 1800,
            "language": "zh",
        }
        if self.kind == "image":
            defaults.update(quality="default", image_mode="sync")
        else:
            defaults.update(duration="scene")
        return defaults

    def params(self):
        defaults = self.defaults()
        # The embedded build resolves user_resources relative to its own runtime.
        # The host merges its current config again when taking a task snapshot.
        path = self.root / "config.json"
        if path.is_file():
            stored = json.loads(path.read_text("utf-8-sig"))
            defaults.update({k: stored[k] for k in defaults if k in stored})
        return defaults

    def catalog(self, client, tag, refresh=False):
        with self._catalog_lock:
            if self._catalog and not refresh:
                old_tag, expiry, models = self._catalog
                if tag == old_tag and time.monotonic() < expiry:
                    return models
            available = client.api("/v1/models").get("data")
            pricing = client.api("/api/pricing").get("data")
            models = profiles(self.kind, available, pricing)
            self._catalog = (tag, time.monotonic() + 300, models)
            return models

    def action(self, action, data):
        saved_key = False
        try:
            if action == "disconnect":
                if data.get("confirm") is not True:
                    raise Problem("请确认清除两款插件共用的本机凭据。")
                credentials.forget()
                self._catalog = None
                return {"ok": True, "connected": False}
            if action not in {"connect", "refresh", "pending", "recover", "discard"}:
                raise Problem("不支持此操作。")
            key = credentials.prompt() if action == "connect" else credentials.read()
            saved_key = action != "connect" and bool(key)
            if not key:
                return {"ok": True, "connected": False}
            tag = credentials.account(key)
            client = Client(key)
            jobs = Jobs(self.folder / tag, self.medium)
            try:
                result = {"ok": True, "connected": True, "account_tag": tag}
                if action in {"connect", "refresh"}:
                    models = self.catalog(client, tag, refresh=True)
                    if action == "connect":
                        credentials.save(key)
                    result["models"] = list(models.values())
                if action in {"recover", "discard"}:
                    if action == "discard" and data.get("confirm") is not True:
                        raise Problem("请确认移除本地任务记录。")
                    result["message"] = jobs.recover(client, data.get("slot", ""), action == "discard")
                result["pending"] = jobs.pending()
                return result
            finally:
                client.close()
        except Problem as exc:
            return {"ok": False, "error": str(exc), "has_credential": saved_key}
        except Exception:  # noqa: BLE001 - the SDK must never receive raw exception details
            return {"ok": False, "error": "操作失败，请检查 Windows 凭据管理器、网络和本地文件权限。"}

    def generate(self, context):
        base = output_base(context)
        if context.get("is_video", self.kind == "video") != (self.kind == "video"):
            raise Problem("图片和视频插件的任务类型不匹配。")
        snapshot = context.get("plugin_params")
        params = (self.defaults() | snapshot) if snapshot else self.params()
        if not params.get("model"):
            raise Problem("请在 Stolas AI 插件中连接主站并选择模型。")
        key = credentials.read()
        if not key:
            raise Problem("请先连接 Stolas 主站。")
        tag = credentials.account(key)
        if params.get("account_tag") != tag:
            raise Problem("主站密钥已切换，请刷新并重新选择模型，避免使用错误的账户。")
        prompt = str(context.get("prompt") or "").strip()
        if not prompt:
            raise Problem("请先填写分镜提示词。")
        negative = str(context.get("negative_prompt") or "").strip()
        if negative:
            prompt += "\n避免出现：" + negative
        notify = context.get("progress_callback") or (lambda *_: None)
        notify("正在检查模型与素材", 1)
        client = Client(key)
        try:
            model = self.catalog(client, tag).get(params["model"])
            if not model:
                raise Problem("所选模型不在该令牌的可用列表中，请刷新模型。")
            if model["promptLimit"] and len(prompt) > model["promptLimit"]:
                raise Problem(f"当前模型提示词上限为 {model['promptLimit']} 个字符，含负面提示词。")
            option = next((row for row in model["options"] if row["value"] == params["resolution"]), None)
            if not option or (params["aspect_ratio"] and params["aspect_ratio"] not in option["ratios"]):
                raise Problem("模型规格已变化，请刷新并重新选择分辨率和比例。")
            body = {"model": model["id"], "prompt": prompt}
            path, files = self.medium.request(context, params, model, option, body)
            jobs = Jobs(self.folder / tag, self.medium)
            return jobs.run(client, base, params, (path, body, files), notify)
        finally:
            client.close()
