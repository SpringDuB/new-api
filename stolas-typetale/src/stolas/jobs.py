"""Single-submit jobs. A durable receipt is written before the paid request."""

import hashlib
import json
import os
import re
import tempfile
import time
from contextlib import contextmanager
from pathlib import Path

from .client import NetworkError, Problem

TASK = re.compile(r"[a-zA-Z0-9_-]{1,180}")
ACTIVE = {"submitted", "queued", "pending", "in_progress", "processing", "running", "not_start"}
COMPLETED = {"completed", "succeeded", "success"}


def number(value, low, high, label):
    if isinstance(value, str) and value.isascii() and value.isdigit() and len(value) <= 6:
        value = int(value)
    if type(value) is not int or not low <= value <= high:
        raise Problem(f"{label}必须是 {low} 到 {high} 之间的整数。")
    return value


def _slot(base):
    return hashlib.sha256(os.path.normcase(str(base)).encode("utf-8")).hexdigest()


def _available(base, extensions):
    if (
        not base.is_absolute()
        or not base.parent.is_dir()
        or not re.fullmatch(r"\d{4,}_[\w-]+_\d+_\d+", base.name)
    ):
        raise Problem("原作品目录不存在或分镜名称无效。")
    for ext in extensions:
        if base.with_suffix("." + ext).exists():
            raise Problem("该槽位已有生成结果，请找回已有文件或选择新轮次。")


class Jobs:
    def __init__(self, folder, medium):
        self.folder = folder
        self.medium = medium

    @contextmanager
    def _locked(self, slot):
        if not re.fullmatch("[a-f0-9]{64}", slot):
            raise Problem("任务编号无效。")
        self.folder.mkdir(parents=True, exist_ok=True)
        path = self.folder / (slot + ".lock")
        temporary = getattr(os, "O_TEMPORARY", 0)  # Windows releases the lock even after a crash
        try:
            lock = os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR | temporary)
        except (FileExistsError, PermissionError):
            raise Problem("这个分镜任务正在执行，请勿重复提交。") from None
        try:
            yield path.with_suffix(".json")
        finally:
            os.close(lock)
            if not temporary:
                path.unlink(missing_ok=True)

    def pending(self):
        items = []
        for receipt in self.folder.glob("*.json"):
            try:
                data = json.loads(receipt.read_text("utf-8"))
                items.append(
                    {
                        "slot": receipt.stem,
                        "task": data["id"],
                        "model": data["model"],
                        "name": Path(data["base"]).name,
                        "created": data["created"],
                    }
                )
            except (OSError, ValueError, KeyError, TypeError):
                continue
        return sorted(items, key=lambda entry: entry["created"], reverse=True)

    def recover(self, client, slot, discard=False):
        with self._locked(slot) as receipt:
            if not receipt.exists():
                raise Problem("记录已更新，请刷新待取回任务。")
            if discard:
                receipt.unlink()
                return "已移除本地记录。主站任务不会取消。"
            record = json.loads(receipt.read_text("utf-8"))
            base = Path(record["base"])
            if _slot(base) != slot or not TASK.fullmatch(record["id"]):
                raise Problem("没有可查询的任务编号，请先核对主站任务记录。")
            _available(base, self.medium.EXTENSIONS)
            result = self._poll(client, receipt, record["id"], lambda *_: None, 30, 1, 1)
            self._publish(client, base, result, 120)
            receipt.unlink()
            return "已保存到原作品目录。请在字字动画使用「找回未记录的生成结果」。"

    def run(self, client, base, params, request, notify):
        endpoint, body, files = request
        timeout = number(params["timeout"], 30, 7200, "超时秒数")
        attempts = number(params["max_poll_attempts"], 1, 3600, "查询次数")
        interval = number(params["poll_interval"], 2, 60, "查询间隔")
        deadline = time.monotonic() + timeout
        fingerprint = hashlib.sha256(json.dumps([endpoint, body], sort_keys=True).encode())
        for field, (name, data, _) in files or []:
            fingerprint.update((field + "/" + name).encode())
            fingerprint.update(hashlib.sha256(data).digest())
        with self._locked(_slot(base)) as receipt:
            _available(base, self.medium.EXTENSIONS)
            if receipt.exists():
                record = json.loads(receipt.read_text("utf-8"))
                if record["request"] != fingerprint.hexdigest() or not record["id"]:
                    raise Problem("该槽位有未确认的任务。请先在插件的「待取回」中核对，避免重复扣费。")
                notify("继续查询原任务", 5)
                result = {}
            else:
                notify("正在提交", 3)
                record = {
                    "base": str(base),
                    "id": "",
                    "model": body["model"],
                    "created": int(time.time()),
                    "request": fingerprint.hexdigest(),
                }
                self._record(receipt, record)
                try:
                    result = client.api(endpoint, body=body, files=files, timeout=timeout)
                except NetworkError as exc:
                    if exc.status in {400, 401, 402, 403, 404, 413, 415, 422, 429}:
                        receipt.unlink()
                        raise
                    raise Problem(f"{exc} 提交结果待确认，请核对主站记录，插件不会自动重发。") from None
                if endpoint == self.medium.QUERY:
                    task_id = result.get("id") or result.get("task_id")
                    if not isinstance(task_id, str) or not TASK.fullmatch(task_id):
                        raise Problem("主站未返回有效任务编号，请核对主站记录后再操作。")
                    record["id"] = task_id
                    self._record(receipt, record)

            if record["id"]:
                result = self._poll(
                    client, receipt, record["id"], notify, deadline - time.monotonic(), attempts, interval
                )
            notify("正在校验并保存", 96)
            path = self._publish(client, base, result, min(180, timeout))
            receipt.unlink()
        notify("已完成", 100)
        return [str(path)]

    @staticmethod
    def _record(receipt, data):
        tmp = receipt.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8") as stream:
            json.dump(data, stream, ensure_ascii=False)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(tmp, receipt)

    def _poll(self, client, receipt, task_id, notify, timeout, attempts, interval):
        deadline = time.monotonic() + timeout
        failures = 0
        for index in range(attempts):
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            try:
                result = client.api(self.medium.QUERY + "/" + task_id, timeout=min(remaining, 30))
            except NetworkError as exc:
                failures += 1
                if exc.status not in (0, 429, 500, 502, 503, 504) or failures >= 3 or attempts == 1:
                    raise Problem(f"{exc} 已保留任务 {task_id}，稍后可取回。") from None
                notify("查询中断，稍后继续")
            else:
                failures = 0
                if result.get("id", task_id) != task_id:
                    raise Problem("主站返回了不匹配的任务编号。")
                status = str(result.get("status", "")).lower()
                if status in {"failed", "failure", "cancelled", "canceled", "expired"}:
                    receipt.unlink()
                    raise Problem(f"主站任务失败或已取消，请在任务记录查看原因。任务编号 {task_id}")
                if result.get("error"):
                    raise Problem(f"任务返回错误，暂不下载。任务编号 {task_id}")
                if status in COMPLETED:
                    result["id"] = task_id
                    return result
                if status not in ACTIVE:
                    raise Problem(f"未知的任务状态，已暂停查询。任务编号 {task_id}")
                progress = str(result.get("progress", "")).rstrip("%")
                pct = max(5, min(94, int(progress))) if re.fullmatch(r"\d{1,3}", progress) else None
                notify("生成中" if status in {"running", "in_progress", "processing"} else "排队中", pct)
            if index + 1 < attempts:
                delay = min(interval * (2**failures), 60, deadline - time.monotonic())
                if delay > 0:
                    time.sleep(delay)
        raise Problem(f"任务尚未完成，已保留编号 {task_id}。可在插件中取回，无需重新生成。")

    def _publish(self, client, base, result, timeout):
        with tempfile.NamedTemporaryFile(dir=base.parent, suffix=".part", delete=False) as stream:
            temp = Path(stream.name)
        try:
            with temp.open("w+b") as stream:
                extension = self.medium.write_result(client, result, stream, timeout)
                stream.flush()
                os.fsync(stream.fileno())
            dest = base.with_suffix("." + extension)
            if os.name == "nt":
                temp.rename(dest)  # no overwrite on Windows
            else:
                os.link(temp, dest)
            return dest
        finally:
            temp.unlink(missing_ok=True)
