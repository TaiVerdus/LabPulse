"""连续 EEG 上的滑窗 ErrP 检测（沿用旧版 labpulse/detect.py 的算法与特征）。

迁移来源：`scripts/review_eeg.py` 所在仓库的 `labpulse/detect.py`（2026-11 版）。
网页端「分析 ErrP」与 DeepWorks 复盘技能共用本模块，避免出现两份打分逻辑。

约定：
- 窗结构 [baseline | post]，baseline_ratio=0.25 即 [-0.2, +0.6] s；
- `decimated` 兼容公开演示模型，`bins` 兼容个人模型（16 通道 → ~200 维）；
- 打分为 P(ErrP)；绝对概率跨设备会漂移，界面同时给出「高于全段百分之几」。

本模块同时充当 `labpulse.detect` 的别名，加载旧 pickle 时由
`errp_candidates._install_legacy_aliases()` 注入 sys.modules。
"""
from __future__ import annotations

import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis


class SlidingErrPDetector:
    def __init__(self, decimate=4, win_s=0.8, step_s=0.1, baseline_ratio=0.25,
                 feature_mode="decimated", n_bins=12):
        self.decimate = decimate
        self.win_s = win_s
        self.step_s = step_s
        self.baseline_ratio = baseline_ratio
        self.feature_mode = feature_mode
        self.n_bins = n_bins
        self.clf = None

    def _features(self, windows):
        # windows: (n_win, n_ch, n_times) µV；先逐通道基线校正。
        nb = max(1, int(round(windows.shape[2] * self.baseline_ratio)))
        base = windows[:, :, :nb].mean(axis=2, keepdims=True)
        w = windows - base
        mode = getattr(self, "feature_mode", "decimated")  # 兼容旧 pickle
        if mode == "bins":
            post = w[:, :, nb:]
            # 均匀分箱后取均值；不依赖绝对采样率，训练/核验时窗长一致即可。
            chunks = np.array_split(post, self.n_bins, axis=2)
            return np.stack([c.mean(axis=2) for c in chunks], axis=2).reshape(len(w), -1)
        return w[:, :, :: self.decimate].reshape(len(w), -1)

    def fit(self, epochs, labels):
        """epochs: (n_epochs, n_ch, n_times) µV，窗长须等于 win_s * sfreq。"""
        self.clf = LinearDiscriminantAnalysis(solver="lsqr", shrinkage="auto")
        self.clf.fit(self._features(epochs), labels)
        return self

    def score_continuous(self, signal, sfreq):
        """signal: (n_ch, n_times) µV 连续已滤波数据。"""
        n_ch, n = signal.shape
        # +1 与 mne Epochs 的闭区间 [-0.2, +0.6] 对齐；否则 1000 Hz 下训练
        # 为 801 点、扫描为 800 点，LDA 特征维数会不一致。
        w = int(round(self.win_s * sfreq)) + 1
        s = max(1, int(round(self.step_s * sfreq)))
        starts = np.arange(0, n - w + 1, s)
        if len(starts) == 0:
            return np.array([]), np.array([])
        windows = np.stack([signal[:, st:st + w] for st in starts])
        proba = self.clf.predict_proba(self._features(windows))[:, 1]
        return starts / sfreq, proba


def extract_peaks(times, scores, threshold=0.7, min_gap_s=0.8):
    """非极大抑制取峰：返回 [(t_center, peak_score), ...] 按时间排序。"""
    if len(scores) == 0:
        return []
    order = np.argsort(scores)[::-1]
    picked = []
    for i in order:
        if scores[i] < threshold:
            break
        t = times[i]
        if all(abs(t - p[0]) >= min_gap_s for p in picked):
            picked.append((float(t), float(scores[i])))
    return sorted(picked, key=lambda x: x[0])
