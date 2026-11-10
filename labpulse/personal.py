"""个人 ErrP 数据准备：只读取用户自己的 OpenBCI 记录与事件表。

这里刻意不导入公开数据集读取函数。个人模型只能由本模块产出的数据训练；
公开 ErrP-HRI 模型保留在 scripts/train_errp_model.py，二者用途在模型文件中
用 model_scope 区分。

事件表约定（中文或英文字段均可）：
- 视频段：与 session.json 的 video_segments[].id 一致
- 视频时间：结果出现的视频内秒数或 mm:ss.s（可后填）
- 实际结果：正常 / 异常
- 是否看到结果：是 / 否 / 不确定
- 是否意识到异常：是 / 否 / 不确定
- 现场计时：现场索引用，训练不直接采用；最终以视频时间和对齐锚点为准
"""
from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .detect import SlidingErrPDetector
from .io import read_openbci_txt

DEFAULT_CHANNELS = [f"EXG{i}" for i in range(16)]
TMIN, TMAX = -0.2, 0.6


@dataclass
class Event:
    csv_row: int
    event_id: str
    segment: str
    video_time_s: float | None
    outcome: str | None
    saw_result: str | None
    aware_abnormal: str | None
    event_type: str = ""
    clock: str = ""
    note: str = ""
    reasons: list[str] = field(default_factory=list)
    label: int | None = None
    eeg_time_s: float | None = None
    eeg_row: int | None = None
    quality: str = "unknown"
    quality_detail: dict[str, Any] = field(default_factory=dict)
    split: str = ""
    session_id: str = ""


def parse_time_s(value: Any) -> float | None:
    """接受 12.5、00:12.5、00:00:12.500 或空值。"""
    if value is None:
        return None
    if isinstance(value, (int, float, np.integer, np.floating)):
        if np.isnan(value):
            return None
        return float(value)
    text = str(value).strip().replace("，", ".")
    if not text or text.lower() in {"nan", "none", "null", "-", "—"}:
        return None
    try:
        return float(text)
    except ValueError:
        pass
    parts = text.split(":")
    if len(parts) not in (2, 3):
        raise ValueError(f"无法识别时间：{value!r}")
    try:
        nums = [float(p) for p in parts]
    except ValueError as exc:
        raise ValueError(f"无法识别时间：{value!r}") from exc
    if any(n < 0 for n in nums):
        raise ValueError(f"时间不能为负：{value!r}")
    if len(parts) == 2:
        return nums[0] * 60 + nums[1]
    return nums[0] * 3600 + nums[1] * 60 + nums[2]


def _choice(value: Any, yes: set[str], no: set[str], unsure: set[str],
            field_name: str) -> str | None:
    text = str(value or "").strip().lower().replace(" ", "")
    if not text:
        return None
    if text in yes:
        return "yes"
    if text in no:
        return "no"
    if text in unsure:
        return "unsure"
    raise ValueError(f"{field_name} 只能是 是/否/不确定，实际为 {value!r}")


def normalize_outcome(value: Any) -> str | None:
    text = str(value or "").strip().lower().replace(" ", "")
    if not text:
        return None
    if text in {"正常", "正常结果", "无异常", "没错", "normal", "ok", "correct", "0"}:
        return "normal"
    if text in {"异常", "错误", "出错", "有问题", "abnormal", "error", "wrong", "1"}:
        return "abnormal"
    raise ValueError(f"实际结果只能填 正常/异常，实际为 {value!r}")


def normalize_yes_no(value: Any, field_name: str) -> str | None:
    return _choice(
        value,
        {"是", "有", "看到", "看到了", "意识到", "yes", "y", "true", "1"},
        {"否", "没有", "没看到", "未看到", "没意识到", "未意识到", "no", "n", "false", "0"},
        {"不确定", "不清楚", "记不清", "说不清", "unsure", "unknown", "?"},
        field_name,
    )


_COLUMN_ALIASES = {
    "序号": "event_id", "事件编号": "event_id", "编号": "event_id",
    "event_id": "event_id", "id": "event_id",
    "视频段": "segment", "视频段号": "segment", "视频片段": "segment",
    "segment": "segment", "video_segment": "segment",
    "视频时间": "video_time_s", "视频时刻": "video_time_s", "视频内时间": "video_time_s",
    "video_time": "video_time_s", "video_time_s": "video_time_s",
    "现场计时": "clock", "计时": "clock", "相对计时": "clock", "clock": "clock",
    "实际结果": "outcome", "结果": "outcome", "outcome": "outcome",
    "是否看到结果": "saw_result", "看到结果": "saw_result", "saw_result": "saw_result",
    "是否意识到异常": "aware_abnormal", "意识到异常": "aware_abnormal",
    "aware_abnormal": "aware_abnormal",
    "异常类型": "event_type", "event_type": "event_type",
    "备注": "note", "note": "note",
}
_REQUIRED_COLUMNS = {"segment", "video_time_s", "outcome", "saw_result", "aware_abnormal"}


def _read_csv_any_encoding(path: Path) -> pd.DataFrame:
    last_error = None
    for encoding in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return pd.read_csv(path, dtype=str, keep_default_na=False, encoding=encoding)
        except UnicodeDecodeError as exc:
            last_error = exc
    raise ValueError(f"无法读取事件表编码：{path}") from last_error


def load_events(path: str | Path) -> list[Event]:
    path = Path(path)
    df = _read_csv_any_encoding(path)
    df.columns = [str(c).strip() for c in df.columns]
    mapped: dict[str, str] = {}
    for col in df.columns:
        key = _COLUMN_ALIASES.get(col.strip().lower()) or _COLUMN_ALIASES.get(col.strip())
        if key:
            if key in mapped:
                raise ValueError(f"事件表有重复字段：{mapped[key]} / {col}")
            mapped[key] = col
    missing = _REQUIRED_COLUMNS - set(mapped)
    if missing:
        raise ValueError(f"事件表缺少字段：{', '.join(sorted(missing))}")

    events: list[Event] = []
    core_cols = [mapped[k] for k in ("video_time_s", "outcome", "saw_result", "aware_abnormal")]
    for i, row in df.iterrows():
        # 预留空白行只填了编号/视频段时不算事件；开始填写结果或时间才纳入审查。
        if not any(str(row.get(c, "")).strip() for c in core_cols):
            continue
        csv_row = int(i) + 2  # 含表头，便于用户回 Excel 定位
        event_id = str(row.get(mapped.get("event_id", ""), "")).strip() or f"E{csv_row:03d}"
        segment = str(row.get(mapped["segment"], "")).strip()
        try:
            video_time = parse_time_s(row.get(mapped["video_time_s"], ""))
            outcome = normalize_outcome(row.get(mapped["outcome"], ""))
            saw = normalize_yes_no(row.get(mapped["saw_result"], ""), "是否看到结果")
            aware = normalize_yes_no(row.get(mapped["aware_abnormal"], ""), "是否意识到异常")
        except ValueError as exc:
            raise ValueError(f"事件表第 {csv_row} 行：{exc}") from exc
        events.append(Event(
            csv_row=csv_row,
            event_id=event_id,
            segment=segment,
            video_time_s=video_time,
            outcome=outcome,
            saw_result=saw,
            aware_abnormal=aware,
            event_type=str(row.get(mapped.get("event_type", ""), "")).strip(),
            clock=str(row.get(mapped.get("clock", ""), "")).strip(),
            note=str(row.get(mapped.get("note", ""), "")).strip(),
        ))
    return events


def classify_event(event: Event) -> tuple[int | None, list[str]]:
    """把现场记录映射为二分类标签；不确定/矛盾一律排除。"""
    reasons: list[str] = []
    if not event.segment:
        reasons.append("未填视频段")
    if event.video_time_s is None:
        reasons.append("视频时间未填")
    if event.outcome is None:
        reasons.append("实际结果未填")
    if event.saw_result is None:
        reasons.append("是否看到结果未填")
    if event.aware_abnormal is None:
        reasons.append("是否意识到异常未填")
    if reasons:
        return None, reasons
    if event.saw_result == "unsure":
        reasons.append("是否看到结果记不清")
    elif event.saw_result == "no":
        reasons.append("当时未看到结果")
    if event.aware_abnormal == "unsure":
        reasons.append("是否意识到异常记不清")
    if reasons:
        return None, reasons

    if event.outcome == "abnormal":
        if event.aware_abnormal == "yes":
            return 1, []
        reasons.append("实际异常但当时未意识到异常")
    else:
        if event.aware_abnormal == "no":
            return 0, []
        reasons.append("实际正常却记为意识到异常，记录矛盾")
    return None, reasons


def load_session(path: str | Path) -> dict[str, Any]:
    path = Path(path)
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    base = path.parent
    data["_config_path"] = str(path)
    data["_base"] = str(base)
    data.setdefault("session_id", path.stem)
    data.setdefault("channels", DEFAULT_CHANNELS)
    data.setdefault("alignment_reviewed", False)

    if not data.get("session_id"):
        raise ValueError(f"{path} 缺少 session_id")
    if not data.get("eeg_file"):
        raise ValueError(f"{path} 缺少 eeg_file")
    if not data.get("events_file"):
        raise ValueError(f"{path} 缺少 events_file")
    data["eeg_file"] = str((base / data["eeg_file"]).resolve()
                           if not Path(data["eeg_file"]).is_absolute()
                           else Path(data["eeg_file"]).resolve())
    data["events_file"] = str((base / data["events_file"]).resolve()
                              if not Path(data["events_file"]).is_absolute()
                              else Path(data["events_file"]).resolve())

    segments = data.get("video_segments") or data.get("segments") or []
    if not isinstance(segments, list) or not segments:
        raise ValueError(f"{path} 缺少 video_segments")
    seen = set()
    normalized = []
    for seg in segments:
        sid = str(seg.get("id", "")).strip()
        if not sid or sid in seen:
            raise ValueError(f"{path} 的视频段 id 为空或重复：{sid!r}")
        seen.add(sid)
        try:
            marker = int(seg["marker"])
            anchor = float(seg["anchor_video_s"])
            duration = float(seg["duration_s"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError(f"{path} 的视频段 {sid} 缺少 marker/anchor_video_s/duration_s") from exc
        if anchor < 0 or duration <= 0 or anchor > duration:
            raise ValueError(f"{path} 的视频段 {sid} 时间范围不合理")
        video = seg.get("video_file")
        video_path = None
        if video:
            video_path = (base / video).resolve() if not Path(video).is_absolute() else Path(video).resolve()
            video_path = str(video_path)
        normalized.append({
            "id": sid, "marker": marker, "anchor_video_s": anchor,
            "duration_s": duration, "video_file": video_path,
            "note": str(seg.get("note", "")),
        })
    data["video_segments"] = normalized
    data["channels"] = [str(c).strip() for c in data["channels"]]
    data["setup_id"] = str(data.get("setup_id", "")).strip()
    return data


def split_test_segment(value: str, sessions: list[dict[str, Any]]) -> tuple[str, str] | None:
    text = str(value or "").strip()
    if not text:
        return None
    if ":" in text:
        sid, seg = text.split(":", 1)
        return sid.strip(), seg.strip()
    found = [(s["session_id"], seg["id"]) for s in sessions for seg in s["video_segments"]
             if seg["id"] == text]
    if len(found) == 1:
        return found[0]
    return None


def marker_time_map(raw, meta) -> dict[int, float]:
    marker = np.nan_to_num(meta["marker"])
    sample_time = np.asarray(meta["sample_time_s"], dtype=float)
    nz = np.nonzero(marker)[0]
    if not len(nz):
        return {}
    groups = np.split(nz, np.nonzero(np.diff(nz) > 1)[0] + 1)
    out: dict[int, float] = {}
    for group in groups:
        row = int(group[0])
        value = int(round(float(marker[row])))
        out.setdefault(value, float(sample_time[row]))
    return out


def _quality(raw_epoch, filt_epoch, gap_samples, channels, max_p95_uv,
             max_noisy_channels) -> tuple[str, dict[str, Any]]:
    raw_epoch = np.asarray(raw_epoch, dtype=float)
    filt_epoch = np.asarray(filt_epoch, dtype=float)
    p95 = np.percentile(np.abs(filt_epoch), 95, axis=1)
    std = np.std(raw_epoch, axis=1)
    railed = np.max(np.abs(raw_epoch), axis=1) >= 180000
    flat = std < 0.5
    noisy = p95 > max_p95_uv
    critical = railed | flat
    bad_names = [channels[i] for i in np.nonzero(critical | noisy)[0]]
    detail = {
        "p95_abs_uV": [round(float(x), 1) for x in p95],
        "railed": [channels[i] for i in np.nonzero(railed)[0]],
        "flatline": [channels[i] for i in np.nonzero(flat)[0]],
        "noisy": [channels[i] for i in np.nonzero(noisy)[0]],
        "gap_samples": int(gap_samples),
    }
    if critical.any():
        return "bad", {**detail, "reason": f"饱和/平线通道：{','.join(channels[i] for i in np.nonzero(critical)[0])}"}
    if noisy.sum() >= max_noisy_channels or gap_samples > 20:
        return "bad", {**detail, "reason": f"大幅伪迹通道 {noisy.sum()} 个或窗内丢样 {gap_samples} 个"}
    if noisy.any() or gap_samples > 5:
        return "marginal", detail
    return "ok", detail


def build_personal_dataset(sessions: list[dict[str, Any]], *,
                           test_segment: tuple[str, str] | None,
                           min_train_per_class: int,
                           min_test_per_class: int,
                           max_p95_uv: float = 500.0,
                           max_noisy_channels: int = 2) -> dict[str, Any]:
    """读取并校验个人数据，返回训练/测试集与逐事件审查记录。"""
    blocking: list[str] = []
    setup_ids: set[str] = set()
    all_channels: list[list[str]] = []
    records: list[dict[str, Any]] = []
    x_train: list[np.ndarray] = []
    y_train: list[int] = []
    x_test: list[np.ndarray] = []
    y_test: list[int] = []
    session_summaries: list[dict[str, Any]] = []

    if test_segment is None:
        blocking.append("没有指定独立测试段；需要 session_id:segment_id，不能用训练段本身做测试")
    elif not any(
        s["session_id"] == test_segment[0] and
        any(seg["id"] == test_segment[1] for seg in s["video_segments"])
        for s in sessions
    ):
        blocking.append(f"测试段 {test_segment[0]}:{test_segment[1]} 不在会话配置中")
    if not sessions:
        blocking.append("没有可用会话")

    for session in sessions:
        sid = session["session_id"]
        setup_ids.add(session.get("setup_id", ""))
        all_channels.append(session["channels"])
        path = Path(session["eeg_file"])
        if not path.is_file():
            blocking.append(f"{sid}: 找不到脑电文件 {path}")
            continue
        raw, meta = read_openbci_txt(path)
        sfreq = float(raw.info["sfreq"])
        if abs(sfreq - 1000.0) > 1e-6:
            blocking.append(f"{sid}: 个人模型要求 1000 Hz，实际 {sfreq:g} Hz")
            continue
        acq = np.asarray(meta["sample_time_s"], dtype=float)
        n_times = raw.n_times
        marker_times = marker_time_map(raw, meta)
        events = load_events(session["events_file"])
        seg_by_id = {seg["id"]: seg for seg in session["video_segments"]}
        for seg in session["video_segments"]:
            if seg["marker"] not in marker_times:
                blocking.append(f"{sid}/{seg['id']}: 脑电中没有 marker {seg['marker']}")
            if seg.get("video_file") and not Path(seg["video_file"]).is_file():
                blocking.append(f"{sid}/{seg['id']}: 找不到视频 {seg['video_file']}")
            if not seg.get("video_file"):
                blocking.append(f"{sid}/{seg['id']}: 未提供 video_file，无法复核对齐")
        if not session.get("alignment_reviewed"):
            blocking.append(f"{sid}: 对齐尚未人工确认（alignment_reviewed=false）")

        session_summaries.append({
            "session_id": sid,
            "eeg_file": str(path),
            "events_file": session["events_file"],
            "setup_id": session.get("setup_id", ""),
            "markers": {str(k): v for k, v in sorted(marker_times.items())},
            "segments": session["video_segments"],
            "n_events": len(events),
            "alignment_reviewed": bool(session.get("alignment_reviewed")),
        })

        ch_idx = []
        for name in session["channels"]:
            if name not in raw.ch_names:
                blocking.append(f"{sid}: 通道不存在 {name}")
            else:
                ch_idx.append(raw.ch_names.index(name))
        channels = session["channels"]
        # 与 review_eeg.py 的核验路径一致：整段 1–30 Hz 滤波后再切窗。
        # 这样训练/核验不会因为逐窗滤波的边界差异而改变特征。
        raw.filter(1.0, 30.0, fir_design="firwin", verbose=False)
        for event in events:
            rec = {
                "session_id": sid, "csv_row": event.csv_row, "event_id": event.event_id,
                "segment": event.segment, "video_time_s": event.video_time_s,
                "outcome": event.outcome, "saw_result": event.saw_result,
                "aware_abnormal": event.aware_abnormal, "event_type": event.event_type,
                "clock": event.clock, "note": event.note, "label": None,
                "eeg_time_s": None, "eeg_row": None, "quality": "unknown",
                "quality_detail": {}, "split": "", "usable": False, "reasons": [],
            }
            label, reasons = classify_event(event)
            rec["label"] = label
            rec["reasons"] = list(reasons)
            if event.segment not in seg_by_id:
                rec["reasons"].append(f"视频段 {event.segment!r} 不在 session 配置中")
            if not session.get("alignment_reviewed"):
                rec["reasons"].append("对齐未人工确认")
            if rec["reasons"]:
                records.append(rec)
                continue
            seg = seg_by_id[event.segment]
            if (event.video_time_s is None or event.video_time_s > seg["duration_s"]
                    or event.video_time_s < seg["anchor_video_s"]):
                rec["reasons"].append("视频时间早于该段锚点或超出该段时长")
                records.append(rec)
                continue
            anchor_eeg = marker_times.get(seg["marker"])
            if anchor_eeg is None:
                rec["reasons"].append(f"缺少 marker {seg['marker']}")
                records.append(rec)
                continue
            eeg_time = anchor_eeg + (event.video_time_s - seg["anchor_video_s"])
            rec["eeg_time_s"] = round(float(eeg_time), 6)
            if eeg_time < acq[0] or eeg_time > acq[-1]:
                rec["reasons"].append("事件换算后超出脑电记录范围")
                records.append(rec)
                continue
            j = int(np.searchsorted(acq, eeg_time))
            candidates = [k for k in (j - 1, j) if 0 <= k < len(acq)]
            row = min(candidates, key=lambda k: abs(acq[k] - eeg_time))
            rec["eeg_row"] = int(row)

            pre = int(round(abs(TMIN) * sfreq))
            post = int(round(TMAX * sfreq))
            row0, row1 = row - pre, row + post + 1
            if row0 < 0 or row1 > n_times:
                rec["reasons"].append("[-0.2,+0.6]s 窗口超出记录边界")
                records.append(rec)
                continue
            filt_epoch = raw.get_data(start=row0, stop=row1)[ch_idx]
            raw_epoch = filt_epoch
            steps = np.asarray(meta["sample_steps"], dtype=np.int64)
            lo = max(0, row0 - 1)
            hi = min(len(steps), row1 - 1)
            gap = int(np.sum(np.maximum(steps[lo:hi] - 1, 0))) if hi > lo else 0
            quality, detail = _quality(
                raw_epoch, filt_epoch, gap, channels, max_p95_uv, max_noisy_channels,
            )
            rec["quality"] = quality
            rec["quality_detail"] = detail
            if quality == "bad":
                rec["reasons"].append(f"信号质量不合格：{detail.get('reason', '明显伪迹')}")
                records.append(rec)
                continue
            rec["usable"] = True
            is_test = test_segment == (sid, event.segment)
            rec["split"] = "test" if is_test else "train"
            x = filt_epoch[None, :, :].astype(np.float32)
            if is_test:
                x_test.append(x)
                y_test.append(int(label))
            else:
                x_train.append(x)
                y_train.append(int(label))
            records.append(rec)

    for c in all_channels:
        if c != all_channels[0]:
            blocking.append("不同会话的通道列表不一致")
            break
    if len(setup_ids) != 1 or "" in setup_ids:
        blocking.append("setup_id 缺失或跨会话不一致；不能把不同接线/佩戴位置的数据混训")

    train_pos = int(sum(y_train))
    train_neg = int(len(y_train) - train_pos)
    test_pos = int(sum(y_test))
    test_neg = int(len(y_test) - test_pos)
    deficits = {
        "train_normal": max(0, min_train_per_class - train_neg),
        "train_abnormal": max(0, min_train_per_class - train_pos),
        "test_normal": max(0, min_test_per_class - test_neg),
        "test_abnormal": max(0, min_test_per_class - test_pos),
    }
    if any(deficits.values()):
        blocking.append(
            f"有效样本不足：训练正常 {train_neg}/{min_train_per_class}、"
            f"训练异常 {train_pos}/{min_train_per_class}；"
            f"测试正常 {test_neg}/{min_test_per_class}、"
            f"测试异常 {test_pos}/{min_test_per_class}"
        )
    if x_train and np.asarray(x_train[0]).shape[2] < 10:
        blocking.append("训练窗过短，无法提取特征")

    return {
        "X_train": np.concatenate(x_train) if x_train else np.empty((0, 0, 0)),
        "y_train": np.asarray(y_train, dtype=int),
        "X_test": np.concatenate(x_test) if x_test else np.empty((0, 0, 0)),
        "y_test": np.asarray(y_test, dtype=int),
        "records": records,
        "blocking": blocking,
        "deficits": deficits,
        "counts": {
            "train_normal": train_neg, "train_abnormal": train_pos,
            "test_normal": test_neg, "test_abnormal": test_pos,
        },
        "sessions": session_summaries,
        "setup_id": next(iter(setup_ids), "") if len(setup_ids) == 1 else "",
        "channels": all_channels[0] if all_channels else DEFAULT_CHANNELS,
    }


def train_personal_detector(result: dict[str, Any], *, n_bins: int = 12) -> SlidingErrPDetector:
    """仅用 result 的训练段从头拟合；测试段不参与任何拟合。"""
    det = SlidingErrPDetector(
        win_s=0.8, step_s=0.1, feature_mode="bins", n_bins=n_bins,
    )
    det.fit(result["X_train"], result["y_train"])
    return det
