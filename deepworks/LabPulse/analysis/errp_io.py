"""ErrP 分析用的脑电读取与预处理（与网页 eeg.js 的格式支持对齐）。

支持：
- OpenBCI GUI RAW TXT（`%` 设备说明 + `EXG Channel` / `Marker Channel`）
- BrainFlow Cyton+Daisy CSV（无表头 32 列：Sample Index, EXG 0..15, …, Timestamp, Marker）
- 带表头的通用 CSV / TSV（可选 time 列）
- EDF / BDF（需要 mne）

统一输出 µV、通道优先，时间轴以记录起点为 0 秒；Marker 时间与波形同一时间轴。
"""
from __future__ import annotations

import csv
import math
from pathlib import Path

import numpy as np

TEXT_EXT = {".txt", ".csv", ".tsv"}
EDF_EXT = {".edf", ".bdf"}


class EegReadError(RuntimeError):
    pass


def _sniff_text(path: Path) -> str:
    with open(path, "rb") as f:
        head = f.read(8192)
    return head.decode("utf-8", errors="replace").replace("\ufeff", "")


def read_eeg(path: str | Path) -> dict:
    path = Path(path)
    if not path.is_file():
        raise EegReadError(f"脑电文件不存在：{path}")
    ext = path.suffix.lower()
    if ext in EDF_EXT:
        return read_edf(path)
    text_head = _sniff_text(path)
    first_line = next((ln for ln in text_head.splitlines() if ln.strip()), "")
    if text_head.lstrip().startswith("%") or "EXG Channel" in text_head[:4000]:
        return read_openbci_txt(path)
    # 无表头的 BrainFlow CSV：首行全是数字，列数为 31–40
    cells = [c for c in first_line.replace(",", "\t").split("\t") if c.strip() != ""]
    if cells and all(_is_number(c) for c in cells) and 31 <= len(cells) <= 40:
        return read_brainflow_csv(path)
    return read_generic_csv(path)


def _is_number(text: str) -> bool:
    try:
        float(text)
        return True
    except (TypeError, ValueError):
        return False


def _estimate_sfreq(times: np.ndarray, fallback: float = 1000.0) -> float:
    t = np.asarray(times, dtype=float)
    t = t[np.isfinite(t)]
    if t.size < 3:
        return fallback
    span = float(t[-1] - t[0])
    if span > 1e6:  # Unix 毫秒
        span /= 1000.0
    if span <= 0:
        return fallback
    rate = (t.size - 1) / span
    # 只接受生理范围内可见的估计，否则交回调用方用文件声明值
    return float(rate) if 50 <= rate <= 5000 else fallback


def _marker_events(marker: np.ndarray, times: np.ndarray, limit: int = 500) -> list[dict]:
    """非零跳变即为一次标记；同一值持续不重复计数。"""
    out: list[dict] = []
    prev = 0.0
    for i in range(len(marker)):
        v = marker[i]
        if not np.isfinite(v) or v == 0 or v == prev:
            prev = v if np.isfinite(v) else prev
            continue
        label = f"Marker {int(v)}" if float(v).is_integer() else f"Marker {v:g}"
        out.append({"time_s": round(float(times[i]), 6), "label": label, "value": float(v), "source": "file_marker"})
        prev = v
        if len(out) >= limit:
            break
    return out


def read_openbci_txt(path: Path) -> dict:
    """OpenBCI GUI 保存的 RAW txt；按 Sample Index 模 256 展开重建时间轴。"""
    with open(path, encoding="utf-8", errors="replace") as f:
        lines = f.readlines()

    header_idx = -1
    meta: dict[str, str] = {}
    for i, raw_line in enumerate(lines[:200]):
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("%"):
            body = line.lstrip("%").strip()
            if "=" in body:
                key, value = body.split("=", 1)
                meta[key.strip()] = value.strip()
            continue
        if "EXG Channel" in line:
            header_idx = i
            break
    if header_idx < 0:
        raise EegReadError("OpenBCI TXT 中找不到 EXG Channel 表头")

    header = [h.strip().strip('"') for h in lines[header_idx].rstrip("\r\n").split(",")]
    exg_cols = [(i, int(_digits(h))) for i, h in enumerate(header)
                if _digits(h) is not None and ("EXG Channel" in h or h.upper().startswith("EXG"))]
    exg_cols.sort(key=lambda x: x[1])
    if not exg_cols:
        raise EegReadError("OpenBCI TXT 中没有 EXG 通道列")

    def find_col(pattern: str) -> int:
        for i, h in enumerate(header):
            if pattern.lower() in h.lower():
                return i
        return -1

    marker_col = find_col("Marker Channel")
    sample_col = find_col("Sample Index")
    time_col = next((i for i, h in enumerate(header) if h.strip().lower() == "timestamp"), -1)

    sfreq = 1000.0
    for key, value in meta.items():
        if "sample rate" in key.lower():
            try:
                sfreq = float(value.split()[0])
            except (ValueError, IndexError):
                pass

    rows: list[list[float]] = []
    with open(path, encoding="utf-8", errors="replace") as f:
        for i, line in enumerate(f):
            if i <= header_idx or not line.strip():
                continue
            cells = line.rstrip("\r\n").split(",")
            if len(cells) <= marker_col:
                continue
            vals = []
            ok = True
            for col, _no in exg_cols:
                try:
                    v = float(cells[col])
                except (ValueError, IndexError):
                    ok = False
                    break
                if not math.isfinite(v):
                    ok = False
                    break
                vals.append(v)
            if not ok:
                continue
            sample = _to_float(cells[sample_col]) if sample_col >= 0 else len(rows)
            stamp = _to_float(cells[time_col]) if time_col >= 0 else float("nan")
            mark = _to_float(cells[marker_col]) if marker_col >= 0 else 0.0
            rows.append(vals + [sample, stamp, mark])

    if not rows:
        raise EegReadError("OpenBCI TXT 没有可用数据行")

    arr = np.asarray(rows, dtype=float)
    n_ch = len(exg_cols)
    data = arr[:, :n_ch].T
    sample_index = arr[:, n_ch]
    timestamps = arr[:, n_ch + 1]
    marker = arr[:, n_ch + 2]

    steps = np.diff(sample_index.astype(np.int64)) % 256
    unwrapped = np.concatenate([[sample_index[0]], sample_index[0] + np.cumsum(steps)])
    times = (unwrapped - unwrapped[0]) / sfreq

    return {
        "format": "openbci",
        "channels": [f"EXG{no}" for _col, no in exg_cols],
        "data": data,
        "sfreq": float(sfreq),
        "duration_s": float(times[-1]) if len(times) else 0.0,
        "markers": _marker_events(marker, times),
        "start_wallclock": None,
        "notes": [
            "按 Sample Index 模 256 展开重建时间轴；跳号保留为缺失时间，不做插值。",
            f"估计缺失样本 {int(np.sum(np.maximum(steps - 1, 0)))} 个。",
        ],
        "row_times_s": times,
    }


def _digits(text: str) -> int | None:
    digits = "".join(ch for ch in str(text) if ch.isdigit())
    return int(digits) if digits else None


def _to_float(value: str) -> float:
    try:
        return float(value)
    except (TypeError, ValueError):
        return float("nan")


def read_brainflow_csv(path: Path) -> dict:
    """BrainFlow Cyton+Daisy CSV：无表头 32 列，列 30 为 Unix 时间戳、列 31 为 Marker。"""
    import pandas as pd

    delimiter = "\t" if "\t" in _sniff_text(path)[:200] else ","
    raw = pd.read_csv(path, sep=delimiter, header=None, dtype=float).to_numpy()
    if raw.ndim == 1:
        raw = raw[None, :]
    n_cols = raw.shape[1]
    if n_cols < 32:
        raise EegReadError(f"BrainFlow CSV 列数异常：{n_cols}（应为 32）")

    data = raw[:, 1:17].T
    timestamps = raw[:, 30]
    marker = raw[:, 31]
    sfreq = _estimate_sfreq(timestamps, 1000.0)
    times = np.arange(raw.shape[0], dtype=float) / sfreq

    return {
        "format": "brainflow",
        "channels": [f"EXG{i}" for i in range(16)],
        "data": data,
        "sfreq": float(sfreq),
        "duration_s": float(times[-1]) if len(times) else 0.0,
        "markers": _marker_events(marker, times),
        "start_wallclock": None,
        "notes": [
            "无表头 BrainFlow CSV：列 1–16 为 EXG，列 30 为 Unix 时间戳，列 31 为 Marker。",
            "采样率由时间戳总跨度估计（网络到达时间，非毫秒级时钟）。",
        ],
        "row_times_s": times,
    }


def read_generic_csv(path: Path) -> dict:
    text = _sniff_text(path)
    delimiter = "\t" if text.count("\t") > text.count(",") else ","
    with open(path, encoding="utf-8", errors="replace", newline="") as f:
        reader = csv.reader(f, delimiter=delimiter)
        rows = [row for row in reader if any(cell.strip() for cell in row)]
    if len(rows) < 2:
        raise EegReadError("CSV 没有数据行")

    header = [h.strip().strip('"') for h in rows[0]]
    body = np.asarray([[ _to_float(c) for c in row ] for row in rows[1:]], dtype=float)
    if body.ndim == 1:
        body = body[None, :]

    time_idx = -1
    for i, name in enumerate(header):
        low = name.strip().lower()
        if (low in {"time", "timestamp", "t", "sec", "secs", "second", "seconds"}
                or low.startswith("time")
                or low.endswith("_s")
                or "(s)" in low
                or "时间" in name):
            time_idx = i
            break

    marker_idx = next((i for i, name in enumerate(header) if "marker" in name.lower()), -1)
    numeric = [i for i in range(min(len(header), body.shape[1]))
               if i not in (time_idx, marker_idx) and np.isfinite(body[:, i]).mean() > 0.5]
    if not numeric:
        raise EegReadError("CSV 中没有找到数值通道列")

    if time_idx >= 0:
        t = body[:, time_idx]
        span = float(np.nanmax(t) - np.nanmin(t)) if np.isfinite(t).any() else 0.0
        if span > 1e6:
            t = t / 1000.0
        sfreq = _estimate_sfreq(t - np.nanmin(t), 250.0)
        times = np.nan_to_num(t - np.nanmin(t))
    else:
        sfreq = 250.0
        times = np.arange(body.shape[0], dtype=float) / sfreq

    data = np.nan_to_num(body[:, numeric].T)
    markers = _marker_events(np.nan_to_num(body[:, marker_idx]), times) if marker_idx >= 0 else []

    return {
        "format": "csv",
        "channels": [header[i] or f"CH{i}" for i in numeric],
        "data": data,
        "sfreq": float(sfreq),
        "duration_s": float(times[-1]) if len(times) else 0.0,
        "markers": markers,
        "start_wallclock": None,
        "notes": ["通用 CSV：按表头选数值列；无 time 列时按 250 Hz 假定时间轴。"],
        "row_times_s": times,
    }


def read_edf(path: Path) -> dict:
    try:
        import mne
    except ImportError as exc:  # pragma: no cover - 环境缺 mne 时给出可执行的提示
        raise EegReadError("读取 EDF/BDF 需要 mne：请先 `pip install mne`") from exc

    raw = mne.io.read_raw_edf(str(path), preload=True, verbose=False)
    eeg_picks = mne.pick_types(raw.info, eeg=True, exclude=[])
    if len(eeg_picks):
        raw.pick(eeg_picks)
    data = raw.get_data() * 1e6  # V → µV
    sfreq = float(raw.info["sfreq"])
    times = np.arange(data.shape[1], dtype=float) / sfreq

    markers = []
    for onset, _duration, desc in zip(raw.annotations.onset, raw.annotations.duration, raw.annotations.description):
        markers.append({
            "time_s": round(float(onset), 6),
            "label": str(desc) or "Marker",
            "value": None,
            "source": "edf_annotation",
        })

    return {
        "format": "bdf" if path.suffix.lower() == ".bdf" else "edf",
        "channels": list(raw.ch_names),
        "data": data,
        "sfreq": sfreq,
        "duration_s": float(data.shape[1] / sfreq),
        "markers": markers,
        "start_wallclock": None,
        "notes": ["EDF/BDF 由 mne 读取；单位已换算为 µV。"],
        "row_times_s": times,
    }


def bandpass(data: np.ndarray, sfreq: float, low: float = 1.0, high: float = 30.0) -> np.ndarray:
    """1–30 Hz 零相位滤波，与旧版 review_eeg.py 的预处理一致。"""
    from scipy.signal import butter, sosfiltfilt

    if data.shape[1] < int(sfreq * 2) or sfreq <= high * 2:
        return data
    sos = butter(4, [low, high], btype="bandpass", fs=sfreq, output="sos")
    return sosfiltfilt(sos, data, axis=1)


def resample_to(data: np.ndarray, sfreq: float, target: float) -> tuple[np.ndarray, float]:
    """重采样到模型采样率；返回 (data, 实际采样率)。"""
    from fractions import Fraction
    from scipy.signal import resample_poly

    if abs(sfreq - target) < 1e-6:
        return data, sfreq
    fraction = Fraction(target / sfreq).limit_denominator(2000)
    out = resample_poly(data, fraction.numerator, fraction.denominator, axis=1)
    return out, float(sfreq * fraction.numerator / fraction.denominator)
