"""ErrP 离线验证：ErrP-HRI cursor 场景（人观察机器犯错，与 LabPulse 同构）。

用法： python scripts/run_errp_offline.py [s02_cursor.set 路径]

事件时序（2026-11-05 实测）：S4/5/6（反馈语义码）在 S7（颜色框出现）前 ~0.215s，
即系统先发类型码、再呈现视觉反馈。被试"看到出错"的时刻以 S7 为准，
标签取 S7 之前 1s 内的 S4（无错）/ S5（人错）/ S6（机器错）。

流程：读 .set -> 1-30Hz -> 按 S7 切窗[-0.2,0.6]s -> S4/无错 vs S5+S6/错
      -> Fz/FC1/FC2/Cz ERP 特征 -> LDA 5 折交叉验证。
"""
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from labpulse.io import read_eeglab_events
from labpulse.epochs import make_epochs
from labpulse.classify import erp_features, lda_cv

TMIN, TMAX, DECIMATE = -0.2, 0.6, 4
CHS = ["Fz", "FC1", "FC2", "Cz"]


def label_before(anchor, events, ids, sfreq, lookback_s=1.0):
    """每个锚点之前 lookback_s 内出现的首个指定类型事件 id，找不到返回 None。"""
    win = int(lookback_s * sfreq)
    out = []
    for t in anchor:
        seg = events[(events[:, 0] >= t - win) & (events[:, 0] < t)]
        hit = next((e for e in seg[:, 2] if e in ids), None)
        out.append(hit)
    return np.array(out)


def main(path):
    raw, events, ev = read_eeglab_events(path)
    sfreq = raw.info["sfreq"]
    raw.filter(1.0, 30.0, fir_design="firwin", verbose=False)

    ids_err = [ev["S  5"], ev["S  6"]]
    id_machine_err = ev["S  6"]
    id_ok = ev["S  4"]

    anchor = events[events[:, 2] == ev["S  7"]][:, 0]
    lab = label_before(anchor, events, [id_ok] + ids_err, sfreq)
    valid = lab != None  # noqa: E711
    anchor, lab = anchor[valid], lab[valid]
    labels = np.isin(lab, ids_err).astype(int)
    machine = (lab == id_machine_err)
    print(f"trial 数: {len(anchor)}（S7 无对应反馈码 {int((~valid).sum())} 个）| "
          f"错误 {int(labels.sum())}（机器错 {int(machine.sum())}）vs 无错 {int((labels==0).sum())}")

    picks = [raw.ch_names.index(c) for c in CHS if c in raw.ch_names]
    X_ep = make_epochs(raw, np.column_stack([anchor, np.zeros(len(anchor), int), labels]),
                       tmin=TMIN, tmax=TMAX, picks=picks)
    print(f"epochs: {X_ep.shape} (uV) 通道 {[raw.ch_names[p] for p in picks]}")

    # 方案 1：无错 vs 全部错误（S4 vs S5+S6，论文主口径）
    res_all = lda_cv(erp_features(X_ep, DECIMATE), labels)
    print(f"[S4 vs S5+S6] balanced_acc={res_all['balanced_acc']:.3f} "
          f"auc={res_all['auc']:.3f} folds={res_all['balanced_acc_folds']}")

    # 方案 2：无错 vs 机器错误 only（S4 vs S6，最贴 LabPulse「观察设备出错」）
    keep = labels == 0 if not machine.any() else (labels == 0) | machine
    res_m = lda_cv(erp_features(X_ep[keep], DECIMATE), labels[keep])
    print(f"[S4 vs S6  ] balanced_acc={res_m['balanced_acc']:.3f} "
          f"auc={res_m['auc']:.3f} folds={res_m['balanced_acc_folds']}")

    # 差异波检验：错误 - 无错 ERP 在 Cz 应见 ErrP（~200-350ms 负偏转）
    ch_cz = picks.index(raw.ch_names.index("Cz"))
    times = np.linspace(TMIN, TMAX, X_ep.shape[2])
    diff = X_ep[labels == 1][:, ch_cz].mean(0) - X_ep[labels == 0][:, ch_cz].mean(0)
    pk = times[int(np.argmin(diff))]
    print(f"Cz 差异波(错-无错)最小值 {diff.min():.2f} uV @ {pk*1000:.0f} ms"
          f"（ErrP 预期 200-350ms 负偏转）")


if __name__ == "__main__":
    p = sys.argv[1] if len(sys.argv) > 1 else r"data\external\errp_hri\cursor\s02_cursor.set"
    main(p)
