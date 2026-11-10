"""个人 ErrP 模型训练入口：只用用户自己的数据，与公开演示模型隔离。

用法：
  # 只做数据审查，不训练
  python scripts/train_personal_model.py --session sessions/2026-11-11_NO.03/session.json \
      --test-segment 2026-11-11_NO.03:seg2 --prepare-only

  # 审查通过后训练（可重复 --session 合并多场同 setup_id 数据）
  python scripts/train_personal_model.py --session ... --test-segment ... \
      --out outputs/personal_model

铁律：
- 不读取 ErrP-HRI 或任何 data/external 下的公开数据；
- 测试段完全不参与拟合、阈值选择或特征选择；
- 对齐未确认、信号明显异常、事件记不清、两类样本不足时，不产出模型，
  只写缺口报告。
"""
from __future__ import annotations

import argparse
import json
import pickle
import sys
from datetime import datetime
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.metrics import (
    balanced_accuracy_score, confusion_matrix, roc_auc_score,
)

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from labpulse.personal import (  # noqa: E402
    build_personal_dataset, load_session, split_test_segment, train_personal_detector,
)

N_BINS = 8


def _safe_text(value):
    return str(value).replace("|", "／").replace("\n", " ")


def _bootstrap_ci(y, scores, n_boot=500, seed=42):
    rng = np.random.default_rng(seed)
    aucs, bacs = [], []
    n = len(y)
    for _ in range(n_boot):
        idx = rng.integers(0, n, n)
        yy = y[idx]
        if len(np.unique(yy)) < 2:
            continue
        ss = scores[idx]
        aucs.append(roc_auc_score(yy, ss))
        bacs.append(balanced_accuracy_score(yy, (ss >= 0.5).astype(int)))
    def ci(values):
        if not values:
            return None
        return [round(float(np.percentile(values, 2.5)), 3),
                round(float(np.percentile(values, 97.5)), 3)]
    return ci(aucs), ci(bacs)


def evaluate(y, scores):
    pred = (scores >= 0.5).astype(int)
    cm = confusion_matrix(y, pred, labels=[0, 1])
    tn, fp, fn, tp = cm.ravel()
    metrics = {
        "n_test": int(len(y)),
        "n_test_normal": int(np.sum(y == 0)),
        "n_test_abnormal": int(np.sum(y == 1)),
        "balanced_accuracy": round(float(balanced_accuracy_score(y, pred)), 3),
        "auc": round(float(roc_auc_score(y, scores)), 3),
        "sensitivity": round(float(tp / (tp + fn)), 3) if tp + fn else None,
        "specificity": round(float(tn / (tn + fp)), 3) if tn + fp else None,
        "confusion_matrix": {"tn": int(tn), "fp": int(fp), "fn": int(fn), "tp": int(tp)},
        "score_normal_median": round(float(np.median(scores[y == 0])), 3),
        "score_abnormal_median": round(float(np.median(scores[y == 1])), 3),
    }
    metrics["auc_95ci"], metrics["balanced_accuracy_95ci"] = _bootstrap_ci(y, scores)
    return metrics


def _status_payload(status, result, args, out, model_path=None, metrics=None):
    payload = {
        "status": status,
        "created": datetime.now().isoformat(timespec="seconds"),
        "model_scope": "personal",
        "model_path": str(model_path) if model_path else None,
        "test_segment": f"{args.test_segment}" if args.test_segment else None,
        "data_only": "用户个人采集数据；未使用公开数据集",
        "counts": result.get("counts", {}),
        "deficits": result.get("deficits", {}),
        "blocking": result.get("blocking", []),
        "setup_id": result.get("setup_id", ""),
        "channels": result.get("channels", []),
    }
    if metrics:
        payload["test_metrics"] = metrics
    (out / "training_status.json").write_text(
        json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    return payload


def write_report(out, status, result, args, metrics=None, model_path=None):
    counts = result.get("counts", {})
    records = result.get("records", [])
    status_label = {
        "trained": "已训练",
        "ready": "数据检查通过（尚未训练）",
    }.get(status, "未训练（数据门槛未通过）")
    lines = [
        "# 个人 ErrP 模型训练报告",
        "",
        f"- 生成时间：{datetime.now():%Y-%m-%d %H:%M:%S}",
        f"- 状态：**{status_label}**",
        "- 数据范围：仅使用用户个人采集数据；未读取公开 ErrP-HRI 或任何 `data/external` 数据。",
        f"- 独立测试段：`{args.test_segment or '未指定'}`（不参与训练或调参）",
        f"- 最低门槛：训练每类 {args.min_train_per_class} 个、测试每类 {args.min_test_per_class} 个有效事件。",
        "",
        "## 数据源与接线",
        "",
    ]
    for s in result.get("sessions", []):
        lines += [
            f"### {s['session_id']}",
            "",
            f"- 脑电：`{s['eeg_file']}`",
            f"- 事件表：`{s['events_file']}`",
            f"- setup_id：`{s.get('setup_id') or '缺失'}`",
            f"- 事件数：{s['n_events']}；对齐人工确认：{'是' if s['alignment_reviewed'] else '否'}",
            "- markers：" + (
                "，".join(f"{k}={v:.3f}s" for k, v in s["markers"].items())
                if s["markers"] else "无"
            ),
        ]
        for seg in s["segments"]:
            lines.append(
                f"- 视频段 {seg['id']}：marker {seg['marker']}，"
                f"锚点视频 {seg['anchor_video_s']:.3f}s，时长 {seg['duration_s']:.3f}s"
            )
        lines.append("")

    lines += [
        "## 有效样本",
        "",
        "| 数据集 | 正常 | 异常 |",
        "|---|---:|---:|",
        f"| 训练段 | {counts.get('train_normal', 0)} | {counts.get('train_abnormal', 0)} |",
        f"| 测试段 | {counts.get('test_normal', 0)} | {counts.get('test_abnormal', 0)} |",
        "",
    ]
    if result.get("blocking"):
        lines += [
            "## 缺口与下一次怎么补",
            "",
        ]
        lines += [f"- {x}" for x in result["blocking"]]
        deficits = result.get("deficits", {})
        if any(deficits.values()):
            lines += [
                "",
                f"- 还缺：训练正常 **{deficits.get('train_normal', 0)}** 个、"
                f"训练异常 **{deficits.get('train_abnormal', 0)}** 个；"
                f"测试正常 **{deficits.get('test_normal', 0)}** 个、"
                f"测试异常 **{deficits.get('test_abnormal', 0)}** 个。",
                "- 下一次优先补数量不足的那一类，并保留独立段作为测试；"
                "不要把测试段的事件挪进训练。",
            ]
        else:
            lines += ["- 当前不是样本数量问题，请先修复上面的对齐、接线或信号问题。"]

    excluded = [r for r in records if not r.get("usable")]
    if excluded:
        lines += [
            "",
            "## 已标出的不可用事件",
            "",
            "| 事件 | 段 | 标签 | 原因 |",
            "|---|---|---|---|",
        ]
        for r in excluded[:120]:
            reason = "；".join(r.get("reasons") or ["未知"])
            lines.append(
                f"| {_safe_text(r['event_id'])} | {_safe_text(r['segment'])} | "
                f"{r.get('label') if r.get('label') is not None else '—'} | {_safe_text(reason)} |"
            )
        if len(excluded) > 120:
            lines.append(f"| … | | | 另有 {len(excluded) - 120} 条见 events_review.csv |")

    if status == "trained" and metrics:
        lines += [
            "",
            "## 独立测试段结果",
            "",
            f"- AUC：**{metrics['auc']:.3f}**"
            + (f"（95% CI {metrics['auc_95ci'][0]:.3f}–{metrics['auc_95ci'][1]:.3f}）"
               if metrics.get("auc_95ci") else ""),
            f"- Balanced accuracy：**{metrics['balanced_accuracy']:.3f}**"
            + (f"（95% CI {metrics['balanced_accuracy_95ci'][0]:.3f}–"
               f"{metrics['balanced_accuracy_95ci'][1]:.3f}）"
               if metrics.get("balanced_accuracy_95ci") else ""),
            f"- 敏感度：{metrics['sensitivity']}；特异度：{metrics['specificity']}",
            f"- 混淆矩阵：TN={metrics['confusion_matrix']['tn']}，"
            f"FP={metrics['confusion_matrix']['fp']}，"
            f"FN={metrics['confusion_matrix']['fn']}，"
            f"TP={metrics['confusion_matrix']['tp']}",
            f"- 正常/异常分数中位数：{metrics['score_normal_median']:.3f} / "
            f"{metrics['score_abnormal_median']:.3f}",
            "",
            "## 模型文件",
            "",
            f"- `{model_path}`",
            "- 该模型只适用于同一设备、同一接线版本（setup_id）和尽量一致的佩戴位置。",
        ]

    lines += [
        "",
        "## 限制",
        "",
        "1. 这是个人被试内模型，不能外推到其他人、其他接线或其他任务。",
        "2. 测试段是独立段，但仍可能受当天状态、电极漂移和事件分布影响；AUC 不是临床结论。",
        "3. 标记 7/4/6 只用于时间对齐，绝不作为正常/异常标签。",
        "4. 视频仍是主证据；脑电缺失、对齐不确定或质量不合格时，报告必须保留视频疑点并写“脑电无法判断”。",
    ]
    (out / "training_report.md").write_text("\n".join(lines), encoding="utf-8")
    # 逐事件审查表：只含时间和标签，不含原始脑电/视频
    pd.DataFrame(records).to_csv(out / "events_review.csv", index=False, encoding="utf-8-sig")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--session", action="append", required=True,
                    help="session.json，可重复传入多场同 setup_id 数据")
    ap.add_argument("--test-segment", required=True,
                    help="独立测试段，格式 session_id:segment_id")
    ap.add_argument("--out", default=r"outputs\personal_model")
    ap.add_argument("--prepare-only", action="store_true", help="只审查数据，不训练")
    ap.add_argument("--min-train-per-class", type=int, default=80)
    ap.add_argument("--min-test-per-class", type=int, default=25)
    ap.add_argument("--max-p95-uv", type=float, default=500.0,
                    help="滤波后单通道 P95 超过此值视为大幅伪迹")
    ap.add_argument("--max-noisy-channels", type=int, default=2,
                    help="单个窗口达到此数量的高幅通道时排除该事件")
    args = ap.parse_args()

    sessions = [load_session(p) for p in args.session]
    for s in sessions:
        source = Path(s["eeg_file"]).as_posix().lower()
        if source.endswith(".set") or "/data/external/" in source:
            raise SystemExit("拒绝训练：个人模型只能使用用户自己的 OpenBCI 数据，不能混入公开数据集。")
    test_segment = split_test_segment(args.test_segment, sessions)
    if test_segment is None:
        session_ids = [s["session_id"] for s in sessions]
        raise SystemExit(
            f"测试段 {args.test_segment!r} 无法唯一解析；请用 session_id:segment_id。"
            f" 当前会话：{session_ids}"
        )

    result = build_personal_dataset(
        sessions, test_segment=test_segment,
        min_train_per_class=args.min_train_per_class,
        min_test_per_class=args.min_test_per_class,
        max_p95_uv=args.max_p95_uv,
        max_noisy_channels=args.max_noisy_channels,
    )
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)

    print("个人数据审查：", json.dumps(result["counts"], ensure_ascii=False))
    if result["blocking"]:
        print("未通过训练门槛：")
        for x in result["blocking"]:
            print(" -", x)
        status = "blocked"
        _status_payload(status, result, args, out)
        write_report(out, status, result, args)
        print(f"未训练；缺口报告已写入 {out / 'training_report.md'}")
        return 2

    if args.prepare_only:
        status = "ready"
        _status_payload(status, result, args, out)
        write_report(out, status, result, args)
        print(f"数据检查通过（未训练）；报告 {out / 'training_report.md'}")
        return 0

    det = train_personal_detector(result, n_bins=N_BINS)
    scores = det.clf.predict_proba(
        det._features(result["X_test"])
    )[:, 1]
    metrics = evaluate(result["y_test"], scores)
    trained_at = datetime.now().strftime("%Y%m%d_%H%M%S")
    model_path = out / "personal_errp_lda.pkl"
    payload = {
        "detector": det,
        "channels": result["channels"],
        "sfreq_model": 1000.0,
        "tmin": -0.2,
        "tmax": 0.6,
        "model_scope": "personal",
        "feature_mode": "bins",
        "n_bins": N_BINS,
        "trained_on": "用户个人采集数据（仅个人数据，未混入公开数据集）",
        "setup_id": result["setup_id"],
        "test_segment": f"{test_segment[0]}:{test_segment[1]}",
        "trained_at": trained_at,
        "counts": result["counts"],
        "metrics": metrics,
        "note": "个人被试内模型；仅适用于同一设备、接线和尽量一致的佩戴位置",
    }
    with open(model_path, "wb") as f:
        pickle.dump(payload, f)
    _status_payload("trained", result, args, out, model_path, metrics)
    write_report(out, "trained", result, args, metrics, model_path)
    print(f"已训练个人模型：{model_path}")
    print(f"独立测试 AUC={metrics['auc']:.3f}，balanced_acc={metrics['balanced_accuracy']:.3f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
