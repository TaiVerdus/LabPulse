"""只用 ErrP-HRI 公开数据训练演示/基准模型（不是个人模型）。

用法： python scripts/train_errp_model.py --set data/external/errp_hri/cursor/s02_cursor.set --out outputs/model
产物： errp_lda.pkl（模型+通道+参数）、metrics.json

边界（2026-11 用户定稿）：
- 这是 `model_scope=public_demo`，只用于演示、回归验证和公开数据基准；
- **不能**用于真实个人实验的 ErrP 结论；
- 个人模型必须用 scripts/train_personal_model.py，只用用户自己的数据从头训练。
"""
import argparse
import json
import pickle
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from labpulse.io import read_eeglab_events
from labpulse.epochs import make_epochs
from labpulse.detect import SlidingErrPDetector

CHS = ["Fz", "FC1", "FC2", "Cz"]
TMIN, TMAX = -0.2, 0.6


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--set", default=r"data\external\errp_hri\cursor\s02_cursor.set")
    ap.add_argument("--out", default=r"outputs\model")
    args = ap.parse_args()

    raw, events, ev = read_eeglab_events(args.set)
    sfreq = raw.info["sfreq"]
    raw.filter(1.0, 30.0, fir_design="firwin", verbose=False)
    ids_err = [ev["S  5"], ev["S  6"]]
    anchor = events[events[:, 2] == ev["S  7"]][:, 0]
    lab = []
    for t in anchor:
        seg = events[(events[:, 0] >= t - int(sfreq)) & (events[:, 0] < t)]
        lab.append(next((e for e in seg[:, 2] if e in [ev["S  4"]] + ids_err), None))
    lab = np.array(lab)
    ok = lab != None  # noqa: E711
    anchor, labels = anchor[ok], np.isin(lab[ok], ids_err).astype(int)

    picks = [raw.ch_names.index(c) for c in CHS]
    evs = np.column_stack([anchor, np.zeros(len(anchor), int), labels])
    X = make_epochs(raw, evs, tmin=TMIN, tmax=TMAX, picks=picks)

    det = SlidingErrPDetector(win_s=0.8, step_s=0.1)
    det.fit(X, labels)

    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    payload = {
        "detector": det,
        "channels": CHS,
        "sfreq_model": sfreq,
        "tmin": TMIN, "tmax": TMAX,
        "trained_on": "ErrP-HRI s02_cursor（公开数据，500 trials）",
        "model_scope": "public_demo",
        "note": "公开演示/基准模型；不得用于真实个人实验结论",
    }
    with open(out / "errp_lda.pkl", "wb") as f:
        pickle.dump(payload, f)
    (out / "metrics.json").write_text(json.dumps({
        "n_trials": int(len(labels)), "n_error": int(labels.sum()),
        "validation": "见 scripts/run_detection_validation.py（时间外推 AUC≈0.84）",
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"模型已保存: {out / 'errp_lda.pkl'}（trials={len(labels)}, 错={int(labels.sum())}）")


if __name__ == "__main__":
    main()
