"""时间对齐：脑电墙钟时间戳 ↔ 视频时间。

依据：
- OpenBCI txt 含两列时间：Timestamp（Unix epoch 秒，float）与
  Timestamp (Formatted)（墙钟字符串）。二者为**电脑端网络到达时间**。
- 2026-10-15 的 2.6 s 样例仅见毫秒级抖动；但 2026-11-08 的约 60 min
  实测证明长录制会出现秒级累计缓冲，且板端 Sample Index 有 0–255 回绕、
  跳号与少量重复。因此长记录**不得用电脑时间戳或文件行号换算视频相对时间**。
- 视频对齐以打标样本为锚点，脑电相对时间 = 模 256 展开后的板端采样计数
  ÷ sfreq；电脑时间戳只用于跨文件墙钟参考和延迟诊断，不宣称毫秒级同步。

对齐模型：
- 某段视频中，若标记出现在视频 anchor_video_s，对应脑电 anchor_eeg_s，
  则任意视频时刻 video_time_s 映射为
  anchor_eeg_s + (video_time_s - anchor_video_s)。
- 若打标与开录不完全同时，anchor_video_s 由用户说明或视觉锚点估计；
  对齐误差必须在报告中如实标注。
"""
from datetime import datetime, timezone

import numpy as np


def parse_openbci_formatted(ts_str):
    """'2026-10-15 18:00:03.507' -> epoch 秒（按本机时区解释）。"""
    dt = datetime.strptime(ts_str.strip(), "%Y-%m-%d %H:%M:%S.%f")
    return dt.astimezone().timestamp()


def video_frame_epoch(video_start_epoch, frame_index, fps):
    return video_start_epoch + frame_index / fps


def video_time_to_eeg_rel(video_time_s, anchor_eeg_s, anchor_video_s=0.0):
    """用同段视频内的一个打标锚点，把视频秒数换算为脑电均匀轴秒数。

    anchor_video_s：标记在视频内出现的时刻；若开录与打标视为同时则为 0。
    返回值为 float 或 None（脑电时间落到记录外时由调用方判边界）。
    """
    return float(anchor_eeg_s + (video_time_s - anchor_video_s))


def epoch_to_eeg_sample(t_epoch, eeg_ts):
    """在脑电电脑端时间戳数组里找最近样本索引（单调性容错：按最近邻）。"""
    eeg_ts = np.asarray(eeg_ts, dtype=float)
    valid = ~np.isnan(eeg_ts)
    if not valid.any():
        return None
    idx = np.nonzero(valid)[0]
    return int(idx[np.argmin(np.abs(eeg_ts[valid] - t_epoch))])


def alignment_quality(eeg_ts):
    """返回对齐质量指标，写入报告（诚实呈现抖动，不掩盖）。"""
    eeg_ts = np.asarray(eeg_ts, dtype=float)
    dt = np.diff(eeg_ts[~np.isnan(eeg_ts)])
    return {
        "median_dt_ms": float(np.median(dt) * 1000),
        "p99_dt_ms": float(np.percentile(dt, 99) * 1000),
        "max_dt_ms": float(np.max(dt) * 1000),
        "note": "电脑端网络到达时间戳；视频帧级对齐可用，非毫秒级事件同步证据",
    }
