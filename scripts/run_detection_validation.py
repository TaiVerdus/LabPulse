"""验证：连续 EEG 无锚点滑窗 ErrP 检测的可行性（s02_cursor）。

设计（避免数据泄漏）：
- 按时间前后各半：前半段 trials 训练 LDA，后半段连续 EEG 滑窗检测。
- 窗结构 [-0.2, +0.6]s（baseline_ratio=0.25），步长 0.1s。
- 峰值提取后评估：
  * 检出率 = 后半段真实"机器错误"事件在 ±0.3s 内有峰值的比例
  * 误报 = 落在任何反馈事件（含无错）±0.3s 之外的峰值
  * 同时报告无错事件被命中的比例（区分"检出错"与"见反馈就报警"）

运行： python scripts/run_detection_validation.py
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from labpulse.io import read_eeglab_events
from labpulse.epochs import make_epochs
from labpulse.detect import SlidingErrPDetector, extract_peaks

CHS = ["Fz", "FC1", "FC2", "Cz"]
TMIN, TMAX = -0.2, 0.6
WIN_S, STEP_S, THRESH = 0.8, 0.1, 0.7


def main(path):
    raw, events, ev = read_eeglab_events(path)
    sfreq = raw.info["sfreq"]
    raw.filter(1.0, 30.0, fir_design="firwin", verbose=False)

    ids_err = [ev["S  5"], ev["S  6"]]
    anchor = events[events[:, 2] == ev["S  7"]][:, 0]
    # 标签：S7 前 1s 内的 S4/5/6
    lab = []
    for t in anchor:
        seg = events[(events[:, 0] >= t - int(sfreq)) & (events[:, 0] < t)]
        hit = next((e for e in seg[:, 2] if e in [ev["S  4"]] + ids_err), None)
        lab.append(hit)
    lab = np.array(lab)
    ok = lab != None  # noqa: E711
    anchor, lab = anchor[ok], lab[ok]
    labels = np.isin(lab, ids_err).astype(int)

    mid = len(anchor) // 2
    tr_anchor, tr_y = anchor[:mid], labels[:mid]
    te_anchor, te_y = anchor[mid:], labels[mid:]
    split_sample = anchor[mid]
    print(f"训练 trials: {len(tr_anchor)}（错 {int(tr_y.sum())}） | "
          f"测试 trials: {len(te_anchor)}（错 {int(te_y.sum())}）")

    picks = [raw.ch_names.index(c) for c in CHS if c in raw.ch_names]
    tr_ev = np.column_stack([tr_anchor, np.zeros(len(tr_anchor), int), tr_y])
    X = make_epochs(raw, tr_ev, tmin=TMIN, tmax=TMAX, picks=picks)

    det = SlidingErrPDetector(win_s=WIN_S, step_s=STEP_S)
    det.fit(X, tr_y)

    # 后半段连续 EEG（从 split 前 1s 开始，覆盖 split 附近事件）
    sig = raw.get_data(picks=picks,
                       start=max(0, split_sample - int(sfreq)),
                       stop=raw.n_times) * 1e6
    t0 = max(0, split_sample - int(sfreq))
    times, scores = det.score_continuous(sig, sfreq)
    # times 为窗起点；事件时刻 = 窗起点 + 0.2s；换算回原始样本
    ev_times = times + 0.2 + t0 / sfreq
    peaks = extract_peaks(ev_times, scores, threshold=THRESH, min_gap_s=0.8)
    print(f"滑窗数: {len(scores)} | 峰值数(>={THRESH}): {len(peaks)}")

    te_sec = te_anchor / sfreq
    err_sec = te_sec[te_y == 1]
    ok_sec = te_sec[te_y == 0]
    dur_min = (raw.n_times - t0) / sfreq / 60

    def hit_rate(events_sec):
        if len(events_sec) == 0:
            return 0, 0
        hit = sum(1 for t in events_sec if any(abs(t - p[0]) <= 0.3 for p in peaks))
        return hit, len(events_sec)

    h_err, n_err = hit_rate(err_sec)
    h_ok, n_ok = hit_rate(ok_sec)
    all_fb = te_sec
    false_peaks = [p for p in peaks if all(abs(p[0] - t) > 0.3 for t in all_fb)]
    print(f"\n== 结果（后半段 {dur_min:.1f} 分钟） ==")
    print(f"错误事件检出: {h_err}/{n_err} = {h_err/n_err:.1%}（±0.3s 内有峰值）")
    print(f"无错事件被命中: {h_ok}/{n_ok} = {h_ok/n_ok:.1%}（理想应接近 0）")
    print(f"反馈外误报峰: {len(false_peaks)} 个 = {len(false_peaks)/dur_min:.1f} 个/分钟")
    print(f"分数分布: 中位 {np.median(scores):.3f} | P95 {np.percentile(scores,95):.3f} | max {scores.max():.3f}")

    # 对照：锚点引导模式（视频先给出反馈时刻，脑电只做定向核验）
    from sklearn.metrics import balanced_accuracy_score, roc_auc_score
    te_ev = np.column_stack([te_anchor, np.zeros(len(te_anchor), int), te_y])
    Xte = make_epochs(raw, te_ev, tmin=TMIN, tmax=TMAX, picks=picks)
    proba = det.clf.predict_proba(det._features(Xte))[:, 1]
    pred = (proba >= 0.5).astype(int)
    print(f"\n== 对照：锚点引导（反馈时刻已知，时间外推测试） ==")
    print(f"balanced_acc={balanced_accuracy_score(te_y, pred):.3f} | "
          f"AUC={roc_auc_score(te_y, proba):.3f} | n={len(te_y)}")


if __name__ == "__main__":
    p = sys.argv[1] if len(sys.argv) > 1 else r"data\external\errp_hri\cursor\s02_cursor.set"
    main(p)
