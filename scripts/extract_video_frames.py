"""视频抽帧 + 元数据提取（供实验复盘用）。

依赖：系统 ffmpeg / ffprobe（本机已装 8.1.1）。

用法：
  python scripts/extract_video_frames.py 视频路径 --out outputs/review_xxx --interval 1.0

产物：
  <out>/frames/frame_000001.jpg ...（文件名含帧号）
  <out>/video_meta.json（fps、时长、creation_time、每帧对应的视频内秒数）

说明：抽帧后由 agent 逐帧视觉分析（DeepWorks 内完成），本脚本不做内容识别。
"""
import argparse
import json
import subprocess
import sys
from pathlib import Path


def probe(video):
    cmd = ["ffprobe", "-v", "quiet", "-print_format", "json",
           "-show_format", "-show_streams", str(video)]
    info = json.loads(subprocess.check_output(cmd, encoding="utf-8"))
    vstream = next(s for s in info["streams"] if s["codec_type"] == "video")
    num, den = vstream["avg_frame_rate"].split("/")
    fps = float(num) / float(den) if float(den) else 0.0
    return {
        "fps": fps,
        "duration_s": float(info["format"].get("duration", 0)),
        "creation_time": info["format"].get("tags", {}).get("creation_time"),
        "nb_frames": vstream.get("nb_frames"),
        "width": vstream.get("width"),
        "height": vstream.get("height"),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("video")
    ap.add_argument("--out", required=True)
    ap.add_argument("--interval", type=float, default=1.0, help="抽帧间隔秒，默认 1.0")
    args = ap.parse_args()

    out = Path(args.out)
    frames = out / "frames"
    frames.mkdir(parents=True, exist_ok=True)

    meta = probe(args.video)
    # fps=1/interval 抽帧；-frame_pts 1 用显示时间戳命名不便，改用序号+映射表
    subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-i", str(args.video),
        "-vf", f"fps=1/{args.interval}", "-q:v", "2",
        str(frames / "frame_%06d.jpg"),
    ], check=True)

    files = sorted(frames.glob("frame_*.jpg"))
    mapping = [{"file": f.name, "video_time_s": round(i * args.interval, 3)}
               for i, f in enumerate(files)]
    meta["extract_interval_s"] = args.interval
    meta["frames"] = mapping
    (out / "video_meta.json").write_text(
        json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"fps={meta['fps']:.2f} duration={meta['duration_s']:.1f}s "
          f"creation_time={meta['creation_time']} 抽帧 {len(files)} 张 -> {frames}")


if __name__ == "__main__":
    sys.exit(main())
