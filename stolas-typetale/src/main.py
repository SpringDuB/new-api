"""TypeTale loads main.py by file path. Isolate both plugins without changing sys.path."""

import importlib.util
import json
import sys
from pathlib import Path

_ROOT = Path(__file__).resolve().parent
_INFO = json.loads((_ROOT / "info.json").read_text("utf-8"))
_PACKAGE = "_typetale_stolas_{{KIND}}"
_spec = importlib.util.spec_from_file_location(_PACKAGE, _ROOT / "stolas" / "__init__.py")
_runtime = importlib.util.module_from_spec(_spec)
sys.modules[_PACKAGE] = _runtime
_spec.loader.exec_module(_runtime)
_plugin = _runtime.Plugin(_INFO["type"], _ROOT)


def get_info():
    return dict(_INFO)


def get_params():
    return _plugin.params()


def handle_action(action, data=None):
    return _plugin.action(action, data or {})


def generate(context):
    try:
        return _plugin.generate(context)
    except _runtime.Problem as exc:
        raise RuntimeError("PLUGIN_ERROR:::" + str(exc)) from None
    except Exception:  # noqa: BLE001 - redact all exceptions at the host logging boundary
        # The host logs uncaught exceptions. Never include tokens, paths or signed URLs.
        raise RuntimeError("PLUGIN_ERROR:::生成中断，请检查作品目录、剩余磁盘空间和待取回任务。") from None
