"""在 DeepWorks 会话内根据 findings.json 生成 Markdown 核查报告。

报告必须在打开 Streamlit 之前生成；Streamlit 只负责回看视频/波形和下载已有报告。
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from labpulse.report import render_report  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("session_dir", help="包含 findings.json 的复盘目录")
    ap.add_argument("--strict-protocol", action="store_true",
                    help="真实复盘使用：缺少规程来源时直接失败")
    args = ap.parse_args()
    sdir = Path(args.session_dir).resolve()
    findings_path = sdir / "findings.json"
    if not findings_path.is_file():
        raise SystemExit(f"找不到 {findings_path}")
    findings = json.loads(findings_path.read_text(encoding="utf-8-sig"))

    protocol = findings.get("protocol") or {}
    if args.strict_protocol:
        missing = [k for k in ("title", "version", "source") if not str(protocol.get(k, "")).strip()]
        if missing:
            raise SystemExit(
                "规程来源不完整，拒绝生成正式报告；缺少：" + "、".join(missing)
                + "。请先在 DeepWorks 会话中 @ 选择规程，或补齐 findings.protocol。"
            )

    video = findings.get("video") or {}
    eeg = findings.get("eeg") or {}
    eeg_status = eeg.get("status", "missing")
    notes = [f"- {x}" for x in findings.get("limitations", [])]
    if findings.get("session") == "demo_session":
        notes.insert(0, "- 本报告来自合成演示，不代表真实实验结果。")
    report_path = sdir / "核查报告.md"
    render_report(
        report_path,
        eeg_file=eeg.get("file") if eeg_status == "ok" else None,
        video_file=video.get("file", ""),
        requirements=findings.get("requirements", ""),
        candidates=findings.get("suspects") or [],
        scan_peaks=[tuple(p) for p in findings.get("scan_peaks", [])],
        align_info=findings.get("align_info", ""),
        model_info=findings.get("model_info", ""),
        eeg_status=eeg_status,
        notes="\n".join(notes) or None,
        protocol_info=protocol,
    )
    print(f"核查报告已生成：{report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
