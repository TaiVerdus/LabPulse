#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LabPulse 抽帧脚本：按固定间隔从实验录像抽帧，并生成带视频内时间戳的 index.json。

用法：
  python extract_frames.py <video> --out <dir> --interval 2.0 [--start 0] [--end 600] [--width 1280]

输出：
  <dir>/frame_00001.jpg ...
  <dir>/index.json  -> { video, duration_s, fps, interval_s, frames: [{index,file,t_start_s,t_end_s}] }
"""

import argparse
import json
import os
import re
import shutil
import subprocess
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


def run(cmd):
    proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    if proc.returncode != 0:
        err = proc.stderr.decode("utf-8", "replace").strip()
        raise RuntimeError(err or f"命令执行失败：{cmd[0]}")
    return proc.stdout


def ffprobe(video):
    exe = shutil.which("ffprobe")
    if not exe:
        raise RuntimeError("未找到 ffprobe，请先安装 ffmpeg 并加入 PATH")
    out = run([
        exe, "-v", "error", "-print_format", "json",
        "-show_format", "-show_streams", video,
    ])
    info = json.loads(out.decode("utf-8", "replace"))

    duration = float(info.get("format", {}).get("duration") or 0)
    fps = 0.0
    for stream in info.get("streams", []):
        if stream.get("codec_type") == "video":
            rate = stream.get("avg_frame_rate") or stream.get("r_frame_rate") or "0/1"
            try:
                num, den = rate.split("/")
                fps = float(num) / float(den) if float(den) else 0.0
            except Exception:
                fps = 0.0
            if not duration:
                duration = float(stream.get("duration") or 0)
            break
    return duration, fps


def main():
    ap = argparse.ArgumentParser(description="LabPulse 视频抽帧")
    ap.add_argument("video", help="录像文件路径")
    ap.add_argument("--out", required=True, help="输出目录")
    ap.add_argument("--interval", type=float, default=2.0, help="抽帧间隔（秒），默认 2.0")
    ap.add_argument("--start", type=float, default=0.0, help="起始时间（秒）")
    ap.add_argument("--end", type=float, default=None, help="结束时间（秒），默认到视频结尾")
    ap.add_argument("--width", type=int, default=1280, help="帧图最大宽度，默认 1280")
    args = ap.parse_args()

    video = os.path.abspath(args.video)
    if not os.path.isfile(video):
        print(json.dumps({"ok": False, "error": f"录像不存在：{video}"}, ensure_ascii=False))
        return 2
    if args.interval <= 0:
        print(json.dumps({"ok": False, "error": "--interval 必须大于 0"}, ensure_ascii=False))
        return 2

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        print(json.dumps({"ok": False, "error": "未找到 ffmpeg，请先安装并加入 PATH"}, ensure_ascii=False))
        return 2

    duration, fps = ffprobe(video)
    start = max(0.0, args.start)
    end = duration if args.end is None else min(duration, max(start, args.end))
    span = max(0.0, end - start)

    out_dir = os.path.abspath(args.out)
    os.makedirs(out_dir, exist_ok=True)
    for name in os.listdir(out_dir):
        if re.match(r"^frame_\d+\.jpg$", name):
            os.remove(os.path.join(out_dir, name))

    pattern = os.path.join(out_dir, "frame_%05d.jpg")
    scale = f"scale='min({args.width},iw)':-2"
    vf = f"fps=1/{args.interval},{scale}"

    cmd = [
        ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
        "-ss", f"{start:.3f}", "-i", video,
        "-t", f"{span:.3f}", "-vf", vf, "-q:v", "3", pattern,
    ]
    run(cmd)

    files = sorted([n for n in os.listdir(out_dir) if re.match(r"^frame_\d+\.jpg$", n)])
    frames = []
    for i, name in enumerate(files):
        t0 = start + i * args.interval
        t1 = min(end, t0 + args.interval)
        frames.append({
            "index": i + 1,
            "file": name,
            "t_start_s": round(t0, 3),
            "t_end_s": round(t1, 3),
        })

    index = {
        "video": video,
        "duration_s": round(duration, 3),
        "fps": round(fps, 3),
        "interval_s": args.interval,
        "range": {"start_s": round(start, 3), "end_s": round(end, 3)},
        "count": len(frames),
        "frames": frames,
    }
    with open(os.path.join(out_dir, "index.json"), "w", encoding="utf-8") as fh:
        json.dump(index, fh, ensure_ascii=False, indent=2)

    print(json.dumps({
        "ok": True,
        "out_dir": out_dir,
        "count": len(frames),
        "duration_s": index["duration_s"],
        "fps": index["fps"],
        "interval_s": args.interval,
        "index": os.path.join(out_dir, "index.json"),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
