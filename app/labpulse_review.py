"""LabPulse 实验复盘：查看 DeepWorks 生成的 findings.json、视频与脑电。"""
import json
import sys
from html import escape
from io import BytesIO
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import streamlit as st

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from labpulse.io import read_openbci_txt  # noqa: E402
from labpulse.report import render_report  # noqa: E402

st.set_page_config(page_title="LabPulse · 实验复盘", page_icon="◈", layout="wide")
plt.rcParams["font.sans-serif"] = ["Microsoft YaHei", "SimHei", "DejaVu Sans"]
plt.rcParams["axes.unicode_minus"] = False

EEG_STATUS_TXT = {
    "ok": None,
    "missing": "未提供脑电文件。以下疑点仅依据视频画面。",
    "misaligned": "脑电与视频时间未对齐。以下疑点仅依据视频画面。",
    "poor_quality": "脑电质量不足，无法提供判断。以下疑点仅依据视频画面。",
    "no_model": "个人 ErrP 模型尚未训练，脑电无法提供判断。以下疑点仅依据视频画面。",
}


def html(content):
    st.markdown(content, unsafe_allow_html=True)


def esc(value):
    return escape(str(value), quote=True)


def timecode(seconds, precise=False):
    seconds = max(0.0, float(seconds))
    if precise:
        tenths = round(seconds * 10)
        minutes, rem = divmod(tenths, 600)
        return f"{minutes:02d}:{rem // 10:02d}.{rem % 10}"
    minutes, rem = divmod(int(seconds), 60)
    return f"{minutes:02d}:{rem:02d}"


def time_range(candidate):
    start = timecode(candidate["t_start_s"], True)
    end = candidate.get("t_end_s")
    return f"{start} – {timecode(end, True)}" if end is not None else start


def section(title, subtitle="", aside=""):
    html(
        f'<div class="lp-pane-title"><div><h2>{esc(title)}</h2>'
        + (f"<p>{esc(subtitle)}</p>" if subtitle else "")
        + '</div>'
        + (f'<span class="lp-time">{esc(aside)}</span>' if aside else "")
        + '</div>'
    )


def badge(text, color="blue"):
    return f'<span class="lp-pill lp-pill--{color}">{esc(text)}</span>'


def verdict_badge(candidate, eeg_status):
    if eeg_status != "ok":
        return badge("脑电不可判断")
    verdict = candidate.get("eeg_verdict") or ""
    if verdict.startswith("脑电支持"):
        return badge("有脑电线索", "mint")
    if verdict.startswith("脑电未见"):
        return badge("未见典型反应")
    if "偏高" in verdict:
        return badge("分数偏高 · 待复核", "amber")
    return badge("脑电待核查")


@st.cache_data(show_spinner="读取脑电文件…")
def load_eeg(eeg_path, modified_ns):
    raw, _ = read_openbci_txt(eeg_path)
    return raw.get_data(), float(raw.info["sfreq"]), list(raw.ch_names)


@st.cache_data(show_spinner=False)
def make_waveform_png(eeg, sfreq, ch_idx, ch_labels, t):
    """疑点前后各 2 秒；保留原有 1–30 Hz 显示滤波。"""
    from mne.filter import filter_data

    half, pad = 2.0, 4.0
    i0 = max(0, int((t - pad) * sfreq))
    i1 = min(eeg.shape[1], int((t + pad) * sfreq))
    seg_raw = eeg[np.ix_(ch_idx, np.arange(i0, i1))]
    if not seg_raw.shape[1]:
        raise ValueError("疑点时刻超出脑电记录范围。")
    with np.errstate(all="ignore"):
        seg_filt = filter_data(seg_raw.astype(float), sfreq, 1.0, 30.0, verbose=False)
    d0 = max(0, int((t - half) * sfreq) - i0)
    d1 = min(seg_raw.shape[1], int((t + half) * sfreq) - i0)
    if d1 <= d0:
        raise ValueError("疑点前后没有可显示的脑电。")
    times = np.arange(i0 + d0, i0 + d1) / sfreq - t

    fig, axes = plt.subplots(
        len(ch_idx), 2, sharex=True, squeeze=False,
        figsize=(10.5, 1.35 * len(ch_idx) + 1.0), facecolor="#101e30",
    )
    for row, label in enumerate(ch_labels):
        for col, (data, color) in enumerate(
            ((seg_raw, "#abc7f7"), (seg_filt, "#84ead4"))
        ):
            ax = axes[row, col]
            ax.set_facecolor("#101e30")
            ax.plot(times, data[row, d0:d1], lw=0.75, color=color)
            ax.axvline(0, color="#ffb888", ls="--", lw=1.0)
            ax.set_xlim(-half, half)
            ax.set_ylabel(label, color="#dbeaff", fontsize=9)
            ax.grid(True, color="#a1bada", alpha=0.13, lw=0.5)
            ax.set_axisbelow(True)
            ax.tick_params(labelsize=8, colors="#a8bed9")
            ax.yaxis.get_offset_text().set_color("#a8bed9")
            for edge in ax.spines.values():
                edge.set_color("#2d435b")
    axes[0, 0].set_title("滤波前 · 原始", color="#cfdef5", fontsize=11, loc="left", pad=8)
    axes[0, 1].set_title("滤波后 · 1–30 Hz", color="#a5f9e6", fontsize=11, loc="left", pad=8)
    for ax in axes[-1]:
        ax.set_xlabel("相对疑点时间（秒）", fontsize=9, color="#a8bed9")
    fig.tight_layout(pad=1.35, h_pad=0.55, w_pad=1.3)
    try:
        png = BytesIO()
        fig.savefig(png, format="png", dpi=125, facecolor=fig.get_facecolor())
        return png.getvalue()
    finally:
        plt.close(fig)


def show_candidate(candidate, selected, eeg_status):
    cid = candidate["id"]
    active = cid == selected
    with st.container(key=f"lp_candidate_{'active' if active else 'idle'}_{cid}"):
        html(
            '<div class="lp-candidate-top">'
            f'<span class="lp-candidate-id">疑点 {esc(cid)}'
            + (' · 正在查看' if active else '')
            + f'</span><span class="lp-time">{esc(time_range(candidate))}</span></div>'
            f'<div class="lp-candidate-title">{esc(candidate["action"])}</div>'
            f'<div class="lp-candidate-meta">{verdict_badge(candidate, eeg_status)}</div>'
        )
        if active:
            score = candidate.get("eeg_score")
            eeg_text = candidate.get("eeg_verdict") or "未提供脑电结果"
            if eeg_status != "ok":
                eeg_text = "本次脑电无法提供判断"
            elif score is not None:
                eeg_text = f"模型分数 {score:.3f} · {eeg_text}"
            evidence = (
                ("画面依据", candidate.get("visual_evidence", "—")),
                ("脑电结果", eeg_text),
                ("建议核查", candidate.get("suggestion", "—")),
            )
            html(
                '<div class="lp-evidence">'
                + "".join(
                    f'<div><strong>{esc(k)}</strong><span>{esc(v)}</span></div>'
                    for k, v in evidence
                )
                + '</div>'
            )
        if st.button(
            "跳转视频并查看波形", key=f"jump_{cid}",
            type="primary" if active else "secondary", width="stretch",
        ):
            st.session_state.jump = float(candidate["t_start_s"])
            st.session_state.selected = cid
            st.rerun()


def show_waveform(sdir, selected, eeg_info, eeg_status):
    with st.container(key="lp_wave"):
        section(
            "脑电波形对比", "疑点前后各 2 秒 · 振幅单位 µV",
            timecode(selected["t_start_s"], True) if selected else "",
        )
        if selected is None:
            st.caption("选择疑点后，这里会显示对应的脑电。")
            return
        if eeg_status != "ok":
            st.caption("脑电无法提供判断。可继续核查视频与操作要求。")
            return
        eeg_path = sdir / eeg_info.get("file", "")
        try:
            if not eeg_path.is_file():
                raise FileNotFoundError("复盘目录中找不到指定的脑电文件。")
            eeg, sfreq, ch_names = load_eeg(str(eeg_path), eeg_path.stat().st_mtime_ns)
            mapping = [
                (ch_names.index(name), f"{label} ({name})")
                for label, name in (eeg_info.get("channels_map") or {}).items()
                if name in ch_names
            ]
            if not mapping:
                raise ValueError("脑电文件与已配置的通道对应关系不匹配。")
            ch_idx, labels = zip(*mapping)
            png = make_waveform_png(
                eeg, sfreq, list(ch_idx), list(labels), float(selected["t_start_s"]),
            )
            st.image(png, width="stretch")
            st.caption(f"橙色虚线为疑点时刻 · {eeg_path.name}")
            if eeg_info.get("note"):
                st.caption(eeg_info["note"])
        except Exception as exc:
            st.error(f"无法显示脑电波形：{exc}")


def main():
    html("<style>" + Path(__file__).with_name("labpulse_glass.css").read_text(
        encoding="utf-8"
    ) + "</style>")

    with st.sidebar:
        html(
            '<div class="lp-sidebar-brand"><span class="lp-mark" aria-hidden="true">'
            '<svg width="22" height="22" viewBox="0 0 24 24" fill="none">'
            '<path d="M2 12h5l3-7 4 14 3-7h5" stroke="currentColor" '
            'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            '</span><div><strong>LabPulse</strong><small>实验复盘工作台</small></div></div>'
        )
        html('<span class="lp-eyebrow">复盘会话</span>')
        session_dir = st.text_input("目录路径", r"outputs\demo_session")
        st.caption("选择含 findings.json 的目录。新数据由 DeepWorks 复盘技能生成结果后在这里查看。")

    sdir = (ROOT / session_dir).resolve()
    findings_path = sdir / "findings.json"
    if not findings_path.is_file():
        html('<div class="lp-hero"><div><span class="lp-eyebrow">LABPULSE</span>'
             '<h1>实验复盘</h1></div></div>')
        st.warning("没有找到 findings.json。请在左侧选择已有复盘结果的目录。")
        st.caption(str(findings_path))
        return
    try:
        findings = json.loads(findings_path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError) as exc:
        st.error(f"无法读取复盘结果：{exc}")
        return

    video_info = findings.get("video") or {}
    eeg_info = findings.get("eeg") or {}
    eeg_status = eeg_info.get("status", "missing")
    if eeg_status not in EEG_STATUS_TXT:
        eeg_status = "missing"
    suspects = findings.get("suspects") or []
    is_demo = findings.get("session") == "demo_session"
    if st.session_state.get("lp_session_dir") != str(sdir):
        st.session_state.lp_session_dir = str(sdir)
        st.session_state.selected = suspects[0]["id"] if suspects else None
        st.session_state.jump = float(suspects[0]["t_start_s"]) if suspects else 0.0
    selected = next(
        (c for c in suspects if c["id"] == st.session_state.get("selected")), None
    )

    html(
        '<div class="lp-hero"><div><span class="lp-eyebrow">LABPULSE / REVIEW</span>'
        '<h1>实验复盘</h1><p>按疑点回看实验操作，对照脑电波形与核查建议。</p></div>'
        + (badge("合成演示", "amber") if is_demo else badge("复盘会话", "mint"))
        + '</div>'
    )
    if is_demo:
        html('<div class="lp-state-note">演示使用合成视频、合成脑电和预置疑点，仅用于体验复盘界面。</div>')
    if EEG_STATUS_TXT[eeg_status]:
        html(f'<div class="lp-state-note">{esc(EEG_STATUS_TXT[eeg_status])}</div>')

    evidence_col, candidates_col = st.columns([1.38, 1], gap="medium")
    with evidence_col:
        with st.container(key="lp_video"):
            section("实验视频", "回看动作及其上下文", time_range(selected) if selected else "")
            video_file = video_info.get("file")
            video_path = sdir / video_file if video_file else None
            if video_path and video_path.is_file():
                jump = st.session_state.get("jump", 0.0)
                st.video(str(video_path), start_time=int(jump))
                html(
                    '<div class="lp-media-meta">'
                    f'<span>播放定位 <strong>{esc(timecode(jump))}</strong></span>'
                    + (f'<span>{esc(video_info["fps"])} fps</span>' if video_info.get("fps") else "")
                    + f'<span>{esc(video_path.name)}</span></div>'
                )
            else:
                st.info("复盘目录中没有找到视频文件。")
        show_waveform(sdir, selected, eeg_info, eeg_status)

    with candidates_col:
        section("疑点列表", "点击任一条，定位视频与脑电", f"{len(suspects)} 条")
        if not suspects:
            st.info("当前复盘结果未列出疑点。")
        for candidate in suspects:
            show_candidate(candidate, st.session_state.get("selected"), eeg_status)
        with st.expander("查看正常操作步骤"):
            st.text(findings.get("requirements") or "本次没有提供操作要求。")

    with st.container(key="lp_report"):
        report_left, report_right = st.columns([2, 1], gap="medium")
        with report_left:
            section("核查报告", "逐条保存时间、画面依据、脑电结果与建议。")
        report_path = sdir / "核查报告.md"
        pre_generated = (
            report_path.is_file()
            and report_path.stat().st_mtime >= findings_path.stat().st_mtime
        )
        try:
            if pre_generated:
                report = report_path.read_text(encoding="utf-8")
            else:
                # 兼容旧目录：正式流程由 DeepWorks 会话先生成报告；
                # 这里只在缺少报告时兜底，不把 Streamlit 当报告生成器。
                notes = [f"- {x}" for x in findings.get("limitations", [])]
                if is_demo:
                    notes.insert(0, "- 本报告来自合成演示，不代表真实实验结果。")
                render_report(
                    report_path,
                    eeg_file=eeg_info.get("file") if eeg_status == "ok" else None,
                    video_file=video_info.get("file", ""),
                    requirements=findings.get("requirements", ""),
                    candidates=suspects,
                    scan_peaks=[tuple(p) for p in findings.get("scan_peaks", [])],
                    align_info=findings.get("align_info", ""),
                    model_info=findings.get("model_info", ""),
                    eeg_status=eeg_status,
                    notes="\n".join(notes) or None,
                    protocol_info=findings.get("protocol"),
                )
                report = report_path.read_text(encoding="utf-8")
        except OSError as exc:
            st.error(f"无法保存核查报告：{exc}")
        else:
            if pre_generated:
                st.caption("报告已在 DeepWorks 会话内生成；界面只负责预览和下载。")
            with report_right:
                st.download_button(
                    "下载核查报告（Markdown）", report,
                    file_name="LabPulse_核查报告.md", mime="text/markdown",
                    width="stretch", type="primary",
                )
            with st.expander("预览报告与时间对齐信息"):
                st.markdown(report)


main()
