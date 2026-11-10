"""连续 EEG 上的滑窗 ErrP 检测（无事件锚点场景）。

复盘整条链路的核心问题：没有打标时，事件时刻未知，只能假设"每个滑窗起点
可能是一个错误事件"，用训练好的分类器给每个窗打分，高分段即疑似 ErrP。

方法：
- 训练：用带标签的 epochs（如 ErrP-HRI 公开数据）训练 LDA。
- 检测：连续 EEG 上取窗长 win_s、步长 step_s 的窗，窗内信号与训练时同样
  预处理（滤波在整段连续数据上做一次，避免边界效应），提同样特征打分。
- 输出：每个窗的 P(error) 与对应时刻；峰值提取（非极大抑制）得到片段列表。
"""
import numpy as np
from sklearn.discriminant_analysis import LinearDiscriminantAnalysis


class SlidingErrPDetector:
    def __init__(self, decimate=4, win_s=0.8, step_s=0.1, baseline_ratio=0.25,
                 feature_mode="decimated", n_bins=12):
        """窗结构约定：[baseline | post]，baseline_ratio=0.25 即 [-0.2, +0.6]s。

        feature_mode:
        - ``decimated``：旧版按 decimate 抽样后拉平，兼容公开演示模型。
        - ``bins``：把 post 段等分为 n_bins 个时间箱取均值。个人数据通常较少，
          这能把 16 通道特征从数千维降到约 200 维，降低过拟合。
        训练 epochs 与检测滑窗都按此结构，内部统一做基线校正。
        """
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
        """signal: (n_ch, n_times) µV 连续已滤波数据。

        返回 (times, scores)：times 为每个窗起点对应的秒（相对 signal 起点）。
        """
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
