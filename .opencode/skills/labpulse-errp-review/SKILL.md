---
name: labpulse-errp-review
description: 实验操作视频复盘：优先使用会话中 @ 选中的 DeepWorks 知识库规程，对照视频找疑点，可选使用本人 ErrP 脑电佐证，并在 DeepWorks 会话内直接生成 findings.json 与 Markdown 核查报告。适用于 LabPulse 项目（16 通道 ExpandableEEG，1000 Hz）的离线复盘；脑电缺失、对不上、质量差或个人模型未训练时，视频疑点照样保留。不做实时闭环、机械臂控制或自动纠错。
metadata:
  author: "LabPulse"
---

# LabPulse ErrP 实验复盘（规程优先，视频主证据，脑电可选）

## 核心边界（2026-11 用户定稿）

1. **规程优先**：复盘依据必须是用户在本会话中通过 `@` 选择的 DeepWorks 知识库内容，或用户明确上传的规程文件。没有规程时先询问，**不要用通用常识替代实验规程**。
2. **报告在会话内生成**：Agent 对照规程看视频，写 `findings.json`，运行 `scripts/render_review_report.py` 生成 `核查报告.md`，**然后**才启动 Streamlit 回看。Streamlit 不是报告生成器。
3. **视频是主证据**：找出哪一步可能做错、视频时间范围、画面依据、建议核查什么。脑电只是补充佐证。
4. **脑电可选**：脑电缺失 / 时间对不上 / 质量差 / 个人模型未训练 → 写明原因，`eeg_score=null`，视频疑点不得删除。
5. **模型分用途**：公开演示模型 `outputs/model/errp_lda.pkl` 只用于演示/基准；真实个人实验只能用 `setup_id` 一致的本人模型 `outputs/personal_model/personal_errp_lda.pkl`，并加 `--require-scope personal`。
6. 个人模型只用自己的 OpenBCI 数据训练；不得使用 ErrP-HRI 或 `data/external` 做真实个人结论。
7. 机械臂、Jarvis、实时闭环、自动纠错不做。

## 输入与产物

输入（按优先级）：

1. **本会话 `@` 选中的 DeepWorks 知识库规程**（优先）；
2. 用户随消息上传的规程文件（PDF/Word/Markdown）；
3. 都没有：向用户询问规程，不得擅自开始正式核查。

其他输入：实验视频；可选的本场 OpenBCI 脑电 txt；可选的事件表/个人模型。

产物目录 `<out>/`：

- `findings.json`：技能与界面之间的契约；
- `核查报告.md`：会话内生成的正式报告；
- `frames/`：抽帧（如需要）；
- `eeg_qc.json`、波形图（有脑电且完成质检时）；
- 不复制原始脑电/视频，原始文件留在本地。

## 第 0 步：读取并锁定规程

在回答或分析视频前，先从本会话已 `@` 选中的知识库内容中找出：

- 规程名称；
- 版本号 / 生效日期；
- 适用的实验与设备；
- 具体操作步骤、关键参数、正常/异常判定；
- 视频可见判据。

在 `findings.json` 写：

```json
"protocol": {
  "title": "规程名称",
  "version": "版本号 / 生效日期",
  "source": "DeepWorks 知识库：<知识库名>（本会话 @ 选择）",
  "document": "文档名 / 章节",
  "applicable": "适用实验与设备",
  "retrieved_at": "ISO 时间",
  "note": "版本不确定或来源缺失时如实写明"
}
```

`requirements` 写本次实际使用的规程正文/步骤摘要，不能写入与所选规程无关的通用说明。

如果无法确认用户选中了哪份规程：停止正式核查，向用户说明需要 `@` 选择哪份规程，或请其上传文件。不要调用知识库 API、不要搜索其他工作区来替代本次选择。

## 第 1 步：视频抽帧与疑点识别（不依赖脑电）

```bash
python scripts/extract_video_frames.py "<视频>" --out <out> --interval 1.0
```

逐帧对照规程，记录每条疑点：

- `t_start_s` / `t_end_s`：视频内秒；
- `action`：可能出错的动作；
- `visual_evidence`：画面依据（看到什么，不写推测）；
- `suggestion`：建议人工核查什么；
- `protocol_step`：对应规程步骤号（可选）。

看不清就写“画面无法确认”，不要脑补。关键段可加密抽帧（`--interval 0.2`）。

## 第 2 步：脑电质检与可选核验

有脑电时先质检：

```bash
python scripts/review_eeg.py qc --txt "<OpenBCI_RAW.txt>"
```

判定 `eeg.status`：

- `ok`：质量可接受，且存在可用的个人模型；
- `missing`：没有上传脑电；
- `misaligned`：标记/视频锚点对不上，事件无法换算；
- `poor_quality`：饱和、平线、明显伪迹或严重丢样；
- `no_model`：个人模型未训练或样本不足。

时间对齐以 **marker 7/4 锚点 + 展开后的板端采样计数**为准；不要用电脑端时间戳或文件行号换算长录制。7/4/6 只用于对齐，**绝不能当正常/异常标签**。

只有 `eeg.status=ok` 时，才用个人模型定向核验：

```bash
python scripts/review_eeg.py verify --txt "<个人脑电.txt>" ^
    --model outputs/personal_model/personal_errp_lda.pkl ^
    --channels 0,1,2,3,4,5,6,7,8,9,10,11,12,13,14,15 ^
    --times-rel <事件换算后的脑电相对秒> --require-scope personal
```

判定规则（段落内自校准）：

- `score >= 0.5` 且百分位 `>= 95` → 「脑电支持疑似出错」；
- 仅百分位 `>= 95` → 「相对全段显著偏高，需谨慎」；
- 否则 → 「脑电未见典型 ErrP」。

脑电不可用时，`eeg_score=null`，`eeg_verdict` 写具体原因，视频疑点保留。不要把公开演示模型用于真实个人数据。

## 第 3 步：写 findings.json

按下方契约写 `<out>/findings.json`。每条疑点保留五字段：时间、动作、画面依据、脑电结果、建议核查。没有脑电时也要保留全部疑点。

## 第 4 步：会话内先生成报告

**不要先启动 Streamlit。** 在 DeepWorks 会话中运行：

```bash
python scripts/render_review_report.py "<out>" --strict-protocol
```

生成的 `核查报告.md` 必须包含：

- 规程名称、版本/日期、知识库来源；
- 视频文件与时间对齐说明；
- 每条疑点的视频时间、动作、画面依据、脑电结果、建议核查；
- 脑电不可用原因；
- 限制声明：疑似不是定论，须人工回看；个人模型仅适用于同一设备/接线/佩戴位置。

`--strict-protocol` 缺规程来源会直接失败，这是正式复盘的必需门禁。

## 第 5 步：最后才启动 Streamlit 回看

```bash
streamlit run app/labpulse_review.py
```

界面只负责回看视频、查看波形、预览/下载已生成的报告；不要求在界面里点击生成报告。

## findings.json 契约

```json
{
  "session": "名称",
  "created": "ISO 时间",
  "protocol": {
    "title": "规程名称",
    "version": "版本 / 日期",
    "source": "DeepWorks 知识库：<名称>（本会话 @ 选择）",
    "document": "文档名 / 章节",
    "applicable": "适用实验与设备",
    "retrieved_at": "ISO 时间",
    "note": ""
  },
  "video": {
    "file": "相对路径",
    "duration_s": 0,
    "fps": 0,
    "start_wallclock": "",
    "note": ""
  },
  "eeg": {
    "file": "相对路径",
    "sfreq": 1000,
    "status": "ok|missing|misaligned|poor_quality|no_model",
    "channels_map": {"EXG0": "EXG0", "EXG1": "EXG1"},
    "start_wallclock": "",
    "note": "脑电不可用时写具体原因"
  },
  "requirements": "本次实际使用的规程正文/步骤摘要",
  "suspects": [
    {
      "id": 1,
      "t_start_s": 0,
      "t_end_s": 0,
      "action": "",
      "visual_evidence": "",
      "protocol_step": "",
      "eeg_score": null,
      "eeg_percentile": null,
      "eeg_verdict": "",
      "suggestion": ""
    }
  ],
  "scan_peaks": [],
  "model_info": "个人模型版本/独立测试信息；没有则写未训练",
  "align_info": "marker/锚点/视频时间的对齐说明",
  "limitations": ["疑似不是定论", "..."],
  "report": "核查报告.md"
}
```

## DeepWorks 中怎么引用规程

1. 在 DeepWorks 输入框点击 `@`，进入知识中心/知识库选择（不同版本按钮文字可能略有差异）。
2. 若还没有知识库：在知识中心新建一个，例如 `LabPulse 实验规程`，上传填写好的 Markdown/PDF/Word 规程。
3. 回到复盘会话，输入 `@` 并选中该知识库，确认它作为本轮的上下文/引用出现。
4. 再发送复盘请求，明确说“依据我 @ 的规程复盘这次视频”。
5. Agent 在 `findings.protocol` 和报告开头记录知识库名、文档名、版本；缺来源时 `--strict-protocol` 不会生成正式报告。

## 报告铁律

- 「疑似出错」不是定论，必须人工回看视频确认；限制声明不可删。
- 分数与百分位如实呈现，不为好看调阈值；证据不足就写证据不足。
- 视频疑点优先于脑电；脑电不可用时只降低脑电证据等级，不删除疑点。
- 真实脑电与视频留在本地，不进 git；报告可写入 `outputs/`。
- 公开演示数据只能用于 `outputs/demo_session/` 的界面体验，不能放进真实复盘报告。
