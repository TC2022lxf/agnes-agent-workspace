#!/usr/bin/env python3
"""Assemble ordered PNG frame sequences into smooth animated GIFs using Pillow."""

import json
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont


def add_caption_bar(img: Image.Image, caption: str) -> Image.Image:
    if not caption:
        return img.convert("RGB")
    rgb = img.convert("RGB")
    w, h = rgb.size
    bar_h = 34
    out = Image.new("RGB", (w, h + bar_h), (24, 26, 32))
    out.paste(rgb, (0, bar_h))
    draw = ImageDraw.Draw(out)
    font = ImageFont.load_default()
    draw.text((14, 10), caption, fill=(238, 240, 246), font=font)
    return out


def build_gif(spec: dict) -> dict:
    out_path = Path(spec["output"])
    out_path.parent.mkdir(parents=True, exist_ok=True)
    frames = []
    durations = []
    target_width = int(spec.get("maxWidth", 1120))

    for item in spec["frames"]:
        frame_path = Path(item["path"])
        caption = item.get("caption", "")
        duration_ms = int(item.get("durationMs", 1100))
        with Image.open(frame_path) as im:
            rgb = im.convert("RGB")
            if rgb.width > target_width:
                ratio = target_width / rgb.width
                rgb = rgb.resize((target_width, int(rgb.height * ratio)), Image.Resampling.LANCZOS)
            captioned = add_caption_bar(rgb, caption)
            frames.append(captioned.convert("P", palette=Image.Palette.ADAPTIVE, colors=192))
            durations.append(duration_ms)

    if not frames:
        raise ValueError(f"No frames provided for {out_path}")

    frames[0].save(
        out_path,
        save_all=True,
        append_images=frames[1:],
        duration=durations,
        loop=0,
        optimize=True,
    )
    return {
        "output": str(out_path),
        "frameCount": len(frames),
        "bytes": out_path.stat().st_size,
    }


def main():
    if len(sys.argv) != 2:
        print("Usage: build-gifs.py <manifest.json>", file=sys.stderr)
        sys.exit(2)
    manifest_path = Path(sys.argv[1])
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    results = [build_gif(spec) for spec in manifest.get("gifs", [])]
    print(json.dumps({"ok": True, "gifs": results}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
