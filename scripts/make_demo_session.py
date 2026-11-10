"""生成端到端演示数据（无真实数据时验证整条复盘流水线）。

产物（默认 outputs/demo_session/）：
- demo_eeg.txt   ：OpenBCI RAW txt 格式（33 列），1000 Hz × 60 s × 16 通道，
                   粉色噪声 + 小幅 50 Hz 工频；在指定时刻向 Cz 对应通道注入
                   ErrP 样负偏转（模拟"被试看到出错"）。
- demo_video.mp4 ：ffmpeg testsrc 60 s 演示视频（画面带秒级时间码，模拟实验录像）。
- requirements.txt：演示用"正常步骤"文本。

用法： python scripts/make_demo_session.py [--out outputs/demo_session]
"""
import argparse
import subprocess
import sys
from datetime import datetime
from pathlib import Path

import numpy as np

SFREQ, DUR_S, N_CH = 1000, 60, 16
CZ_IDX = 5  # 演示约定：EXG5 当作 Cz
ERR_TIMES = [20.0, 45.0]  # 注入 ErrP 的时刻（秒）


def pink_noise(n, rng):
    """近似粉色噪声：白噪声累积后高通去漂移，幅值缩放到脑电量级。"""
    x = np.cumsum(rng.standard_normal(n))
    x = np.convolve(x, np.ones(50) / 50, mode="same") - x  # 去慢漂
    return x / np.std(x)


def make_eeg(out, rng):
    n = SFREQ * DUR_S
    t = np.arange(n) / SFREQ
    data = np.zeros((n, 32))  # 数值列 32 个；末尾再追加格式化时间，共 33 列
    data[:, 0] = np.arange(n)
    for ch in range(N_CH):
        sig = 8 * pink_noise(n, rng) + 2 * np.sin(2 * np.pi * 50 * t)  # µV
        data[:, 1 + ch] = sig
    # 注入 ErrP 样波形：~300ms 负偏转 + ~550ms 正回弹，Cz 最大、邻近递减。
    # 注：合成噪声与真实脑电分布不同，分类器绝对分数会被压缩（实测注入时刻
    # 高于全段 66-84%，未达 0.5 阈值）——演示用于验证管线与排序，非模型精度。
    amps = {CZ_IDX: 25.0, CZ_IDX - 1: 12.0, CZ_IDX + 1: 12.0, CZ_IDX - 2: 8.0}
    for te in ERR_TIMES:
        neg = np.exp(-0.5 * ((t - (te + 0.30)) / 0.10) ** 2)
        pos = np.exp(-0.5 * ((t - (te + 0.55)) / 0.12) ** 2)
        for ch, a in amps.items():
            data[:, 1 + ch] += a * (-neg + 0.5 * pos)
    # Accel(17-19)/Digital/Analog 列置 0；Timestamp(30) epoch；Marker(31) 全 0
    base = datetime(2026, 11, 5, 14, 0, 0).timestamp()
    data[:, 30] = base + t
    fmt = [datetime.fromtimestamp(base + ti).strftime("%Y-%m-%d %H:%M:%S.%f")[:-3]
           for ti in t]
    header = (
        "%OpenBCI Raw EXG Data\n%Number of channels = 16\n"
        "%Sample Rate = 1000 Hz\n%Board = OpenBCI_GUI$BoardCytonWifiDaisy\n"
        "Sample Index, " + ", ".join(f"EXG Channel {i}" for i in range(16))
        + ", Accel Channel 0, Accel Channel 1, Accel Channel 2, Not Used,"
          " Digital Channel 0 (D11), Digital Channel 1 (D12), Digital Channel 2 (D13),"
          " Digital Channel 3 (D17), Not Used, Digital Channel 4 (D18),"
          " Analog Channel 0, Analog Channel 1, Analog Channel 2, Timestamp,"
          " Marker Channel, Timestamp (Formatted)\n"
    )
    path = out / "demo_eeg.txt"
    with open(path, "w", encoding="utf-8") as f:
        f.write(header)
        for i in range(n):
            row = ", ".join(f"{v:.6f}" for v in data[i]) + ", " + fmt[i]
            f.write(row + "\n")
    return path


def make_video(out):
    path = out / "demo_video.mp4"
    subprocess.run([
        "ffmpeg", "-y", "-v", "error", "-f", "lavfi",
        "-i", f"testsrc=duration={DUR_S}:size=640x480:rate=30",
        "-pix_fmt", "yuv420p", str(path),
    ], check=True)
    return path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default=r"outputs\demo_session")
    args = ap.parse_args()
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(42)

    eeg = make_eeg(out, rng)
    vid = make_video(out)
    (out / "requirements.txt").write_text(
        "演示实验正常步骤：\n"
        "1. 0-15s：准备试剂，无操作失误。\n"
        "2. ~20s：应向试管 A 滴加试剂甲（演示中假设此处滴错了试管）。\n"
        "3. 15-40s：摇匀观察。\n"
        "4. ~45s：应记录读数（演示中假设此处漏记）。\n"
        "5. 40-60s：收尾清洁。\n",
        encoding="utf-8")
    print(f"演示数据已生成：\n  脑电 {eeg}\n  视频 {vid}\n  注入 ErrP 时刻: {ERR_TIMES} s"
          f"（Cz=EXG{CZ_IDX}）\n  脑电起始墙钟: 2026-11-05 14:00:00")


if __name__ == "__main__":
    main()
