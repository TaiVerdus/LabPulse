"""脑电复盘核验：质检 qc / 候选时刻定向核验 verify / 全段辅助扫描 scan。

用法（在本仓库根目录）：
  python scripts/review_eeg.py qc    --txt <OpenBCI.txt>
  python scripts/review_eeg.py verify --txt <OpenBCI.txt> --model outputs/model/errp_lda.pkl ^
      --channels 0,1,2,3 --times-rel 12.5,47.0,93.2 --require-scope public_demo
  python scripts/review_eeg.py verify --txt <个人脑电.txt> --model outputs/personal_model/personal_errp_lda.pkl ^
      --channels 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15 ^
      --times-rel 12.5,47.0 --require-scope personal

--times-rel：候选事件在脑电文件内的相对秒（事件=被试看到出错的时刻）。
--channels：本机 EXG 通道索引（0-15）。公开演示模型按 [Fz,FC1,FC2,Cz] 顺序；
            个人模型使用训练时记录的 EXG 通道及顺序。
--require-scope：强制校验模型用途，防止把公开演示模型误用到真实个人数据。
"""
import argparse
import json
import pickle
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from labpulse.io import read_openbci_txt
from labpulse.align import alignment_quality
from labpulse.detect import extract_peaks


def load_filtered(path):
    raw, meta = read_openbci_txt(path)
    raw.filter(1.0, 30.0, fir_design="firwin", verbose=False)
    return raw, meta


def acquisition_times(meta, n_rows, sfreq):
    """每行对应的采集时间；旧数据无计数器元数据时退化为行号时间。"""
    if "sample_time_s" in meta:
        return np.asarray(meta["sample_time_s"], dtype=float)
    return np.arange(n_rows, dtype=float) / sfreq


def eeg_time_to_row(t_s, acq):
    """采集时间（含跳号间隔）→ 最近的实际存储行。"""
    if t_s < acq[0] or t_s > acq[-1]:
        return None
    j = int(np.searchsorted(acq, t_s))
    cand = [k for k in (j - 1, j) if 0 <= k < len(acq)]
    return int(min(cand, key=lambda k: abs(acq[k] - t_s)))


def load_model(path, required_scope=None):
    with open(path, "rb") as f:
        payload = pickle.load(f)
    scope = payload.get("model_scope", "public_demo")
    if required_scope and scope != required_scope:
        raise SystemExit(
            f"模型用途不匹配：需要 {required_scope}，实际 {scope}。"
            "公开演示模型不能用于真实个人实验结论。"
        )
    return payload, scope


def qc(args):
    raw, meta = read_openbci_txt(args.txt)
    eeg = raw.get_data()  # µV
    sfreq = raw.info["sfreq"]
    acq = acquisition_times(meta, raw.n_times, sfreq)
    info = {
        "sfreq": sfreq,
        "n_channels": len(raw.ch_names),
        "duration_s": round(float(acq[-1] + 1 / sfreq), 3),
        "stored_row_duration_s": round(raw.n_times / sfreq, 3),
        "estimated_missing_samples": meta.get("estimated_missing_samples"),
        "duplicate_sample_steps": meta.get("duplicate_sample_steps"),
        "marker_onsets": meta["marker_onsets"],
        "timestamp_quality": alignment_quality(meta["computer_timestamps"]),
        "channels": [],
    }
    for i, name in enumerate(raw.ch_names):
        x = eeg[i]
        info["channels"].append({
            "name": name,
            "median_abs_uV": round(float(np.median(np.abs(x))), 1),
            "p95_abs_uV": round(float(np.percentile(np.abs(x), 95)), 1),
            "near_saturated_frac": round(float(np.mean(np.abs(x) > 180000)), 3),
            "flatline": bool(np.std(x) < 0.5),
        })
    print(json.dumps(info, ensure_ascii=False, indent=2))


def _verify_windows(raw, det, times_rel, row_times=None):
    """对候选时刻取 [-0.2,+0.6]s 窗并打分；返回 [(t, score|None, reason)]。

    row_times 是候选时刻映射到“原始行号”的时间；重采样后仍按这个行号换算，
    避免把展开采样时间误当成文件行号。
    """
    sfreq = raw.info["sfreq"]
    eeg = raw.get_data() * 1.0  # 已是 µV
    # 窗 [-0.2, +0.6]s 含端点（与 mne epochs 一致），总长 int(0.8*sfreq)+1，
    # 与训练/检测器特征长度严格对齐
    w_pre = int(round(0.2 * sfreq))
    w_post = int(round(0.6 * sfreq))
    out = []
    for k, t in enumerate(times_rel):
        t_row = row_times[k] if row_times is not None else t
        if t_row is None:
            out.append((t, None, "换算后超出脑电记录范围"))
            continue
        c = int(round(t_row * sfreq))
        if c - w_pre < 0 or c + w_post + 1 > raw.n_times:
            out.append((t, None, "窗超出数据范围"))
            continue
        win = eeg[:, c - w_pre:c + w_post + 1][None, :, :]
        score = float(det.clf.predict_proba(det._features(win))[0, 1])
        out.append((t, score, ""))
    return out


def verify(args):
    payload, scope = load_model(args.model, args.require_scope)
    det = payload["detector"]
    raw, meta = load_filtered(args.txt)
    chs = [int(x) for x in args.channels.split(",")]
    expected = len(payload.get("channels", []))
    if expected and len(chs) != expected:
        raise SystemExit(
            f"通道数不匹配：模型需要 {expected} 个（{payload['channels']}），"
            f"实际给 {len(chs)} 个。请按训练时的通道和顺序传 --channels。"
        )
    print(f"# 模型用途：{scope}；通道：{payload.get('channels')}")
    acq = acquisition_times(meta, raw.n_times, raw.info["sfreq"])
    times = [float(x) for x in args.times_rel.split(",")]
    rows = [eeg_time_to_row(t, acq) for t in times]
    orig_sfreq = raw.info["sfreq"]
    row_times = [None if r is None else r / orig_sfreq for r in rows]
    if raw.info["sfreq"] != payload["sfreq_model"]:
        raw.resample(payload["sfreq_model"], verbose=False)
    raw.pick([raw.ch_names[i] for i in chs])
    sfreq = raw.info["sfreq"]

    # 段落内自校准背景分布：绝对概率跨设备/被试会漂移，
    # 「高于全段百分之几」是更稳健的相对证据（2026-11-05 合成数据实测确认）
    eeg = raw.get_data()
    _, bg_scores = det.score_continuous(eeg, sfreq)

    for t, score, reason in _verify_windows(raw, det, times, row_times):
        if score is None:
            print(f"t={t:.2f}s -> 无法核验（{reason}）")
            continue
        pct = float((bg_scores < score).mean() * 100) if len(bg_scores) else float("nan")
        if score >= 0.5 and pct >= 95:
            verdict = "脑电支持疑似出错"
        elif pct >= 95:
            verdict = "分数相对全段显著偏高（绝对分数未达阈值，需谨慎）"
        else:
            verdict = "脑电未见典型 ErrP"
        print(f"t={t:.2f}s -> P(ErrP)={score:.3f}（高于全段 {pct:.1f}% 时间点）-> {verdict}")


def scan(args):
    payload, scope = load_model(args.model, args.require_scope)
    det = payload["detector"]
    raw, meta = load_filtered(args.txt)
    chs = [int(x) for x in args.channels.split(",")]
    expected = len(payload.get("channels", []))
    if expected and len(chs) != expected:
        raise SystemExit(
            f"通道数不匹配：模型需要 {expected} 个，实际给 {len(chs)} 个。"
        )
    print(f"# 模型用途：{scope}；通道：{payload.get('channels')}")
    acq = acquisition_times(meta, raw.n_times, raw.info["sfreq"])
    orig_sfreq = raw.info["sfreq"]
    if raw.info["sfreq"] != payload["sfreq_model"]:
        raw.resample(payload["sfreq_model"], verbose=False)
    raw.pick([raw.ch_names[i] for i in chs])
    sig = raw.get_data()
    times, scores = det.score_continuous(sig, raw.info["sfreq"])
    peaks = extract_peaks(times + 0.2, scores, threshold=args.threshold)
    print(f"# 辅助扫描高分段（阈值 {args.threshold}，误报率高，仅供人工复核）")
    for t, s in peaks:
        row = min(int(round(t * orig_sfreq)), len(acq) - 1)
        print(f"t={acq[row]:.2f}s score={s:.3f}")


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ["qc", "verify", "scan"]:
        p = sub.add_parser(name)
        p.add_argument("--txt", required=True)
        if name != "qc":
            p.add_argument("--model", required=True)
            p.add_argument("--channels", required=True)
            p.add_argument("--require-scope", choices=["public_demo", "personal"],
                           default=None,
                           help="强制校验模型用途，防止公开模型误用于个人数据")
        if name == "verify":
            p.add_argument("--times-rel", required=True)
        if name == "scan":
            p.add_argument("--threshold", type=float, default=0.7)
    args = ap.parse_args()
    {"qc": qc, "verify": verify, "scan": scan}[args.cmd](args)
