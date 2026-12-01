#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 ErrP 候选并入 findings.json 的疑点列表。

网页不单独展示 ErrP。线索以普通疑点进入原有「疑点核验」流程：
点开即定位录像片段与脑电窗口，由使用者人工判断。

用法：
  python analysis/errp_to_findings.py --analysis <_errp_analysis.json> \
      --findings <findings.json> [--min-score 0.8] [--lookback-s 3] \
      [--span-s 1.5] [--max 6] [--allow-demo] [--dry-run]

退出码：
  0  已合并（或没有需要合并的候选）
  2  前置条件不满足（缺个人模型 / 对齐不足 / 分析失败），未写文件
"""

import argparse
import json
import os
import shutil
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

SCHEMA = "labpulse.errp_candidates/v1"


def die(msg):
    print(f"[errp_to_findings] {msg}")
    raise SystemExit(2)


def load_json(path):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return json.load(fh)
    except FileNotFoundError:
        die(f"找不到文件：{path}")
    except json.JSONDecodeError as exc:
        die(f"JSON 解析失败：{path}（{exc}）")


def tc(sec):
    try:
        value = float(sec)
    except (TypeError, ValueError):
        return "--:--"
    value = max(0.0, value)
    m = int(value // 60)
    s = value - m * 60
    return f"{m:02d}:{s:04.1f}"


def build_finding(cand, index, args, video_duration):
    aware = float(cand["video_time_s"])
    jump = cand.get("jump") or {}
    target = jump.get("target_s")
    start = float(target) if isinstance(target, (int, float)) else aware - args.lookback_s
    start = max(0.0, round(start, 1))
    end = round(aware + args.span_s, 1)
    if isinstance(video_duration, (int, float)) and video_duration > 0:
        end = min(end, round(video_duration - 0.05, 1))
    end = max(end, start + 0.5)

    raw_score = cand.get("score")
    score = float(raw_score) if isinstance(raw_score, (int, float)) else None
    untrained = score is None
    pct = cand.get("score_percentile")
    pct_text = f"，高于全段 {float(pct):.1f}% 的时间点" if isinstance(pct, (int, float)) else ""
    label = cand.get("label") or "反馈事件"
    window = cand.get("window") or {}
    w0, w1 = window.get("t0"), window.get("t1")
    window_text = (
        f"，窗口 {float(w0):.1f}～{float(w1):.1f} s"
        if isinstance(w0, (int, float)) and isinstance(w1, (int, float)) else ""
    )
    eeg_tc = tc(cand.get("eeg_time_s"))
    inferred = args.alignment_mode == "inferred"
    time_note = "（时间按推定对齐 ±0.5 s，需核对）" if inferred else ""

    if untrained:
        title = "疑似察觉异常：反馈后脑电窗口（未训练模型，待核验）"
        visual = (
            f"本条只有脑电线索，画面未判定：尚无个人模型，按反馈标记「{label}」在脑电 {eeg_tc} "
            f"直接截取窗口{window_text}，未打分。"
        )
    else:
        title = f"疑似察觉异常：看到结果后脑电异常（P={score:.2f}，待核验）"
        visual = (
            f"本条只有脑电线索，画面未判定：反馈标记「{label}」在脑电 {eeg_tc}，"
            f"模型 P(ErrP)={score:.3f}{pct_text}{window_text}。"
        )

    return {
        "id": f"E{index}",
        "t_start_s": start,
        "t_end_s": end,
        "protocol_step": "EEG",
        "step_title": "反馈相关脑电",
        "title": title,
        "visual_evidence": visual,
        "error_analysis": (
            f"来源 {cand.get('source') or 'feedback_marker'}；"
            f"对齐 {args.alignment_method}（{'推定 ±0.5 s' if inferred else '已验证'}）；"
            f"模型 {args.model_scope}；"
            + ("尚未训练个人模型，本窗口只作待核验样本。" if untrained
               else "模型分数仅表示「像 ErrP」，不代表操作一定有误。")
        ),
        "evidence_status": "insufficient",
        "review_advice": (
            f"回看录像 {tc(start)}–{tc(end)}：确认 {tc(aware)} 前后被试是否察觉到结果异常并做出纠正{time_note}；"
            + ("核验结论会作为训练样本。" if untrained else "画面无异常则记为脑电误报。")
        ),
        "confidence": "low" if untrained or score < 0.9 else "medium",
        "source": "eeg",
        "eeg_time_s": round(float(cand.get("eeg_time_s") or 0.0), 3),
        "errp_score": round(score, 4) if score is not None else None,
        "errp_label": label,
        "errp_alignment": args.alignment_mode,
        "errp_time_precision_s": 0.5 if inferred else None,
    }


def main():
    ap = argparse.ArgumentParser(description="把 ErrP 候选并入 findings.json")
    ap.add_argument("--analysis", required=True)
    ap.add_argument("--findings", required=True)
    ap.add_argument("--min-score", type=float, default=0.8)
    ap.add_argument("--lookback-s", type=float, default=3.0)
    ap.add_argument("--span-s", type=float, default=1.5)
    ap.add_argument("--max", type=int, default=6)
    ap.add_argument("--allow-demo", action="store_true", help="仅流程验证；合成模型结果不得用于结论")
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    analysis = load_json(args.analysis)
    if analysis.get("ok") is not True:
        reason = "；".join(m.get("title", "") for m in analysis.get("missing") or []) or "分析失败"
        die(f"ErrP 分析没有产出结果：{reason}。先修缺项，不要凭猜写疑点。")

    model = analysis.get("model") or {}
    scope = model.get("scope") or "unknown"
    if scope not in ("personal", "untrained") and not args.allow_demo:
        die(
            f"当前模型 scope={scope}，不是个人模型。只有 personal 或冷启动 untrained 的结果能并入疑点；"
            "合成演示模型只用于流程验证（确认可用 --allow-demo）。"
        )
    args.model_scope = scope

    alignment = analysis.get("alignment") or {}
    mode = alignment.get("mode")
    if mode not in ("verified", "inferred"):
        hint = {
            "none": "脑电与录像还没有对齐关系，无法定位录像片段。",
        }.get(mode, "对齐状态未知。")
        die(f"对齐不足：{hint} 本次不写 findings。")
    args.alignment_mode = mode
    args.alignment_method = alignment.get("method") or mode

    doc = load_json(args.findings)
    findings = doc.get("findings")
    if not isinstance(findings, list):
        die("findings.json 的 findings 必须是数组")

    candidates = [c for c in analysis.get("candidates") or [] if isinstance(c, dict)]
    picked = []
    for cand in candidates:
        if not cand.get("flag"):
            continue
        score = cand.get("score")
        if isinstance(score, (int, float)) and float(score) < args.min_score:
            continue
        if not isinstance(cand.get("video_time_s"), (int, float)):
            continue
        picked.append(cand)
    picked.sort(key=lambda c: float(c["video_time_s"]))
    picked = picked[: max(0, args.max)]

    if not picked:
        print(json.dumps({
            "ok": True,
            "added": 0,
            "replaced": 0,
            "note": f"没有分数 ≥ {args.min_score} 且可换算录像时间的候选；不写疑点。",
            "findings": os.path.abspath(args.findings),
        }, ensure_ascii=False))
        return 0

    duration = (doc.get("video") or {}).get("duration_s")
    kept = [f for f in findings if not (isinstance(f, dict) and str(f.get("source") or "").lower() in ("errp", "eeg"))]
    replaced = len(findings) - len(kept)
    used_ids = {f.get("id") for f in kept if isinstance(f, dict)}
    added = []
    for i, cand in enumerate(picked, 1):
        finding = build_finding(cand, i, args, duration)
        while finding["id"] in used_ids:
            finding["id"] = f"E{int(finding['id'][1:]) + 1}"
        used_ids.add(finding["id"])
        added.append(finding)

    # 按视频时间排序，保持原有疑点顺序不变；ErrP 线索按时间插入更易连着看
    merged = kept + added
    merged.sort(key=lambda f: float(f.get("t_start_s") or 0.0))
    doc["findings"] = merged

    summary = {
        "ok": True,
        "added": len(added),
        "replaced": replaced,
        "model_scope": scope,
        "alignment": mode,
        "min_score": args.min_score,
        "items": [
            {"id": f["id"], "video": f"{tc(f['t_start_s'])}–{tc(f['t_end_s'])}", "eeg": tc(f["eeg_time_s"]), "score": f["errp_score"]}
            for f in added
        ],
        "findings": os.path.abspath(args.findings),
    }
    if args.dry_run:
        summary["dry_run"] = True
        print(json.dumps(summary, ensure_ascii=False))
        return 0

    backup = args.findings + ".before-errp"
    shutil.copyfile(args.findings, backup)
    tmp = args.findings + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(doc, fh, ensure_ascii=False, indent=2)
        fh.write("\n")
    os.replace(tmp, args.findings)
    summary["backup"] = os.path.abspath(backup)
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
