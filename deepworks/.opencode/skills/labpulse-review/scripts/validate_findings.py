#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LabPulse 复盘结果校验与核查报告生成。

用法：
  python validate_findings.py <findings.json> [--write-report] [--quiet]

规则：
  - 结构错误 -> 退出码 1，必须修正后重跑
  - 可修复/可忽略的问题 -> 警告，不阻断
  - --write-report：在 findings.json 同目录生成 report.md
"""

import argparse
import json
import os
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass

VALID_EEG_STATUS = {"ok", "missing", "misaligned", "unreadable"}
VALID_EVIDENCE = {"clear", "insufficient"}
VALID_CONFIDENCE = {"high", "medium", "low", ""}
EEG_LABEL = {
    "ok": "可用",
    "missing": "未提供",
    "misaligned": "未对齐",
    "unreadable": "不可读",
}


def tc(sec, precise=True):
    try:
        value = float(sec)
    except (TypeError, ValueError):
        return "--:--"
    neg = value < 0
    value = abs(value)
    h = int(value // 3600)
    value -= h * 3600
    m = int(value // 60)
    value -= m * 60
    s = int(value)
    tenth = int((value - s) * 10)
    if h:
        base = f"{h:02d}:{m:02d}:{s:02d}"
    else:
        base = f"{m:02d}:{s:02d}"
    out = f"{base}.{tenth}" if precise else base
    return ("-" if neg else "") + out


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool)


def validate(data, findings_path):
    errors = []
    warnings = []

    if not isinstance(data, dict):
        return ["根节点必须是 JSON 对象"], warnings

    if not data.get("schema_version"):
        warnings.append("缺少 schema_version（建议 labpulse.findings/v1）")

    session_id = data.get("session_id")
    if not session_id:
        errors.append("缺少 session_id")
    else:
        folder = os.path.basename(os.path.dirname(os.path.abspath(findings_path)))
        if folder != session_id:
            warnings.append(f"session_id（{session_id}）与所在目录名（{folder}）不一致")

    protocol = data.get("protocol")
    if not isinstance(protocol, dict):
        errors.append("缺少 protocol 对象")
    else:
        if not protocol.get("title"):
            errors.append("protocol.title 不能为空")
        steps = protocol.get("steps")
        if not isinstance(steps, list) or not steps:
            errors.append("protocol.steps 必须是非空数组")
        else:
            seen = set()
            for i, step in enumerate(steps):
                if not isinstance(step, dict):
                    errors.append(f"protocol.steps[{i}] 不是对象")
                    continue
                sid = step.get("id")
                if not sid:
                    errors.append(f"protocol.steps[{i}] 缺少 id")
                elif sid in seen:
                    errors.append(f"protocol.steps 中步骤号重复：{sid}")
                else:
                    seen.add(sid)
                if not step.get("title"):
                    warnings.append(f"protocol.steps[{i}]（{sid}）缺少 title")

    video = data.get("video")
    if not isinstance(video, dict):
        errors.append("缺少 video 对象")
    else:
        if not video.get("file"):
            errors.append("video.file 不能为空")
        elif not os.path.isfile(str(video["file"])):
            warnings.append(f"录像文件当前不可访问：{video['file']}（界面会要求手动选择）")
        if not is_num(video.get("duration_s")):
            warnings.append("video.duration_s 缺失或不是数字")

    eeg = data.get("eeg")
    if not isinstance(eeg, dict):
        warnings.append("缺少 eeg 对象（将按未提供脑电处理）")
        eeg = {"status": "missing", "reason": "未提供同次实验脑电文件"}
        data["eeg"] = eeg
    status = eeg.get("status", "missing")
    if status not in VALID_EEG_STATUS:
        errors.append(f"eeg.status 非法：{status}（应为 {sorted(VALID_EEG_STATUS)}）")
    if status != "ok" and not eeg.get("reason"):
        errors.append("eeg.status 非 ok 时必须填写 eeg.reason")
    if status == "ok":
        if not is_num(eeg.get("offset_s")):
            errors.append("eeg.status=ok 时必须填写数字 eeg.offset_s（脑电时间 = 视频时间 + offset_s）")
        if not eeg.get("file"):
            errors.append("eeg.status=ok 时必须填写 eeg.file")
        elif not os.path.isfile(str(eeg["file"])):
            warnings.append(f"脑电文件当前不可访问：{eeg['file']}")

    findings = data.get("findings")
    if not isinstance(findings, list):
        errors.append("findings 必须是数组")
        return errors, warnings
    if not findings:
        warnings.append("findings 为空：本次复盘没有记录疑点")

    step_ids = set()
    if isinstance(protocol, dict) and isinstance(protocol.get("steps"), list):
        step_ids = {s.get("id") for s in protocol["steps"] if isinstance(s, dict) and s.get("id")}

    seen_ids = set()
    for i, f in enumerate(findings):
        loc = f"findings[{i}]"
        if not isinstance(f, dict):
            errors.append(f"{loc} 不是对象")
            continue
        fid = f.get("id")
        if not fid:
            errors.append(f"{loc} 缺少 id")
        elif fid in seen_ids:
            errors.append(f"疑点编号重复：{fid}")
        else:
            seen_ids.add(fid)
            loc = f"findings[{i}]（{fid}）"

        if not is_num(f.get("t_start_s")) or f["t_start_s"] < 0:
            errors.append(f"{loc} t_start_s 必须是非负数字")
        if not is_num(f.get("t_end_s")):
            errors.append(f"{loc} t_end_s 必须是数字")
        elif is_num(f.get("t_start_s")) and f["t_end_s"] < f["t_start_s"]:
            errors.append(f"{loc} t_end_s 不能早于 t_start_s")

        ps = f.get("protocol_step")
        if not ps:
            errors.append(f"{loc} 缺少 protocol_step")
        elif step_ids and ps not in step_ids:
            warnings.append(f"{loc} 的 protocol_step（{ps}）不在规程步骤中")

        if not f.get("title") and not f.get("action"):
            errors.append(f"{loc} 需要 title（或 action）")
        if not f.get("visual_evidence"):
            errors.append(f"{loc} 缺少 visual_evidence（画面依据）")
        ev = f.get("evidence_status", "clear")
        if ev not in VALID_EVIDENCE:
            errors.append(f"{loc} evidence_status 非法：{ev}")
        if not f.get("review_advice") and not f.get("suggestion"):
            errors.append(f"{loc} 缺少 review_advice（核查建议）")
        confidence = f.get("confidence", "")
        if confidence not in VALID_CONFIDENCE:
            warnings.append(f"{loc} confidence 非法：{confidence}")

    return errors, warnings


def build_report(data):
    protocol = data.get("protocol") or {}
    video = data.get("video") or {}
    eeg = data.get("eeg") or {}
    findings = data.get("findings") or []
    steps = {s.get("id"): s for s in (protocol.get("steps") or []) if isinstance(s, dict)}

    lines = []
    lines.append(f"# 核查报告 · {protocol.get('title') or '实验复盘'}")
    lines.append("")
    lines.append("> 由 DeepWorks 会话中的 LabPulse 复盘 Skill 生成。文中时间均为**视频内时间**；"
                 "脑电窗口时间为**对齐后的脑电时间**。")
    lines.append("")

    lines.append("## 基本信息")
    lines.append("")
    lines.append("| 项目 | 内容 |")
    lines.append("|---|---|")
    lines.append(f"| 复盘会话 | `{data.get('session_id', '')}` |")
    lines.append(f"| 生成时间 | {data.get('created_at', '')} |")
    lines.append(f"| 规程来源 | {protocol.get('source', '未记录')} |")
    lines.append(f"| 实验名称 | {protocol.get('title', '未记录')} |")
    lines.append(f"| 规程步骤数 | {len(protocol.get('steps') or [])} |")
    lines.append(f"| 录像文件 | `{video.get('file', '未记录')}` |")
    lines.append(f"| 录像时长 | {tc(video.get('duration_s'), False)} |")
    lines.append(f"| 脑电 | {EEG_LABEL.get(eeg.get('status', 'missing'), '未知')} |")
    lines.append("")

    if findings:
        lines.append("## 一、疑点总览")
        lines.append("")
        lines.append("| 编号 | 视频时间 | 规程步骤 | 证据状态 | 摘要 |")
        lines.append("|---|---|---|---|---|")
        for f in findings:
            ev = "证据不足" if f.get("evidence_status") == "insufficient" else "画面清晰"
            step = f.get("protocol_step") or "—"
            title = (f.get("step_title") or "").replace("|", "/")
            summary = (f.get("title") or f.get("action") or "").replace("|", "/")
            lines.append(
                f"| {f.get('id', '')} | {tc(f.get('t_start_s'))} – {tc(f.get('t_end_s'))} | "
                f"{step}{(' · ' + title) if title else ''} | {ev} | {summary} |"
            )
        lines.append("")

        lines.append("## 二、逐条疑点")
        lines.append("")
        for f in findings:
            lines.append(f"### {f.get('id', '')} · {f.get('title') or f.get('action') or '值得回看的片段'}")
            lines.append("")
            lines.append(f"- **发生时间**：{tc(f.get('t_start_s'))} – {tc(f.get('t_end_s'))}（视频内）")
            ps = f.get("protocol_step")
            step = steps.get(ps) or {}
            step_title = f.get("step_title") or step.get("title") or ""
            lines.append(f"- **对应规程步骤**：{ps or '未标注'}{(' · ' + step_title) if step_title else ''}")
            if step.get("requirement"):
                lines.append(f"- **规程要求**：{step['requirement']}")
            if step.get("acceptance"):
                lines.append(f"- **验收点**：{step['acceptance']}")
            ev_label = "证据不足（画面无法确认）" if f.get("evidence_status") == "insufficient" else "画面清晰"
            lines.append(f"- **画面依据**：{f.get('visual_evidence', '未记录')}")
            lines.append(f"- **证据状态**：{ev_label}")
            lines.append(f"- **核查建议**：{f.get('review_advice') or f.get('suggestion') or '未记录'}")
            confidence = {"high": "高", "medium": "中", "low": "低"}.get(f.get("confidence"), "未标注")
            lines.append(f"- **置信度**：{confidence}")
            if eeg.get("status") == "ok" and is_num(eeg.get("offset_s")):
                offset = float(eeg["offset_s"])
                ts = float(f.get("t_start_s") or 0) + offset
                te = float(f.get("t_end_s") or 0) + offset
                lines.append(f"- **脑电窗口**：{tc(ts)} – {tc(te)}（偏移 {offset:+.2f} s）")
            elif eeg.get("status") == "missing":
                lines.append("- **脑电窗口**：无脑电，仅依据视频画面")
            elif eeg.get("status") == "misaligned":
                lines.append("- **脑电窗口**：脑电未对齐，不展示波形")
            else:
                lines.append("- **脑电窗口**：脑电不可读，不展示波形")
            lines.append("")
    else:
        lines.append("## 一、疑点")
        lines.append("")
        lines.append("本次复盘没有记录到疑点。")
        lines.append("")

    insufficient = [f for f in findings if f.get("evidence_status") == "insufficient"]
    lines.append("## 三、证据不足清单")
    lines.append("")
    if insufficient:
        for f in insufficient:
            lines.append(
                f"- **{f.get('id', '')} · {f.get('title') or f.get('action') or ''}**"
                f"（{tc(f.get('t_start_s'))} – {tc(f.get('t_end_s'))}）：{f.get('visual_evidence', '')}"
            )
    else:
        lines.append("本次没有标记为「证据不足」的片段。")
    lines.append("")

    lines.append("## 四、脑电与对齐说明")
    lines.append("")
    status = eeg.get("status", "missing")
    lines.append(f"- 状态：**{EEG_LABEL.get(status, '未知')}**")
    if eeg.get("file"):
        lines.append(f"- 文件：`{eeg['file']}`")
    if eeg.get("reason"):
        lines.append(f"- 说明：{eeg['reason']}")
    if status == "ok":
        offset = eeg.get("offset_s", 0)
        method = (eeg.get("alignment") or {}).get("method", "未记录")
        note = (eeg.get("alignment") or {}).get("note", "")
        lines.append(f"- 对齐公式：脑电时间 = 视频时间 + {float(offset):+.2f} s")
        lines.append(f"- 对齐方法：{method}{('；' + note) if note else ''}")
        if eeg.get("sfreq_hz"):
            lines.append(f"- 采样率：{eeg['sfreq_hz']} Hz")
        if eeg.get("channels"):
            lines.append(f"- 通道：{', '.join(eeg['channels'])}")
    lines.append("")

    lines.append("## 五、限制与边界")
    lines.append("")
    for item in (data.get("limitations") or []):
        lines.append(f"- {item}")
    lines.append("- 本报告用于定位值得回看的片段，不判断实验结论对错。")
    lines.append("- 标记为「证据不足」的片段必须人工复核，不能直接当作操作失误。")
    lines.append("- 脑电窗口仅作辅助佐证，不替代人工回看视频。")
    lines.append("")

    return "\n".join(lines)


def main():
    ap = argparse.ArgumentParser(description="LabPulse 复盘结果校验")
    ap.add_argument("findings", help="findings.json 路径")
    ap.add_argument("--write-report", action="store_true", help="在同目录生成 report.md")
    ap.add_argument("--quiet", action="store_true", help="只输出结果摘要")
    args = ap.parse_args()

    path = os.path.abspath(args.findings)
    if not os.path.isfile(path):
        print(json.dumps({"ok": False, "error": f"文件不存在：{path}"}, ensure_ascii=False))
        return 2

    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            data = json.load(fh)
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"JSON 解析失败：{exc}"}, ensure_ascii=False))
        return 1

    errors, warnings = validate(data, path)
    result = {
        "ok": not errors,
        "errors": errors,
        "warnings": warnings,
        "session_id": data.get("session_id"),
        "findings": len(data.get("findings") or []),
        "insufficient": sum(1 for f in (data.get("findings") or []) if f.get("evidence_status") == "insufficient"),
    }

    report_path = None
    if not errors and args.write_report:
        report_path = os.path.join(os.path.dirname(path), "report.md")
        with open(report_path, "w", encoding="utf-8") as fh:
            fh.write(build_report(data))
        result["report"] = report_path

    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
