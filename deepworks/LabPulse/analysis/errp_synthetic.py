"""合成 ErrP 数据生成器：仅供流程演示与自测，不对应任何真实被试。

用途：
- `train_demo_model.py` 用它训练 `models/demo_errp_lda.pkl`（model_scope=synthetic_demo）；
- `make_demo_session.py` 用它生成带反馈标记的演示脑电与复盘目录。

刻意保持简单：1/f 背景 + 早期小负波 + 300–450 ms 正波，幅值与潜伏期带随机抖动。
真实数据不会是这个分布；它只保证「有可检出的时间锁定成分」，好让网页链路可验证。
"""
from __future__ import annotations

import numpy as np

SFREQ = 1000.0
N_CHANNELS = 16
PRE_S = 0.2
POST_S = 0.6
N_SAMPLES = int(round((PRE_S + POST_S) * SFREQ)) + 1  # 801，与检测器窗长一致


def pink_noise(rng: np.random.Generator, n_ch: int, n: int, sfreq: float = SFREQ) -> np.ndarray:
    """1/f 背景噪声，逐通道单位标准差。"""
    white = rng.standard_normal((n_ch, n))
    freqs = np.fft.rfftfreq(n, d=1.0 / sfreq)
    scale = np.ones_like(freqs)
    scale[0] = 0.0
    scale[1:] = 1.0 / np.sqrt(freqs[1:])
    shaped = np.fft.irfft(np.fft.rfft(white, axis=1) * scale, n=n, axis=1)
    shaped /= shaped.std(axis=1, keepdims=True) + 1e-9
    return shaped


def frontal_weights(rng: np.random.Generator, n_ch: int = N_CHANNELS) -> np.ndarray:
    base = np.linspace(1.0, 0.45, n_ch)
    return base * (0.9 + 0.2 * rng.random(n_ch))


def erp_waveform(rng: np.random.Generator, sfreq: float = SFREQ) -> np.ndarray:
    """[-0.2, +0.6] s 的 ErrP 样波形：早期负波 + 晚期正波，带潜伏期抖动。"""
    t = np.arange(N_SAMPLES) / sfreq - PRE_S
    early_lat = 0.12 + rng.normal(0, 0.015)
    late_lat = 0.38 + rng.normal(0, 0.04)
    early = -0.35 * np.exp(-0.5 * ((t - early_lat) / 0.035) ** 2)
    late = np.exp(-0.5 * ((t - late_lat) / 0.08) ** 2)
    return early + late


def make_epoch(rng: np.random.Generator, positive: bool, n_ch: int = N_CHANNELS,
               noise_uv: float = 12.0) -> np.ndarray:
    """单个 801 点窗（µV），positive=True 时含 ErrP 样成分。"""
    epoch = pink_noise(rng, n_ch, N_SAMPLES) * noise_uv
    if positive:
        amp = 9.0 * rng.uniform(0.6, 1.4)
        epoch += amp * np.outer(frontal_weights(rng, n_ch), erp_waveform(rng))
    return epoch


def make_recording(rng: np.random.Generator, duration_s: float = 40.0,
                   event_times: list[float] | None = None,
                   errp_times: set[float] | None = None,
                   n_ch: int = N_CHANNELS, sfreq: float = SFREQ,
                   noise_uv: float = 12.0) -> dict:
    """连续记录 + Marker Channel；返回 data(µV)、times、markers。"""
    n = int(round(duration_s * sfreq))
    data = pink_noise(rng, n_ch, n, sfreq) * noise_uv
    marker = np.zeros(n, dtype=float)
    events = sorted(event_times or [])
    errp_set = set(errp_times or [])

    template = erp_waveform(rng, sfreq)
    onset = int(round(PRE_S * sfreq))
    for t_event in events:
        start = int(round(t_event * sfreq)) - onset
        if start < 0 or start + N_SAMPLES > n:
            continue
        if t_event in errp_set:
            amp = 9.0 * rng.uniform(0.7, 1.3)
            data[:, start:start + N_SAMPLES] += amp * np.outer(frontal_weights(rng, n_ch), template)
        marker[int(round(t_event * sfreq))] = 1.0

    times = np.arange(n, dtype=float) / sfreq
    return {"data": data, "times": times, "markers": marker, "sfreq": sfreq,
            "events": events, "errp_times": sorted(errp_set)}
