#!/usr/bin/env python
"""训练合成演示模型 models/demo_errp_lda.pkl（model_scope=synthetic_demo）。

只用于验证「上传 → 候选 → 跳转」链路；不得用于真实个人结论。
个人模型请用旧仓库的 scripts/train_personal_model.py 训练，
产出 models/personal_errp_lda.pkl（分析脚本会优先选它）。
"""
from __future__ import annotations

import json
import pickle
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
from sklearn.metrics import balanced_accuracy_score, roc_auc_score

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import errp_synthetic as syn  # noqa: E402
from errp_detector import SlidingErrPDetector  # noqa: E402
from errp_io import bandpass  # noqa: E402

N_BINS = 12
OUT = HERE.parent / "models" / "demo_errp_lda.pkl"


def build(n: int, rng: np.random.Generator) -> tuple[np.ndarray, np.ndarray]:
    labels = np.array([0, 1] * (n // 2))
    rng.shuffle(labels)
    # 与推理端一致：先做 1–30 Hz 零相位滤波，再提特征
    epochs = np.stack([bandpass(syn.make_epoch(rng, bool(y)), syn.SFREQ) for y in labels])
    return epochs, labels


def main() -> int:
    rng = np.random.default_rng(20261123)
    x_train, y_train = build(900, rng)
    x_test, y_test = build(300, rng)

    detector = SlidingErrPDetector(win_s=0.8, step_s=0.1, baseline_ratio=0.25,
                                   feature_mode="bins", n_bins=N_BINS)
    detector.fit(x_train, y_train)

    scores = detector.clf.predict_proba(detector._features(x_test))[:, 1]
    pred = (scores >= 0.5).astype(int)
    metrics = {
        "auc": round(float(roc_auc_score(y_test, scores)), 3),
        "balanced_accuracy": round(float(balanced_accuracy_score(y_test, pred)), 3),
        "n_train": int(len(y_train)),
        "n_test": int(len(y_test)),
        "score_normal_median": round(float(np.median(scores[y_test == 0])), 3),
        "score_errp_median": round(float(np.median(scores[y_test == 1])), 3),
    }

    payload = {
        "detector": detector,
        "channels": [f"EXG{i}" for i in range(syn.N_CHANNELS)],
        "sfreq_model": syn.SFREQ,
        "tmin": -syn.PRE_S,
        "tmax": syn.POST_S,
        "model_scope": "synthetic_demo",
        "feature_mode": "bins",
        "n_bins": N_BINS,
        "trained_on": "程序生成的合成波形（errp_synthetic.py，seed=20261123）",
        "setup_id": "synthetic-demo",
        "trained_at": datetime.now().strftime("%Y%m%d_%H%M%S"),
        "counts": {"train": int(len(y_train)), "test": int(len(y_test))},
        "metrics": metrics,
        "note": "合成演示模型：只验证网页与技能链路，不能用于真实个人数据结论；"
                "个人模型须用本人数据单独训练。",
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with open(OUT, "wb") as f:
        pickle.dump(payload, f)

    print(json.dumps({"saved": str(OUT), "metrics": metrics}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
