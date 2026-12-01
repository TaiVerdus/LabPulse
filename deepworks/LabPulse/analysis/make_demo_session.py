#!/usr/bin/env python
"""生成「ErrP 入口」演示复盘：合成脑电 + 带反馈标记的 findings.json + report.md。

演示只复用现有录像（media/DJI_...browser.mp4）验证跳转位置，
脑电与事件都是程序生成的，页面与报告里会明确标注。
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

import errp_synthetic as syn  # noqa: E402

SESSION_ID = "2026-11-23_errp-demo"
VIDEO = ROOT / "media" / "DJI_20261113221508_0042_D.browser.mp4"
EEG_OUT = ROOT / "media" / "errp-demo" / "demo_errp_eeg.csv"
REVIEW_DIR = ROOT / "reviews" / SESSION_ID
VALIDATE = Path(r"C:\Users\wshix\DeepWorks\.opencode\skills\labpulse-review\scripts\validate_findings.py")

EVENT_TIMES = [8.0, 18.0, 28.0, 36.0]
ERRP_TIMES = {8.0, 18.0, 36.0}   # 28 s 故意留一个「正常反馈」，用来看分数分布


def write_eeg(path: Path, rec: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = rec["data"].T
    times = rec["times"]
    marker = rec["markers"]
    header = ["time_s"] + [f"EXG{i}" for i in range(data.shape[1])] + ["Marker"]
    lines = [",".join(header)]
    for i in range(data.shape[0]):
        row = [f"{times[i]:.3f}"]
        row += [f"{v:.3f}" for v in data[i]]
        row.append(f"{marker[i]:.0f}")
        lines.append(",".join(row))
    path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    rng = np.random.default_rng(20261123)
    rec = syn.make_recording(rng, duration_s=40.0, event_times=EVENT_TIMES, errp_times=ERRP_TIMES)
    write_eeg(EEG_OUT, rec)

    REVIEW_DIR.mkdir(parents=True, exist_ok=True)
    findings = {
        "schema_version": "labpulse.findings/v1",
        "session_id": SESSION_ID,
        "created_at": "2026-11-23T18:40:00+08:00",
        "protocol": {
            "title": "ErrP 入口演示（合成数据）",
            "source": "程序生成的合成脑电与反馈事件；仅为验证网页分析与跳转链路",
            "steps": [
                {"id": "S1", "title": "记录反馈事件", "requirement": "每次被试看到结果/收到反馈时打一个标记。",
                 "acceptance": "标记同时写入脑电与视频时间轴。"},
                {"id": "S2", "title": "回看候选窗口", "requirement": "对疑似 ErrP 的时刻回看录像前后几秒。",
                 "acceptance": "候选可定位到录像并人工核验。"},
            ],
        },
        "video": {
            "file": str(VIDEO),
            "duration_s": 201.6,
            "fps": 29.97,
            "note": "演示复用现有录像，仅验证跳转位置；脑电为合成 0–40 s。",
        },
        "eeg": {
            "status": "ok",
            "reason": None,
            "file": str(EEG_OUT),
            "format": "csv",
            "sfreq_hz": 1000,
            "channels": [f"EXG{i}" for i in range(syn.N_CHANNELS)],
            "offset_s": 0.0,
            "alignment": {
                "method": "event_marker",
                "note": "演示数据：反馈标记同时写入脑电与录像时间轴，两处锚点按构造一致（offset = 0 s）。",
            },
            "markers": [
                {"label": "锚点 A", "video_time_s": 8.0, "eeg_time_s": 8.0},
                {"label": "锚点 B", "video_time_s": 36.0, "eeg_time_s": 36.0},
            ],
            "feedback_markers": [
                {"label": "反馈 1", "video_time_s": 8.0, "eeg_time_s": 8.0},
                {"label": "反馈 2", "video_time_s": 18.0, "eeg_time_s": 18.0},
                {"label": "反馈 3（正常）", "video_time_s": 28.0, "eeg_time_s": 28.0},
                {"label": "反馈 4", "video_time_s": 36.0, "eeg_time_s": 36.0},
            ],
        },
        "findings": [
            {
                "id": "F1",
                "t_start_s": 8.0,
                "t_end_s": 11.0,
                "protocol_step": "S2",
                "step_title": "回看候选窗口",
                "title": "演示疑点：用于验证跳转与卡片",
                "visual_evidence": "合成演示数据，不对应真实画面操作；本条只验证界面跳转与卡片渲染。",
                "evidence_status": "insufficient",
                "review_advice": "从 00:05 起回看，确认跳转位置与「察觉前 3 秒」提示是否一致。",
                "confidence": "low",
            },
        ],
        "limitations": [
            "脑电与反馈事件均为程序生成（seed=20261123），不代表任何真实被试。",
            "演示模型 model_scope=synthetic_demo，只验证链路，不能用于真实结论。",
            "录像与合成脑电的对应关系是构造出来的，不是现场同步结果。",
        ],
    }
    findings_path = REVIEW_DIR / "findings.json"
    findings_path.write_text(json.dumps(findings, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if VALIDATE.is_file():
        proc = subprocess.run([sys.executable, str(VALIDATE), str(findings_path), "--write-report"],
                              capture_output=True, text=True, encoding="utf-8")
        print(proc.stdout.strip())
        if proc.returncode != 0:
            print(proc.stderr.strip(), file=sys.stderr)
            return proc.returncode
    else:
        print("未找到 validate_findings.py，跳过报告生成")

    print(f"session: {REVIEW_DIR}")
    print(f"eeg:     {EEG_OUT}")
    print(f"events:  {EVENT_TIMES} (ErrP: {sorted(ERRP_TIMES)})")
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
