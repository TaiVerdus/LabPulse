#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把「已核验的脑电疑点」导出为训练集（npz）。

标签口径：
- error（确认有误）→ 1：该反馈窗口里被试确实出现「察觉异常」
- clear（未发现错误）→ 0：该反馈窗口没有观察到异常
- insufficient（证据不足）→ 跳过，不当作负样本

只取 source="eeg" 且带 eeg_time_s 的疑点；视频疑点不参与 ErrP 训练。
窗口固定 [-0.2, +0.6] s（1000 Hz 下 801 点），与推理端一致。

用法：
  python analysis/errp_dataset.py --reviews LabPulse/reviews \
      --out LabPulse/models/errp_dataset.npz
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

from errp_io import EegReadError, bandpass, read_eeg, resample_to  # noqa: E402

TARGET_SFREQ = 1000.0
PRE_S = 0.2
POST_S = 0.6
WIN = int(round((PRE_S + POST_S) * TARGET_SFREQ)) + 1  # 801，与 SlidingErrPDetector 一致
LABELS = {"error": 1, "clear": 0}


def pick_channels(names: list[str]) -> tuple[list[int] | None, list[str], str | None]:
    wanted = [f"EXG{i}" for i in range(16)]
    if all(name in names for name in wanted):
        return [names.index(name) for name in wanted], wanted, None
    if len(names) >= 16:
        return list(range(16)), list(names[:16]), "未找到完整 EXG0–15，按前 16 通道取用"
    return None, list(names), f"通道不足 16（实际 {len(names)}）"


def load_verifications(review: Path) -> dict:
    path = review / "_verifications.json"
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return {}
    items = data.get("items")
    return items if isinstance(items, dict) else {}


def main() -> int:
    ap = argparse.ArgumentParser(description="导出 ErrP 训练集")
    ap.add_argument("--reviews", default=str(ROOT / "reviews"))
    ap.add_argument("--out", default=str(ROOT / "models" / "errp_dataset.npz"))
    ap.add_argument("--summary", default=None, help="摘要 JSON；默认与 npz 同名 .json")
    ap.add_argument("--only", default=None, help="只处理指定复盘编号")
    args = ap.parse_args()

    reviews_dir = Path(args.reviews)
    out = Path(args.out)
    summary_path = Path(args.summary) if args.summary else out.with_suffix(".json")

    x_rows: list[np.ndarray] = []
    y_rows: list[int] = []
    meta: list[dict] = []
    channels: list[str] | None = None
    skipped: list[dict] = []
    warnings: list[str] = []

    for review in sorted(p for p in reviews_dir.iterdir() if p.is_dir()) if reviews_dir.is_dir() else []:
        if args.only and review.name != args.only:
            continue
        findings_path = review / "findings.json"
        if not findings_path.is_file():
            continue
        try:
            doc = json.loads(findings_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            skipped.append({"review": review.name, "reason": "findings.json 无法读取"})
            continue
        verdicts = load_verifications(review)
        if not verdicts:
            continue
        eeg_rel = (doc.get("eeg") or {}).get("file")
        if not eeg_rel or not Path(eeg_rel).is_file():
            skipped.append({"review": review.name, "reason": "缺脑电文件"})
            continue

        signal = None
        sfreq = None
        review_channels: list[str] = []
        for finding in doc.get("findings") or []:
            if finding.get("source") != "eeg":
                continue
            verdict = (verdicts.get(str(finding.get("id"))) or {}).get("verdict")
            if verdict not in LABELS:
                continue
            try:
                center_s = float(finding.get("eeg_time_s"))
            except (TypeError, ValueError):
                continue
            if signal is None:
                try:
                    loaded = read_eeg(str(eeg_rel))
                except (EegReadError, OSError, ValueError) as exc:
                    skipped.append({"review": review.name, "reason": f"脑电读取失败：{exc}"})
                    break
                idx, review_channels, note = pick_channels(loaded["channels"])
                if idx is None:
                    skipped.append({"review": review.name, "reason": note or "通道不可用"})
                    break
                if note:
                    warnings.append(f"{review.name}：{note}")
                data = bandpass(loaded["data"][idx], float(loaded["sfreq"]))
                signal, sfreq = resample_to(data, float(loaded["sfreq"]), TARGET_SFREQ)
                channels = channels or review_channels
                if review_channels != channels:
                    skipped.append({"review": review.name, "reason": "通道顺序与其他复盘不一致"})
                    signal = None
                    break

            center = int(round(center_s * sfreq))
            pre = int(round(PRE_S * sfreq))
            post = int(round(POST_S * sfreq))
            if center - pre < 0 or center + post >= signal.shape[1]:
                skipped.append({"review": review.name, "finding": finding.get("id"),
                                "reason": "窗口超出脑电范围"})
                continue
            window = signal[:, center - pre:center + post + 1]
            if window.shape[1] != WIN:
                skipped.append({"review": review.name, "finding": finding.get("id"),
                                "reason": f"窗口长度 {window.shape[1]} ≠ {WIN}"})
                continue
            x_rows.append(window.astype(np.float32))
            y_rows.append(LABELS[verdict])
            meta.append({"review": review.name, "finding": finding.get("id"),
                         "verdict": verdict, "eeg_time_s": round(center_s, 3)})

    summary = {
        "ok": bool(x_rows),
        "samples": len(y_rows),
        "positives": int(sum(y_rows)),
        "negatives": int(len(y_rows) - sum(y_rows)),
        "channels": channels or [],
        "sfreq": TARGET_SFREQ,
        "window_s": [-PRE_S, POST_S],
        "skipped": skipped,
        "warnings": warnings,
        "note": "error→1，clear→0，insufficient 不参与；视频疑点不参与 ErrP 训练。",
    }
    if not x_rows:
        summary["reason"] = ("还没有「已核验」的脑电疑点；先在网页把可疑窗口判为确认有误/未发现错误，"
                             "并确认核验结果已同步到复盘目录。")
        summary_path.parent.mkdir(parents=True, exist_ok=True)
        summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(summary, ensure_ascii=False))
        return 0

    out.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out,
        X=np.stack(x_rows),
        y=np.asarray(y_rows, dtype=np.int64),
        channels=np.asarray(channels),
        sfreq=TARGET_SFREQ,
    )
    summary["out"] = str(out)
    summary["items"] = meta
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    raise SystemExit(main())
