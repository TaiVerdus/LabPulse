"""核查报告生成（Markdown）。

每条疑点五字段（2026-11-05 用户定稿）：时间、可能出错的动作、画面依据、
脑电结果、建议核查什么。

报告原则（对齐 LabPulse「镜子不判官」与 AI 合规要求）：
- 只陈述可核验证据：视频观察 + 脑电指标 + 时间对齐参数
- 「疑似出错」不是定论，最终由人复核；报告必须含限制声明
- 脑电缺失/对不上/质量差时如实写「脑电无法提供判断」，视频疑点照样保留
"""
from datetime import datetime
from pathlib import Path


def _protocol_value(protocol, key):
    value = str((protocol or {}).get(key, "") or "").strip()
    return value or "未提供"


def render_report(out_path, *, eeg_file, video_file, requirements,
                  candidates, scan_peaks=None, align_info="", model_info="",
                  eeg_status="ok", notes=None, protocol_info=None):
    """candidates: [{t_start_s, t_end_s, action, visual_evidence,
                     eeg_score|None, eeg_verdict, suggestion}]
    eeg_status: ok | missing | misaligned | poor_quality | no_model
    protocol_info: DeepWorks 会话中 @ 选中的规程来源与版本；缺失时如实标“未提供”
    """
    status_txt = {
        "ok": "脑电数据可用，已逐条核验",
        "missing": "未上传脑电文件——脑电无法提供判断，以下疑点仅依据视频",
        "misaligned": "脑电与视频时间对不上——脑电无法提供判断，以下疑点仅依据视频",
        "poor_quality": "脑电信号质量不达标（饱和/平线通道过多）——脑电无法提供判断",
        "no_model": "个人 ErrP 模型尚未训练——脑电无法提供判断，以下疑点仅依据视频",
    }[eeg_status]

    lines = [
        "# LabPulse 实验复盘核查报告",
        "",
        f"- 生成时间：{datetime.now():%Y-%m-%d %H:%M:%S}",
        f"- 视频文件：`{video_file}`",
        f"- 脑电文件：`{eeg_file}`" if eeg_file else "- 脑电文件：未上传",
        f"- 脑电状态：**{status_txt}**",
        "",
        "## 操作依据（规程）",
        "",
        f"- 规程名称：{_protocol_value(protocol_info, 'title')}",
        f"- 版本 / 日期：{_protocol_value(protocol_info, 'version')}",
        f"- 来源：{_protocol_value(protocol_info, 'source')}",
        f"- 文件 / 条目：{_protocol_value(protocol_info, 'document')}",
        f"- 适用实验：{_protocol_value(protocol_info, 'applicable')}",
        "",
        "## 操作要求（来自上述规程）",
        "",
        requirements.strip(),
        "",
        "## 疑点逐条核查",
        "",
        "| # | 视频时间 | 可能出错的动作 | 画面依据 | 脑电结果 | 建议核查 |",
        "|---|---|---|---|---|---|",
    ]
    for i, c in enumerate(candidates, 1):
        t = f"{c['t_start_s']:.1f}s"
        if c.get("t_end_s"):
            t += f"–{c['t_end_s']:.1f}s"
        if c.get("eeg_score") is None:
            eeg_txt = c.get("eeg_verdict", "脑电无法提供判断")
        else:
            eeg_txt = f"P(ErrP)={c['eeg_score']:.3f}，{c['eeg_verdict']}"
        lines.append(
            f"| {i} | {t} | {c['action']} | {c['visual_evidence']} "
            f"| {eeg_txt} | {c['suggestion']} |"
        )

    if scan_peaks:
        lines += [
            "",
            "## 附：纯脑电辅助扫描（无锚点，误报率高，仅供人工复核线索）",
            "",
        ]
        lines += [f"- 脑电时间 {t:.1f}s，分数 {s:.3f}" for t, s in scan_peaks]

    lines += [
        "",
        "## 方法与参数",
        "",
        f"- 时间对齐：{align_info or '未提供对齐信息（以 marker 锚点和采样计数为准）'}",
        f"- 模型：{model_info or '未提供模型信息（脑电不作为结论依据）'}",
        "- 脑电核验方式：以视频疑点时刻为锚点，取 [-0.2, +0.6]s 窗，"
        "1–30 Hz 滤波、基线校正，LDA 输出 P(ErrP)。",
        "",
        "## 限制声明",
        "",
        "1. 本报告为科研复盘辅助工具：「疑似出错」须人工回看视频确认，"
        "不构成对操作者的能力评价。",
        "2. 脑电模型仅在训练数据覆盖的设备、接线版本和佩戴位置下有意义；"
        "个人模型与公开演示模型不得混用，脑电无法提供判断时已如实标注。",
        "3. 视频与脑电以打标锚点和采样计数对齐，仍存在视频帧级和人工锚点误差；"
        "报告时间均为近似值。",
    ]
    if notes:
        lines += ["", "## 备注", "", notes]
    Path(out_path).write_text("\n".join(lines), encoding="utf-8")
    return out_path
