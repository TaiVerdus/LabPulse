#!/usr/bin/env python
"""ErrP 候选时间窗分析：供 DeepWorks 复盘技能调用的唯一入口。

用法（在 LabPulse 目录或任意位置，用绝对路径调用）：

  python LabPulse/analysis/errp_candidates.py ^
      --session LabPulse/reviews/<id>/findings.json ^
      --out LabPulse/reviews/<id>/_errp_analysis.json

只给脑电文件、不挂复盘时：

  python LabPulse/analysis/errp_candidates.py --eeg <脑电文件> --mode scan --out out.json

原则：
- 事件优先：默认只分析「使用者看到结果/收到反馈」的事件标记；无标记时列出缺项，
  除非显式 `--mode scan` 才做滑窗辅助扫描（误报率高）。
- 模型只在自己声明的作用域内使用；没有个人模型就直说缺什么，不拿演示模型顶替。
- 打分为 P(ErrP) 与「高于全段百分之几」；结果一律是「疑似 ErrP，待核验」。
"""
from __future__ import annotations

import argparse
import csv
import json
import os
import pickle
import sys
import types
from datetime import datetime
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import errp_detector  # noqa: E402
from errp_io import EegReadError, bandpass, read_eeg, resample_to  # noqa: E402

LABPULSE_ROOT = HERE.parent
MODELS_DIR = LABPULSE_ROOT / "models"

VERIFIED_METHODS = {
    "event_marker", "marker_verified", "manual", "manual_verified",
    "audio_visual_verified", "visual_verified", "frame_verified",
}
INFERRED_METHODS = {"file_timestamp", "file_mtime", "timestamp_only", "inferred"}

WINDOW_PRE_S = 0.2
WINDOW_POST_S = 0.6
FLAG_MIN_SCORE = 0.5
FLAG_MIN_PERCENTILE = 95.0

# 「使用者看到结果/收到反馈」的标签线索；对不上的标记只当对齐锚点
FEEDBACK_HINTS = ("feedback", "result", "outcome", "score", "反馈", "结果", "评分", "得知")


def is_feedback_label(label: str) -> bool:
    text = str(label or "").lower()
    return any(hint in text for hint in FEEDBACK_HINTS)


# ---------------------------------------------------------------- 工具

def install_legacy_aliases() -> None:
    """旧个人模型 pickle 记录的是 `labpulse.detect.SlidingErrPDetector`。"""
    pkg = types.ModuleType("labpulse")
    pkg.__path__ = []  # 标记为包
    pkg.detect = errp_detector
    sys.modules["labpulse"] = pkg
    sys.modules["labpulse.detect"] = errp_detector


def item(key: str, title: str, detail: str, need: str) -> dict:
    return {"key": key, "title": title, "detail": detail, "need": need}


def model_inventory() -> dict:
    personal = MODELS_DIR / "personal_errp_lda.pkl"
    demo = MODELS_DIR / "demo_errp_lda.pkl"
    return {
        "personal": personal.is_file(),
        "demo": demo.is_file(),
        "personal_path": str(personal),
        "demo_path": str(demo),
        "models_dir": str(MODELS_DIR),
    }


def discover_model(explicit: str | None) -> tuple[Path | None, list[str]]:
    tried: list[str] = []
    candidates: list[Path] = []
    if explicit:
        candidates.append(Path(explicit))
    env = os.environ.get("LABPULSE_ERRP_MODEL")
    if env:
        candidates.append(Path(env))
    candidates.append(MODELS_DIR / "personal_errp_lda.pkl")
    for candidate in candidates:
        tried.append(str(candidate))
        if candidate.is_file():
            return candidate, tried
    return None, tried


def load_model_payload(path: Path) -> tuple[dict | None, str | None]:
    install_legacy_aliases()
    try:
        with open(path, "rb") as f:
            payload = pickle.load(f)
    except Exception as exc:  # noqa: BLE001 - pickle 失败原因要原样告诉用户
        return None, f"模型文件无法加载（{type(exc).__name__}: {exc}）"
    if not isinstance(payload, dict) or "detector" not in payload:
        return None, "模型文件不是 LabPulse 的 ErrP 模型（缺少 detector）"
    detector = payload["detector"]
    if not hasattr(detector, "clf") or detector.clf is None:
        return None, "模型中的分类器未训练（clf 为空）"
    return payload, None


def load_session(path: Path | None) -> dict:
    if not path:
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001 - 复盘缺失不应阻断独立分析
        return {}


def read_markers_csv(path: Path) -> list[dict]:
    with open(path, encoding="utf-8-sig", newline="") as f:
        rows = list(csv.DictReader(f))
    if not rows:
        return []
    fields = {name.strip().lower(): name for name in rows[0].keys() if name}

    def pick(*names: str) -> str | None:
        for name in names:
            if name in fields:
                return fields[name]
        return None

    eeg_col = pick("eeg_time_s", "eeg_s", "eeg_time", "脑电时间", "脑电时间s")
    video_col = pick("video_time_s", "video_s", "video_time", "视频时间")
    label_col = pick("label", "event", "name", "标记", "事件")
    if not eeg_col:
        raise ValueError("标记 CSV 需要 eeg_time_s 列（脑电内秒数）")

    out = []
    for row in rows:
        try:
            eeg_t = float(row[eeg_col])
        except (TypeError, ValueError):
            continue
        entry = {"label": (row.get(label_col) or "反馈事件") if label_col else "反馈事件",
                 "eeg_time_s": eeg_t, "source": "markers_csv"}
        if video_col:
            try:
                entry["video_time_s"] = float(row[video_col])
            except (TypeError, ValueError):
                pass
        out.append(entry)
    return out


def normalize_name(name: str) -> str:
    return "".join(ch for ch in str(name).lower() if ch.isalnum())


def only_digits(name: str) -> str:
    return "".join(ch for ch in str(name) if ch.isdigit())


def resolve_channels(file_channels: list[str], wanted: list) -> tuple[list[int], list[str]]:
    """按模型记录的通道顺序映射到文件列；返回 (索引, 未匹配名称)。"""
    if not wanted:
        return list(range(min(16, len(file_channels)))), []
    resolved: list[int] = []
    unresolved: list[str] = []
    for spec in wanted:
        if isinstance(spec, (int, np.integer)):
            idx = int(spec)
            if 0 <= idx < len(file_channels):
                resolved.append(idx)
            else:
                unresolved.append(str(spec))
            continue
        name = str(spec)
        idx = next((i for i, ch in enumerate(file_channels) if ch == name), -1)
        if idx < 0:
            idx = next((i for i, ch in enumerate(file_channels)
                        if normalize_name(ch) == normalize_name(name)), -1)
        if idx < 0 and only_digits(name):
            idx = next((i for i, ch in enumerate(file_channels)
                        if only_digits(ch) == only_digits(name)), -1)
        if idx >= 0:
            resolved.append(idx)
        else:
            unresolved.append(name)
    return resolved, unresolved


def session_alignment(session: dict) -> dict:
    eeg = session.get("eeg") or {}
    status = eeg.get("status") or "missing"
    method = ((eeg.get("alignment") or {}).get("method") or "").strip()
    note = (eeg.get("alignment") or {}).get("note") or eeg.get("reason") or ""
    offset = eeg.get("offset_s")
    try:
        offset = float(offset) if offset is not None and str(offset).strip() != "" else None
    except (TypeError, ValueError):
        offset = None

    markers = []
    offsets = []
    for m in eeg.get("markers") or []:
        try:
            eeg_t = float(m.get("eeg_time_s"))
        except (TypeError, ValueError, AttributeError):
            continue
        video_t = None
        try:
            video_t = float(m.get("video_time_s"))
        except (TypeError, ValueError, AttributeError):
            pass
        markers.append({"label": m.get("label") or "Marker", "eeg_time_s": eeg_t,
                        "video_time_s": video_t})
        if video_t is not None:
            offsets.append(eeg_t - video_t)

    # 反馈事件优先级：显式 feedback_markers > 标签像「反馈/结果」的 markers
    feedback: list[dict] = []
    for m in eeg.get("feedback_markers") or []:
        try:
            feedback.append({"label": m.get("label") or "反馈事件",
                             "eeg_time_s": float(m.get("eeg_time_s")),
                             "video_time_s": m.get("video_time_s"),
                             "source": "feedback_marker"})
        except (TypeError, ValueError, AttributeError):
            continue
    if not feedback:
        feedback = [dict(m, source="session_marker") for m in markers if is_feedback_label(m["label"])]

    mode = "none"
    reason = "复盘未提供可用的视频↔脑电对应关系"
    if status == "ok":
        if method in INFERRED_METHODS:
            mode = "inferred" if offset is not None else "none"
            reason = "仅有文件时间戳推定的偏移，未经事件标记核对"
        elif len(offsets) >= 2 and (max(offsets) - min(offsets)) <= 0.05 + 1e-9:
            mode = "verified"
            reason = f"{len(offsets)} 个事件标记换算出的偏移一致（差 ≤ 0.05 s）"
            offset = float(np.median(offsets))
        elif method in VERIFIED_METHODS and offset is not None:
            mode = "verified"
            reason = "按记录的对齐方法视为已核对"
        elif offset is not None:
            mode = "inferred"
            reason = "只有未注明来源的 offset，按推定对齐处理"

    video = session.get("video") or {}
    return {
        "mode": mode,
        "offset_s": offset,
        "method": method or None,
        "note": note,
        "reason": reason,
        "tolerance_s": 0.05 if mode == "verified" else (0.5 if mode == "inferred" else None),
        "markers": markers,
        "feedback_markers": feedback,
        "anchor_labels": [m["label"] for m in markers],
        "video_duration_s": float(video["duration_s"]) if str(video.get("duration_s", "")).strip() else None,
    }


def score_events(detector, signal: np.ndarray, sfreq: float, events: list[dict],
                 pre_samples: int, post_samples: int) -> tuple[list[dict], list[dict]]:
    n_times = signal.shape[1]
    scored: list[dict] = []
    skipped: list[dict] = []
    windows = []
    for ev in events:
        center = int(round(float(ev["eeg_time_s"]) * sfreq))
        if center - pre_samples < 0 or center + post_samples + 1 > n_times:
            skipped.append({"eeg_time_s": ev["eeg_time_s"], "reason": "窗超出脑电记录范围"})
            continue
        windows.append((ev, center, signal[:, center - pre_samples:center + post_samples + 1]))

    if not windows:
        return scored, skipped

    batch = np.stack([w for _ev, _c, w in windows])
    scores = detector.clf.predict_proba(detector._features(batch))[:, 1]

    bg_times, bg_scores = detector.score_continuous(signal, sfreq)
    for (ev, center, _w), score in zip(windows, scores):
        score = float(score)
        pct = float((bg_scores < score).mean() * 100) if len(bg_scores) else float("nan")
        scored.append({
            "eeg_time_s": round(float(ev["eeg_time_s"]), 3),
            "score": round(score, 4),
            "score_percentile": round(pct, 1) if np.isfinite(pct) else None,
            "label": ev.get("label") or "反馈事件",
            "source": ev.get("source") or "session_marker",
            "marker_video_time_s": ev.get("video_time_s"),
            "flag": bool(score >= FLAG_MIN_SCORE and np.isfinite(pct) and pct >= FLAG_MIN_PERCENTILE),
        })
    return scored, skipped


def cold_start_events(events: list[dict], n_times: int, sfreq: float,
                      pre_samples: int, post_samples: int) -> tuple[list[dict], list[dict]]:
    """没有个人模型时：把每个反馈事件截成待核验窗口，不评分。"""
    scored: list[dict] = []
    skipped: list[dict] = []
    for ev in events:
        center = int(round(float(ev["eeg_time_s"]) * sfreq))
        if center - pre_samples < 0 or center + post_samples >= n_times:
            skipped.append({"eeg_time_s": ev["eeg_time_s"], "reason": "窗超出脑电记录范围"})
            continue
        scored.append({
            "eeg_time_s": round(float(ev["eeg_time_s"]), 3),
            "score": None,
            "score_percentile": None,
            "label": ev.get("label") or "反馈事件",
            "source": ev.get("source") or "feedback_marker",
            "marker_video_time_s": ev.get("video_time_s"),
            "flag": True,
            "scoring": "untrained",
        })
    return scored, skipped


def scan_candidates(detector, signal: np.ndarray, sfreq: float, threshold: float,
                    limit: int = 12, duration_s: float | None = None) -> list[dict]:
    times, scores = detector.score_continuous(signal, sfreq)
    if not len(times):
        return []
    peaks = errp_detector.extract_peaks(times + WINDOW_PRE_S, scores, threshold=threshold)
    peaks.sort(key=lambda x: -x[1])

    out = []
    for t_center, score in peaks:
        # 记录首尾各 1 s 受滤波边缘影响，不作为候选
        if duration_s and (t_center < 1.0 or t_center > duration_s - 1.0):
            continue
        out.append({
            "eeg_time_s": round(float(t_center), 3),
            "score": round(float(score), 4),
            "score_percentile": None,
            "label": "滑窗扫描（无事件锚点）",
            "source": "scan",
            "marker_video_time_s": None,
            "flag": True,
        })
        if len(out) >= limit:
            break
    out.sort(key=lambda x: x["eeg_time_s"])
    return out


def signal_checks(data: np.ndarray, channels: list[str], sfreq: float) -> tuple[list[dict], list[dict]]:
    checks: list[dict] = []
    missing: list[dict] = []
    n_ch, n_times = data.shape
    duration = n_times / sfreq if sfreq else 0.0

    finite_ratio = float(np.isfinite(data).mean()) if data.size else 0.0
    checks.append({"name": "数据完整性", "ok": finite_ratio > 0.99,
                   "detail": f"{finite_ratio * 100:.1f}% 采样为有限值"})

    std = np.nanstd(data, axis=1) if n_times else np.zeros(n_ch)
    flat = [channels[i] for i in range(n_ch) if std[i] < 0.5]
    railed = [channels[i] for i in range(n_ch)
              if np.mean(np.abs(data[i]) > 180000) > 0.5] if n_times else []

    checks.append({"name": "平线通道", "ok": not flat,
                   "detail": "无" if not flat else "、".join(flat[:6])})
    checks.append({"name": "饱和通道", "ok": len(railed) <= 2,
                   "detail": "无" if not railed else "、".join(railed[:6])})

    if duration < 5:
        missing.append(item("signal_too_short", "有效信号不足",
                            f"脑电仅 {duration:.1f} s，至少需要覆盖事件前后 0.8 s 的连续记录。",
                            "补一段包含反馈事件的连续脑电（建议 ≥ 60 s）。"))
    if len(railed) > 2:
        missing.append(item("signal_railed", "有效通道不足",
                            f"{len(railed)} 个通道饱和（±187.5 mV 满量程），无法可靠取窗。",
                            "检查电极接触与参考，重新采集；或提供未饱和通道版本的同一段记录。"))
    return checks, missing


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="ErrP 候选时间窗分析")
    parser.add_argument("--eeg", help="脑电文件；省略时用 --session 里的 eeg.file")
    parser.add_argument("--session", help="findings.json 路径（提供对齐、事件标记与视频时长）")
    parser.add_argument("--markers", help="反馈事件标记 CSV（eeg_time_s[, video_time_s, label]）")
    parser.add_argument("--model", help="模型 pkl；默认找 models/personal_errp_lda.pkl（显式可传演示模型）")
    parser.add_argument("--mode", choices=["event", "scan"], default="event",
                        help="event=按反馈事件取窗（默认）；scan=无事件锚点的滑窗辅助扫描")
    parser.add_argument("--threshold", type=float, default=0.7, help="scan 模式的峰阈值")
    parser.add_argument("--lookback-s", type=float, default=3.0, help="跳转录像时提前多少秒开始回看")
    parser.add_argument("--out", help="结果 JSON 输出路径")
    args = parser.parse_args(argv)

    session_path = Path(args.session).resolve() if args.session else None
    session = load_session(session_path)
    alignment = session_alignment(session)
    inventory = model_inventory()
    missing: list[dict] = []
    warnings: list[str] = []
    checks: list[dict] = []

    model_path, tried = discover_model(args.model)
    payload = None
    model_info: dict = {"path": None, "scope": None, "channels": [], "sfreq_model": None,
                        "tmin_s": -WINDOW_PRE_S, "tmax_s": WINDOW_POST_S, "feature_mode": None,
                        "trained_on": None, "metrics": None, "inventory": inventory}
    model_error = None
    model_absent = model_path is None
    if model_absent:
        model_info["scope"] = "untrained"
        checks.append({"name": "个人模型", "ok": False,
                       "detail": "尚未训练；事件模式按反馈标记直接取窗，不评分"})
    else:
        payload, model_error = load_model_payload(model_path)
        if payload is None:
            missing.append(item("model", "个人 ErrP 模型无法使用", model_error or "未知错误",
                                "重新训练或重新导出模型；确认 pickle 与当前 Python/sklearn 版本兼容。"))
        else:
            detector = payload["detector"]
            scope = payload.get("model_scope") or "public_demo"
            model_info.update({
                "path": str(model_path),
                "scope": scope,
                "channels": payload.get("channels") or [],
                "sfreq_model": float(payload.get("sfreq_model") or 1000.0),
                "tmin_s": float(payload.get("tmin", -WINDOW_PRE_S)),
                "tmax_s": float(payload.get("tmax", WINDOW_POST_S)),
                "feature_mode": payload.get("feature_mode") or getattr(detector, "feature_mode", None),
                "trained_on": payload.get("trained_on"),
                "metrics": payload.get("metrics"),
            })
            if scope == "synthetic_demo":
                warnings.append("当前使用合成演示模型：只用于验证界面与流程，不能作为个人 ErrP 结论。")
            elif scope != "personal":
                warnings.append(f"当前模型作用域为 {scope}，不是个人模型；结果只作流程演示。")
            if payload.get("setup_id"):
                model_info["setup_id"] = payload["setup_id"]

    # ---------- 脑电 ----------
    eeg_path = args.eeg or ((session.get("eeg") or {}).get("file"))
    eeg_info: dict = {"path": None, "format": None, "sfreq_hz": None, "channels": [],
                      "duration_s": None, "n_channels_used": 0, "n_channels_model": 0}
    data = None
    sfreq = None
    if not eeg_path:
        missing.append(item("eeg", "没有可分析的脑电文件",
                            "本次复盘与上传素材里都没有脑电文件。",
                            "在「素材」上传同次实验的脑电（EDF/BDF/CSV/TSV/OpenBCI txt），或直接在脑电区补选文件。"))
    else:
        eeg_path = str(Path(eeg_path))
        eeg_info["path"] = eeg_path
        try:
            loaded = read_eeg(eeg_path)
            data = loaded["data"]
            sfreq = float(loaded["sfreq"])
            data = bandpass(data, sfreq)
            eeg_info.update({
                "format": loaded["format"],
                "sfreq_hz": round(sfreq, 3),
                "channels": loaded["channels"],
                "duration_s": round(float(loaded["duration_s"]), 2),
                "file_markers": loaded.get("markers") or [],
                "notes": loaded.get("notes") or [],
            })
            checks.append({"name": "文件读取", "ok": True,
                           "detail": f"{loaded['format']} · {len(loaded['channels'])} 通道 · {sfreq:.0f} Hz"})
        except (EegReadError, OSError, ValueError) as exc:
            missing.append(item("eeg_unreadable", "脑电文件无法读取", str(exc),
                                "确认文件完整、格式为 EDF/BDF/CSV/TSV/OpenBCI txt；必要时用 OpenBCI GUI 重新导出。"))

    if data is not None and sfreq:
        checks_sig, missing_sig = signal_checks(data, eeg_info["channels"], sfreq)
        checks.extend(checks_sig)
        missing.extend(missing_sig)

    # ---------- 通道与采样率 ----------
    picked = None
    if data is not None and payload is not None:
        wanted = model_info["channels"]
        picked, unresolved = resolve_channels(eeg_info["channels"], wanted)
        if unresolved or (wanted and len(picked) != len(wanted)):
            missing.append(item(
                "channel_mismatch", "通道顺序与模型不匹配",
                f"模型需要 {wanted}，文件实际为 {eeg_info['channels'][:16]}。未匹配：{unresolved or '数量不一致'}。",
                "按训练时的接线与通道顺序重新导出脑电，或在模型侧确认 channels 字段；"
                "不要用通道顺序不同的文件直接套模型。"))
            checks.append({"name": "通道顺序", "ok": False, "detail": f"未匹配 {unresolved}"})
            picked = None
        else:
            checks.append({"name": "通道顺序", "ok": True,
                           "detail": f"{len(picked)} 通道按模型顺序取用"})
    if data is not None and payload is not None and picked is not None:
        target = model_info["sfreq_model"] or 1000.0
        data, sfreq = resample_to(data, sfreq, target)
        checks.append({"name": "采样率", "ok": True,
                       "detail": f"文件 {eeg_info['sfreq_hz']} Hz → 模型 {target:.0f} Hz"})
        eeg_info["sfreq_model_input"] = round(sfreq, 3)

    # ---------- 事件 ----------
    events: list[dict] = []
    event_source = None
    if args.markers:
        try:
            events = read_markers_csv(Path(args.markers))
            event_source = "markers_csv"
        except (OSError, ValueError) as exc:
            warnings.append(f"标记 CSV 读取失败：{exc}")
    if not events and alignment["feedback_markers"]:
        events = [{"label": m["label"], "eeg_time_s": m["eeg_time_s"],
                   "video_time_s": m.get("video_time_s"),
                   "source": m.get("source") or "feedback_marker"}
                  for m in alignment["feedback_markers"]]
        event_source = events[0]["source"]
    if not events and eeg_info.get("file_markers"):
        hinted = [m for m in eeg_info["file_markers"] if is_feedback_label(m["label"])]
        if hinted:
            events = [{"label": m["label"], "eeg_time_s": m["time_s"], "source": "file_marker"}
                      for m in hinted]
            event_source = "file_marker"

    if model_absent and args.mode == "scan":
        missing.append(item(
            "model", "滑窗扫描需要个人模型",
            "未找到 models/personal_errp_lda.pkl；滑窗扫描只能靠模型打分。",
            "先在网页核验若干反馈窗口，用 analysis/train_personal_model.py 训练个人模型；"
            "或改用事件模式（按反馈标记直接截窗）。"))

    if args.mode == "event" and not events:
        anchor_labels = alignment.get("anchor_labels") or []
        file_labels = [m["label"] for m in (eeg_info.get("file_markers") or [])][:8]
        available = "、".join(dict.fromkeys(anchor_labels + file_labels))
        missing.append(item(
            "feedback_markers", "缺少反馈事件标记",
            "没有找到「使用者看到实验结果/收到反馈」的时刻。"
            + (f"现有标记只有：{available}；它们是对齐锚点，不能当反馈事件打分。" if available
               else "复盘 eeg.markers 为空，文件内也未写入 Marker，且未提供标记 CSV。"),
            "补一份反馈事件标记（CSV：eeg_time_s[, video_time_s, label]），"
            "或在 findings.json 的 eeg.feedback_markers 里登记；"
            "采集时也可把反馈出现时刻写入 Marker Channel。"))
        warnings.append("如需无事件锚点的辅助扫描，可显式选择「滑窗扫描」；其误报率高，只作线索。")

    # ---------- 打分 ----------
    candidates: list[dict] = []
    skipped: list[dict] = []
    if data is not None and payload is not None and picked is not None and not model_error:
        signal = data[picked]
        eeg_info["n_channels_model"] = len(picked)
        eeg_info["n_channels_used"] = len(picked)
        wpre = int(round(abs(model_info["tmin_s"] or WINDOW_PRE_S) * sfreq))
        wpost = int(round((model_info["tmax_s"] or WINDOW_POST_S) * sfreq))
        if args.mode == "scan":
            candidates = scan_candidates(payload["detector"], signal, sfreq, args.threshold,
                                     duration_s=eeg_info.get("duration_s"))
            event_source = "scan"
            warnings.append("滑窗扫描没有事件锚点，候选只表示「波形像 ErrP」，需逐条回看录像确认。")
            if model_info.get("scope") == "synthetic_demo":
                warnings.append(
                    "合成演示模型在真实数据上分数会饱和（常接近 1.0），本轮候选只用于验证界面链路，不具参考价值。")
        elif events:
            candidates, skipped = score_events(payload["detector"], signal, sfreq, events, wpre, wpost)
            if skipped:
                warnings.append(f"{len(skipped)} 个事件因窗超出记录范围被跳过。")
    elif data is not None and model_absent and args.mode == "event" and events:
        # 冷启动：没有个人模型时不做判定，只把每次反馈事件截成待核验窗口
        signal = data
        eeg_info["n_channels_used"] = int(data.shape[0])
        wpre = int(round(WINDOW_PRE_S * sfreq))
        wpost = int(round(WINDOW_POST_S * sfreq))
        candidates, skipped = cold_start_events(events, signal.shape[1], sfreq, wpre, wpost)
        event_source = events[0].get("source") or "feedback_marker"
        warnings.append(
            "没有个人模型：本次不评分，按反馈事件直接截窗；逐条核验后可用这些标签训练个人模型。")
        if skipped:
            warnings.append(f"{len(skipped)} 个事件因窗超出记录范围被跳过。")

    offset = alignment["offset_s"]
    lookback = max(0.0, float(args.lookback_s))
    for i, cand in enumerate(candidates, start=1):
        cand["id"] = f"E{i}"
        cand["label_text"] = ("待核验窗口" if cand.get("scoring") == "untrained"
                              else "疑似 ErrP，待核验")
        video_t = None
        if alignment["mode"] != "none" and offset is not None:
            video_t = float(cand["eeg_time_s"]) - float(offset)
            if video_t < 0:
                video_t = None
        cand["video_time_s"] = round(video_t, 3) if video_t is not None else None
        duration = alignment.get("video_duration_s")
        mode = alignment["mode"]
        jumpable = bool(
            mode in ("verified", "inferred") and video_t is not None
            and video_t <= (duration + 1.0 if duration else video_t + 1.0)
        )
        cand["jump"] = {
            "enabled": jumpable,
            "target_s": round(max(0.0, video_t - lookback), 3) if video_t is not None else None,
            "lookback_s": lookback,
            "estimated": mode == "inferred",
            "tolerance_s": alignment.get("tolerance_s") if mode == "inferred" else None,
            "note": (
                ("已核对对齐：从察觉前 " if mode == "verified" else "推定对齐（±0.5 s）：从察觉前 ")
                + f"{lookback:g} s 开始回看"
                + ("" if mode == "verified" else "，需核对")
            ) if jumpable else None,
        }
        cand["window"] = {
            "t0": round(float(cand["eeg_time_s"]) - abs(model_info["tmin_s"] or WINDOW_PRE_S), 3),
            "t1": round(float(cand["eeg_time_s"]) + (model_info["tmax_s"] or WINDOW_POST_S), 3),
        }

    candidates.sort(key=lambda c: (
        0 if c.get("flag") else 1,
        -(c["score"] or 0.0) if c.get("flag") else c["eeg_time_s"]))

    flagged = [c for c in candidates if c.get("flag")]

    if alignment["mode"] == "inferred":
        warnings.append("视频↔脑电只有文件时间戳推定的偏移（推定对齐 ±0.5 s）：可以跳转，但时间需核对。")
    elif alignment["mode"] == "none":
        warnings.append("没有可用的视频对齐：候选只显示脑电时刻与波形，跳转需先核对对齐。")

    if not missing and not candidates:
        warnings.append("有事件、但没有产出候选；请检查事件是否落在记录范围内。")

    result = {
        "ok": not missing,
        "schema": "labpulse.errp_candidates/v1",
        "generated_at": datetime.now().astimezone().isoformat(timespec="seconds"),
        "session_id": session.get("session_id") or (session_path.parent.name if session_path else None),
        "mode": args.mode,
        "eeg": {k: v for k, v in eeg_info.items() if k != "file_markers"},
        "model": model_info,
        "alignment": alignment,
        "events": {"source": event_source, "count": len(events)},
        "checks": checks,
        "missing": missing,
        "warnings": warnings,
        "candidates": candidates,
        "skipped_events": skipped,
        "summary": {
            "n_events": len(events),
            "n_scored": len([c for c in candidates if c.get("score") is not None]),
            "n_flagged": len(flagged),
            "rule": ("未训练：每个反馈事件直接取窗，flag=true" if model_absent
                     else f"flag = P(ErrP) ≥ {FLAG_MIN_SCORE} 且高于全段 {FLAG_MIN_PERCENTILE:g}% 时间点"),
            "model_scope": model_info.get("scope"),
        },
        "limits": [
            "候选只是「疑似 ErrP，待核验」；不得据此判定操作对错。",
            "个人模型只适用于本人、同一设备与同一接线（setup_id）。",
            "合成演示模型只能验证流程，不能用于真实结论。",
            "视频仍是主证据；推定对齐（±0.5 s）的录像时间需人工核对。",
        ],
    }

    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(text + "\n", encoding="utf-8")
    print(text)
    return 0 if not missing else 2


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
