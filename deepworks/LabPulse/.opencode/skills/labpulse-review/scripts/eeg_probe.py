#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LabPulse 脑电探测：读取 EDF / BDF / CSV / OpenBCI txt 头部信息，并可根据时间标记估算视频↔脑电偏移。

用法：
  python eeg_probe.py <eeg_file> [--markers markers.csv] [--out probe.json] [--tolerance 0.05]

时间标记 CSV 至少包含两列：视频时间（秒）与脑电时间（秒），
列名可用 video_time_s / video / 视频时间 与 eeg_time_s / eeg / 脑电时间。

OpenBCI GUI 导出的 OpenBCI-RAW-*.txt 会自动跳过开头的 % 设备说明，
读取 EXG Channel、Timestamp 与 Marker Channel。

输出 offset 的含义：脑电时间 = 视频时间 + offset_s。
"""

import argparse
import json
import os
import re
import statistics
import sys

try:
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
except Exception:
    pass


def detect_delimiter(line):
    counts = [(d, line.count(d)) for d in [",", "\t", ";"]]
    counts.sort(key=lambda x: x[1], reverse=True)
    return counts[0][0] if counts[0][1] > 0 else ","


def probe_edf(path):
    with open(path, "rb") as fh:
        head = fh.read(256)
        if len(head) < 256:
            raise ValueError("文件不足 256 字节，不是有效的 EDF/BDF")
        is_bdf = head[0] == 0xFF and head[1:8] == b"BIOSEMI"
        if not is_bdf and head[0:8].decode("ascii", "replace").strip() != "0":
            raise ValueError("文件头不是 EDF/BDF")

        ns_raw = head[252:256].decode("ascii", "replace").strip()
        ns = int(ns_raw)
        header_bytes_raw = head[184:192].decode("ascii", "replace").strip()
        header_bytes = int(header_bytes_raw) if header_bytes_raw else 256 * (ns + 1)
        rest = fh.read(header_bytes - 256)
        if len(rest) < ns * 256:
            raise ValueError("头部信号信息不完整")

        bps = 3 if is_bdf else 2
        channels = []
        record_bytes = 0
        for i in range(ns):
            off = i * 256
            label = rest[off:off + 16].decode("ascii", "replace").strip() or f"CH{i + 1}"
            samples_raw = rest[off + 216:off + 224].decode("ascii", "replace").strip()
            samples = int(samples_raw) if samples_raw else 0
            if samples <= 0:
                raise ValueError(f"通道 {label} 每记录采样数异常")
            channels.append({"label": label, "samples_per_record": samples})
            record_bytes += samples * bps

        n_records_raw = head[236:244].decode("ascii", "replace").strip()
        n_records = int(n_records_raw) if n_records_raw else -1
        record_duration_raw = head[244:252].decode("ascii", "replace").strip()
        record_duration = float(record_duration_raw) if record_duration_raw else 1.0

        size = os.path.getsize(path)
        if n_records <= 0:
            n_records = max(0, (size - header_bytes) // record_bytes)

        sfreq = channels[0]["samples_per_record"] / record_duration if record_duration else 0.0
        start_date = head[168:176].decode("ascii", "replace").strip()
        start_time = head[176:184].decode("ascii", "replace").strip()

    return {
        "format": "bdf" if is_bdf else "edf",
        "channels": [c["label"] for c in channels],
        "n_channels": len(channels),
        "sfreq_hz": round(sfreq, 6),
        "record_duration_s": record_duration,
        "n_records": n_records,
        "duration_s": round(n_records * record_duration, 3),
        "start_wallclock": f"{start_date} {start_time}".strip(),
        "size_bytes": size,
    }


def probe_openbci(path):
    """OpenBCI GUI 原始 TXT：跳过 % 说明行，读 EXG 通道、采样率与 Marker Channel。"""
    meta = {}
    header_line = None

    with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        for line in fh:
            stripped = line.strip()
            if not stripped:
                continue
            if stripped.startswith("%"):
                body = stripped.lstrip("%").strip()
                if "=" in body:
                    key, _, value = body.partition("=")
                    meta[key.strip()] = value.strip()
                continue
            if re.search(r"EXG\s*Channel\s*\d+", stripped, re.I):
                header_line = stripped
                break
            # 第一个非 % 行不是 OpenBCI 表头，按普通 CSV 处理
            return None

        if not header_line:
            return None

        delim = detect_delimiter(header_line)
        headers = [h.strip().strip('"') for h in header_line.split(delim)]

        def find_col(*patterns):
            for i, name in enumerate(headers):
                for pattern in patterns:
                    if re.match(pattern, name, re.I):
                        return i
            return -1

        sample_idx = find_col(r"^Sample\s*Index$", r"^(Sample|Index|#|序号)$")
        time_idx = find_col(r"^Timestamp$")
        formatted_idx = find_col(r"^Timestamp\s*\(Formatted\)$")
        marker_idx = find_col(r"^Marker\s*Channel$", r"^Marker$")

        exg_cols = []
        for i, name in enumerate(headers):
            m = re.match(r"^EXG\s*Channel\s*(\d+)", name, re.I) or re.match(r"^EXG\s*(\d+)", name, re.I)
            if m:
                exg_cols.append((i, int(m.group(1))))
        exg_cols.sort(key=lambda x: x[1])
        if not exg_cols:
            return None

        max_exg_idx = max(i for i, _ in exg_cols)
        meta_rate = None
        for key, value in meta.items():
            if "sample rate" in key.lower():
                m = re.search(r"([\d.]+)", value)
                if m:
                    meta_rate = float(m.group(1))
                break

        rows = 0
        first_sample = None
        last_sample = None
        first_time = None
        last_time = None
        first_formatted = ""
        marker_events = []
        prev_marker = 0.0
        sample_monotonic = True
        prev_sample = None

        for line in fh:
            stripped = line.strip()
            if not stripped:
                continue
            cells = [c.strip() for c in stripped.split(delim)]
            if len(cells) <= max_exg_idx:
                continue

            any_value = False
            for idx, _ in exg_cols:
                try:
                    float(cells[idx])
                    any_value = True
                except (ValueError, IndexError):
                    pass
            if not any_value:
                continue

            rows += 1

            sample_value = None
            if 0 <= sample_idx < len(cells):
                try:
                    sample_value = float(cells[sample_idx])
                except ValueError:
                    pass
            if sample_value is not None:
                if prev_sample is not None and sample_value < prev_sample:
                    sample_monotonic = False
                prev_sample = sample_value
                if first_sample is None:
                    first_sample = sample_value
                last_sample = sample_value

            time_value = None
            if 0 <= time_idx < len(cells):
                try:
                    time_value = float(cells[time_idx])
                except ValueError:
                    pass
            if time_value is not None:
                if first_time is None:
                    first_time = time_value
                last_time = time_value

            if not first_formatted and 0 <= formatted_idx < len(cells):
                first_formatted = cells[formatted_idx]

            if 0 <= marker_idx < len(cells):
                try:
                    marker_value = float(cells[marker_idx])
                except ValueError:
                    marker_value = 0.0
                if marker_value != 0 and marker_value != prev_marker:
                    marker_events.append((sample_value, time_value, rows - 1, marker_value))
                prev_marker = marker_value

    if rows <= 0:
        raise ValueError("OpenBCI TXT 没有数据行")

    sfreq = meta_rate
    if not sfreq or sfreq <= 0:
        if first_time is not None and last_time is not None and last_time > first_time:
            span = last_time - first_time
            if span > 1e6:  # Unix 毫秒
                span /= 1000.0
            sfreq = (rows - 1) / span if span > 0 else 0.0
    if not sfreq or sfreq <= 0:
        sfreq = 250.0

    use_sample_axis = (
        sample_monotonic
        and first_sample is not None
        and last_sample is not None
        and last_sample >= first_sample
    )

    if use_sample_axis:
        duration = (last_sample - first_sample) / sfreq
        time_source = "sample_index"
    elif first_time is not None and last_time is not None:
        span = last_time - first_time
        if span > 1e6 or abs(first_time) > 1e11:
            span /= 1000.0
        duration = max(0.0, span)
        time_source = "timestamp"
    else:
        duration = rows / sfreq
        time_source = "row_count"

    markers = []
    for sample_value, time_value, row_index, marker_value in marker_events:
        if use_sample_axis and sample_value is not None:
            marker_time = (sample_value - first_sample) / sfreq
        elif first_time is not None and time_value is not None:
            scale = 1000.0 if (abs(first_time) > 1e11 or last_time - first_time > 1e6) else 1.0
            marker_time = (time_value / scale) - (first_time / scale)
        else:
            marker_time = row_index / sfreq
        label = f"Marker {marker_value:g}"
        markers.append({"time_s": round(marker_time, 6), "label": label})

    return {
        "format": "openbci",
        "channels": [f"EXG{n}" for _, n in exg_cols],
        "n_channels": len(exg_cols),
        "sfreq_hz": round(float(sfreq), 6),
        "duration_s": round(float(duration), 3),
        "start_wallclock": first_formatted,
        "rows": rows,
        "markers": markers,
        "marker_count": len(markers),
        "time_source": time_source,
        "board": meta.get("Board", ""),
        "header_channels": meta.get("Number of channels", ""),
        "size_bytes": os.path.getsize(path),
    }


def probe_csv(path):
    with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        header_line = ""
        for line in fh:
            stripped = line.strip()
            if not stripped or stripped.startswith("%"):
                continue
            header_line = stripped
            break
        if not header_line:
            raise ValueError("CSV 为空")
        delim = detect_delimiter(header_line)
        headers = [h.strip().strip('"') for h in header_line.split(delim)]

        time_idx = None
        for i, h in enumerate(headers):
            if h.lower() in ("time", "timestamp", "t", "sec", "seconds") or "时间" in h or "秒" in h:
                time_idx = i
                break

        rows = 0
        first_time = None
        last_time = None
        prev_time = None
        diffs = []
        series_count = {}
        for line in fh:
            line = line.strip()
            if not line:
                continue
            parts = line.split(delim)
            rows += 1
            for i in range(len(parts)):
                try:
                    float(parts[i])
                    series_count[i] = series_count.get(i, 0) + 1
                except ValueError:
                    pass
            if time_idx is not None and time_idx < len(parts):
                try:
                    t = float(parts[time_idx])
                except ValueError:
                    continue
                if first_time is None:
                    first_time = t
                if prev_time is not None:
                    diffs.append(t - prev_time)
                prev_time = t
                last_time = t

    if rows <= 0:
        raise ValueError("CSV 没有数据行")

    sfreq = 0.0
    duration = 0.0
    if time_idx is not None and diffs:
        diffs = sorted(d for d in diffs if d > 0)
        if diffs:
            median = diffs[len(diffs) // 2]
            sfreq = 1.0 / median if median > 0 else 0.0
        if first_time is not None and last_time is not None:
            duration = max(0.0, last_time - first_time)

    channel_idx = [i for i in range(len(headers)) if i != time_idx and series_count.get(i, 0) >= rows * 0.5]
    channels = [headers[i] or f"CH{i}" for i in channel_idx]

    return {
        "format": "csv",
        "channels": channels,
        "n_channels": len(channels),
        "sfreq_hz": round(sfreq, 6),
        "duration_s": round(duration, 3),
        "rows": rows,
        "has_time_column": time_idx is not None,
        "time_column": headers[time_idx] if time_idx is not None else None,
        "size_bytes": os.path.getsize(path),
    }


def probe_markers(path, tolerance):
    with open(path, "r", encoding="utf-8-sig", errors="replace", newline="") as fh:
        header_line = fh.readline().strip()
        if not header_line:
            raise ValueError("标记文件为空")
        delim = detect_delimiter(header_line)
        headers = [h.strip().strip('"') for h in header_line.split(delim)]

        v_idx = None
        e_idx = None
        for i, h in enumerate(headers):
            low = h.lower()
            is_video_time = ("video" in low or "视频" in h) and ("time" in low or "时间" in h or low in ("video", "视频"))
            is_eeg_time = ("eeg" in low or "脑电" in h) and ("time" in low or "时间" in h or low in ("eeg", "脑电"))
            if v_idx is None and is_video_time:
                v_idx = i
            if e_idx is None and is_eeg_time:
                e_idx = i
        if v_idx is None or e_idx is None:
            raise ValueError(f"标记文件需要视频时间列与脑电时间列，当前表头：{headers}")

        offsets = []
        for line in fh:
            parts = line.strip().split(delim)
            if len(parts) <= max(v_idx, e_idx):
                continue
            try:
                tv = float(parts[v_idx])
                te = float(parts[e_idx])
            except ValueError:
                continue
            offsets.append(te - tv)

    if not offsets:
        raise ValueError("标记文件中没有可解析的成对时间")

    offsets_sorted = sorted(offsets)
    median = offsets_sorted[len(offsets_sorted) // 2]
    spread = max(offsets) - min(offsets)
    return {
        "count": len(offsets),
        "median_offset_s": round(median, 4),
        "min_offset_s": round(min(offsets), 4),
        "max_offset_s": round(max(offsets), 4),
        "spread_s": round(spread, 4),
        "aligned": spread <= tolerance,
        "tolerance_s": tolerance,
        "offsets_s": [round(o, 4) for o in offsets[:50]],
    }


def main():
    ap = argparse.ArgumentParser(description="LabPulse 脑电探测")
    ap.add_argument("eeg", help="脑电文件（EDF/BDF/CSV/OpenBCI txt）")
    ap.add_argument("--markers", help="时间标记 CSV（视频时间, 脑电时间）")
    ap.add_argument("--out", help="把结果写入 JSON 文件")
    ap.add_argument("--tolerance", type=float, default=0.05, help="对齐判定容差（秒），默认 0.05")
    args = ap.parse_args()

    path = os.path.abspath(args.eeg)
    if not os.path.isfile(path):
        print(json.dumps({"ok": False, "error": f"文件不存在：{path}"}, ensure_ascii=False))
        return 2

    ext = os.path.splitext(path)[1].lower()
    if ext in (".edf", ".bdf"):
        info = probe_edf(path)
    elif ext in (".csv", ".tsv", ".txt"):
        info = probe_openbci(path)
        if info is None:
            info = probe_csv(path)
    else:
        # 先按 EDF/BDF 试，再按 CSV 试
        try:
            info = probe_edf(path)
        except Exception:
            info = probe_csv(path)

    result = {"ok": True, "path": path, **info}

    if args.markers:
        try:
            result["markers"] = probe_markers(os.path.abspath(args.markers), args.tolerance)
            result["suggested_offset_s"] = result["markers"]["median_offset_s"]
            result["alignment_ok"] = result["markers"]["aligned"]
        except Exception as exc:
            result["markers"] = {"error": str(exc)}
            result["alignment_ok"] = False
    else:
        result["alignment_ok"] = False

    text = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        out_path = os.path.abspath(args.out)
        os.makedirs(os.path.dirname(out_path) or ".", exist_ok=True)
        with open(out_path, "w", encoding="utf-8") as fh:
            fh.write(text)
    print(text)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
        sys.exit(1)
