"""Build standalone TypeTale plugins and their offline Windows installation bundle."""

import argparse
import json
import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
UI = ROOT / "ui"
WEB = ROOT.parent / "web"
VERSION = "1.0.0"
GUIDE = "安装与使用.md"


def plugin_files(kind):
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
    i18n = WEB / "node_modules/i18next"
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
    return {f"{folder}/{filename}": content for filename, content in files.items()}


def write_zip(name, files):
    target = ROOT / "dist" / f"Stolas-AI-{name}-v{VERSION}.zip"
    target.parent.mkdir(exist_ok=True)
    with zipfile.ZipFile(target, "w") as package:
        for filename, content in files.items():
            entry = zipfile.ZipInfo(filename)
            package.writestr(entry, content.encode("utf-8"), compress_type=zipfile.ZIP_DEFLATED)
    return target


def build(kind):
    return write_zip(kind, plugin_files(kind))


def build_bundle():
    files = {GUIDE: (ROOT / GUIDE).read_text("utf-8")}
    for kind in ("image", "video"):
        for path, content in plugin_files(kind).items():
            files[f"{kind}_plugins/{path}"] = content
    return write_zip("TypeTale", files)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--release", action="store_true", help="Update the main site's downloadable ZIP")
    args = parser.parse_args()
    for medium in ("image", "video"):
        print(build(medium))
    bundle = build_bundle()
    print(bundle)
    if args.release:
        destination = WEB / "public/stolas/typetale"
        destination.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(bundle, destination / bundle.name)
        manifest = WEB / "src/features/typetale/release.json"
        manifest.parent.mkdir(parents=True, exist_ok=True)
        manifest.write_text(
            json.dumps({"version": VERSION, "fileName": bundle.name}, indent=2) + "\n",
            encoding="utf-8",
            newline="\n",
        )
        print(destination / bundle.name)
