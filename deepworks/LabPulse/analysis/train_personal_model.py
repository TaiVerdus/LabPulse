#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""用核验累积的数据训练个人 ErrP 模型（models/personal_errp_lda.pkl）。

样本来自 `analysis/errp_dataset.py` 的 npz；标签：
error→1（确认有误），clear→0（未发现错误）。样本太少时拒绝训练，
避免用个位数样本给出不可靠的模型。

用法：
  python analysis/train_personal_model.py --dataset LabPulse/models/errp_dataset.npz
"""
from __future__ import annotations

import argparse
import json
import pickle
import sys
from datetime import datetime
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

from errp_detector import SlidingErrPDetector  # noqa: E402

try:
    from sklearn.metrics import roc_auc_score
    from sklearn.model_selection import StratifiedKFold
except Exception:  # noqa: BLE001
    roc_auc_score = None
    StratifiedKFold = None


def make_detector(n_bins: int) -> SlidingErrPDetector:
    return SlidingErrPDetector(win_s=0.8, step_s=0.1, baseline_ratio=0.25,
                               feature_mode="bins", n_bins=n_bins)


def main() -> int:
    ap = argparse.ArgumentParser(description="训练个人 ErrP 模型")
    ap.add_argument("--dataset", default=str(ROOT / "models" / "errp_dataset.npz"))
    ap.add_argument("--out", default=str(ROOT / "models" / "personal_errp_lda.pkl"))
    ap.add_argument("--min-samples", type=int, default=16)
    ap.add_argument("--min-per-class", type=int, default=6)
    ap.add_argument("--n-bins", type=int, default=12)
    ap.add_argument("--seed", type=int, default=20261123)
    args = ap.parse_args()

    path = Path(args.dataset)
    if not path.is_file():
        print(json.dumps({"ok": False, "reason": f"找不到训练集：{path}；先运行 errp_dataset.py"},
                         ensure_ascii=False))
        return 3
    data = np.load(path, allow_pickle=False)
    x = data["X"]
    y = data["y"].astype(int)
    channels = [str(c) for c in data["channels"]] if "channels" in data else [f"EXG{i}" for i in range(x.shape[1])]
    sfreq = float(data["sfreq"]) if "sfreq" in data else 1000.0

    n_pos = int((y == 1).sum())
    n_neg = int((y == 0).sum())
    counts = {"total": int(len(y)), "positive": n_pos, "negative": n_neg}
    if len(y) < args.min_samples or n_pos < args.min_per_class or n_neg < args.min_per_class:
        print(json.dumps({
            "ok": False,
            "reason": (f"样本不足：共 {len(y)}（正 {n_pos} / 负 {n_neg}），"
                       f"至少需要 {args.min_samples} 条且每类 ≥ {args.min_per_class}。"),
            "counts": counts,
            "next": "继续在网页核验脑电疑点，结果会自动累积到复盘目录，再重新导出训练集。",
        }, ensure_ascii=False))
        return 3

    if x.ndim != 3 or x.shape[2] != 801:
        print(json.dumps({"ok": False, "reason": f"训练集形状异常：{x.shape}（应为 n×ch×801）"},
                         ensure_ascii=False))
        return 2

    cv_auc = None
    cv_folds = 0
    if StratifiedKFold is not None and roc_auc_score is not None:
        folds = min(5, n_pos, n_neg)
        if folds >= 3:
            scores = []
            splitter = StratifiedKFold(n_splits=folds, shuffle=True, random_state=args.seed)
            for train_idx, test_idx in splitter.split(x, y):
                if len(set(y[train_idx])) < 2:
                    continue
                det = make_detector(args.n_bins).fit(x[train_idx], y[train_idx])
                proba = det.clf.predict_proba(det._features(x[test_idx]))[:, 1]
                if len(set(y[test_idx])) >= 2:
                    scores.append(float(roc_auc_score(y[test_idx], proba)))
            if scores:
                cv_folds = len(scores)
                cv_auc = round(float(np.mean(scores)), 3)

    detector = make_detector(args.n_bins).fit(x, y)
    mask = detector.clf.classes_ == 1
    payload = {
        "detector": detector,
        "channels": channels,
        "sfreq_model": sfreq,
        "tmin": -0.2,
        "tmax": 0.6,
        "model_scope": "personal",
        "feature_mode": "bins",
        "n_bins": args.n_bins,
        "setup_id": "personal-default",
        "trained_on": f"复盘核验样本（n={len(y)}，正 {n_pos} / 负 {n_neg}）",
        "trained_at": datetime.now().strftime("%Y%m%d_%H%M%S"),
        "counts": counts,
        "metrics": {
            "cv_auc": cv_auc,
            "cv_folds": cv_folds,
            "class_balance": round(n_pos / max(1, len(y)), 3),
            "n_samples": int(len(y)),
        },
        "note": ("仅在确认有误/未发现错误的脑电窗口上训练；证据不足的窗口不参与。"
                 "样本量仍小，模型只作辅助线索，必须人工核验。"),
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    with open(out, "wb") as fh:
        pickle.dump(payload, fh)

    print(json.dumps({
        "ok": True,
        "saved": str(out),
        "counts": counts,
        "cv_auc": cv_auc,
        "cv_folds": cv_folds,
        "note": "之后的事件模式会自动优先使用 models/personal_errp_lda.pkl。",
    }, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    raise SystemExit(main())
