"""Build two standalone TypeTale generation plugins. No network or account required."""

import json
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
UI = ROOT / "ui"
VERSION = "1.0.0"


def build(kind):
    is_image = kind == "image"
    name = "Stolas AI 图片插件" if is_image else "Stolas AI 视频插件"
    folder = f"stolas_ai_{kind}"
    metadata = {
        "name": name,
        "display_name": name,
        "description": (
            "使用 Stolas 主站模型生成分镜图片，支持文生图与多图参考"
            if is_image
            else "使用 Stolas 主站模型生成分镜视频，支持首尾帧、多媒体参考与中断取回"
        ),
        "version": VERSION,
        "author": "Stolas",
        "type": kind,
        "api_version": 2,
        "images_per_batch": 1,
        "model_family_ui": "host",
    }
    i18n = ROOT.parent / "web/node_modules/i18next"
    if not i18n.is_dir():
        raise SystemExit("先在 web/ 执行 bun install --frozen-lockfile")
    html = (UI / "index.html").read_text("utf-8")
    # TypeTale can serve the pane as srcdoc. Keep all resources except its SDK inline.
    for token, asset in {
        "MARK": UI / "mark.svg",
        "CSS": UI / "style.css",
        "I18N": i18n / "dist/umd/i18next.min.js",
        "LOCALES": UI / "locales.json",
        "APP": UI / "panel.js",
    }.items():
        html = html.replace("{{" + token + "}}", asset.read_text("utf-8").strip())
    html = html.replace("{{KIND}}", kind).replace("{{NAME}}", name)
    main = (ROOT / "src/main.py").read_text("utf-8").replace("{{KIND}}", kind)
    files = {
        "main.py": main,
        "info.json": json.dumps(metadata, indent=2, ensure_ascii=False) + "\n",
        "ui/index.html": html,
        "ui/i18next.LICENSE": (i18n / "LICENSE").read_text("utf-8"),
    }
    for source in sorted((ROOT / "src/stolas").glob("*.py")):
        if source.stem in ("image", "video") and source.stem != kind:
            continue
        files["stolas/" + source.name] = source.read_text("utf-8")
    target = ROOT / "dist" / f"Stolas-AI-{kind}-v{VERSION}.zip"
    target.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(target, "w") as package:
        for filename, content in files.items():
            entry = zipfile.ZipInfo(f"{folder}/{filename}")
            package.writestr(entry, content.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
    return target


if __name__ == "__main__":
    for medium in ("image", "video"):
        print(build(medium))
