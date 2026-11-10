"""数据读取：本机 OpenBCI RAW txt 与公开 EEGLAB 数据集。

本机格式（2026-10-15 样例实测）：
- 前 4 行 % 注释：通道数=16、采样率=1000 Hz、Board=BoardCytonWifiDaisy
- 第 5 行表头：Sample Index, EXG Channel 0..15, Accel 0..2, Not Used,
  Digital 0..3, Not Used, Digital 4, Analog 0..2, Timestamp, Marker Channel,
  Timestamp (Formatted)  （共 33 列）
- EXG 幅值单位为 **µV**（2026-11-05 定案）：样例悬空通道恒值 187500，
  恰为 ADS1299 增益 24 的满量程 ±187.5 mV = ±187500 µV，与"通道 Railed"
  记录吻合。正常接触通道幅值应在数十 µV 量级。
- 电脑端 Timestamp 为网络到达时间（WiFi 抖动与缓冲会随长录制累计），
  **不可当均匀采样时钟**。
- Sample Index 是 0–255 循环的板端计数器。读取时按模 256 展开；跳号会计入
  采样时间轴（表示缺失样本的时间间隔），重复号保留但不推进时间。
  2026-11-08 约 60 min 记录实测估计缺失 10989 个样本（10.99 s），因此
  视频对齐使用展开计数器，而不是文件行号或电脑时间戳。
"""
from pathlib import Path

import mne
import numpy as np
import pandas as pd

N_HEADER_LINES = 4
EXG_N_COLS = 16


def read_openbci_txt(path):
    """读 OpenBCI GUI 保存的 RAW txt，返回 (raw, meta)。

    raw: mne.io.RawArray，16 通道 EEG，µV 单位，按样本序号重建均匀采样。
    meta: dict，含 marker（非零样本索引）、电脑端时间戳、注释行信息。
    含 NaN 的样本行会被剔除（末列字符串时间导致的解析缺失）。
    """
    path = Path(path)
    with open(path, encoding="utf-8", errors="replace") as f:
        header = [f.readline().rstrip("\n") for _ in range(N_HEADER_LINES)]
    sfreq = 1000.0
    for line in header:
        if "Sample Rate" in line:
            sfreq = float(line.split("=")[1].strip().split()[0])

    df = pd.read_csv(path, skiprows=N_HEADER_LINES)
    df.columns = [c.strip() for c in df.columns]
    eeg = df.iloc[:, 1:1 + EXG_N_COLS].apply(pd.to_numeric, errors="coerce")
    sample_index = pd.to_numeric(df["Sample Index"], errors="coerce").to_numpy()
    ts = pd.to_numeric(df["Timestamp"], errors="coerce").to_numpy()
    marker = pd.to_numeric(df["Marker Channel"], errors="coerce").to_numpy()

    good = (~eeg.isna().any(axis=1).to_numpy()) & np.isfinite(sample_index)
    eeg_uV = eeg.to_numpy()[good].T                    # (16, n_times) µV
    sample_index, ts, marker = sample_index[good], ts[good], marker[good]

    # OpenBCI Sample Index 为 uint8 循环计数：0..255, 0..255。
    # 模 256 展开后，步长 2 表示缺 1 个样本，步长 0 表示重复行；
    # 缺失的时间间隔保留在采样时间轴中，但缺失波形不作插值伪造。
    steps = np.diff(sample_index.astype(np.int64)) % 256
    unwrapped = np.concatenate([
        [sample_index[0]], sample_index[0] + np.cumsum(steps)
    ])
    sample_time_s = (unwrapped - unwrapped[0]) / sfreq

    ch_names = [f"EXG{i}" for i in range(EXG_N_COLS)]
    info = mne.create_info(ch_names, sfreq, ch_types="eeg", verbose=False)
    raw = mne.io.RawArray(eeg_uV, info, verbose=False)

    raw._labpulse_meta = {
        "computer_timestamps": ts,
        "sample_index": sample_index,
        "sample_index_unwrapped": unwrapped,
        "sample_time_s": sample_time_s,
        "sample_steps": steps,
        "estimated_missing_samples": int(np.sum(np.maximum(steps - 1, 0))),
        "duplicate_sample_steps": int(np.sum(steps == 0)),
        "nonunit_sample_steps": int(np.sum(steps != 1)),
        "marker": marker,
        "marker_onsets": np.nonzero(np.nan_to_num(marker))[0].tolist(),
        "header": header,
        "n_rows_dropped": int((~good).sum()),
    }
    return raw, raw._labpulse_meta


def read_eeglab_events(path):
    """读 EEGLAB .set（ErrP-HRI 等公开集），返回 (raw, events, event_id)。"""
    raw = mne.io.read_raw_eeglab(path, preload=True, verbose=False)
    events, event_id = mne.events_from_annotations(raw, verbose=False)
    return raw, events, event_id
