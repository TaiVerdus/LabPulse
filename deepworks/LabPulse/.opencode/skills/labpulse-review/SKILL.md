---
name: labpulse-review
description: LabPulse 实验操作复盘。用户在本会话中用 @ 引用知识库实验规程（或上传规程文件）并提供实验录像后，对照规程逐段检查视频，找出值得回看的疑点，并把 findings.json 与 report.md 写入 LabPulse 的 reviews/<本次编号>/；可选结合同一次实验的脑电与时间标记做窗口对齐。适用于实验结束后怀疑某一步有偏差、需要快速定位录像片段的场景；不做实时监控、自动纠错、模型训练或跨被试脑电结论。
metadata:
  author: "wshix"
---

# LabPulse 实验操作复盘

把「规程要求什么」与「画面实际发生了什么」逐段对照，产出可跳转、可回看的疑点列表和核查报告。

## 一、调用方式

在 DeepWorks 的 **LabPulse 工作区**里新建会话，输入：

```text
@<知识库中的实验规程>

录像：C:\path\to\experiment.mp4
脑电（可选）：C:\path\to\experiment.edf 或 OpenBCI-RAW-*.txt
时间标记（可选）：C:\path\to\markers.csv

请用 labpulse-review 复盘。
```

- **必需**：规程（`@` 选中的知识库内容，或本次上传的规程文件）+ 录像本地路径。
- **可选**：同次实验脑电文件、时间标记/对齐依据。
- 没有规程就停下来问用户，**不得用通用常识代替实验规程**。
- 本次编号（`session_id`）由你生成：`YYYY-MM-DD_<ASCII短名>`，
  只能用字母、数字、`-`、`_`，例如 `2026-11-12_exp-a`。

## 二、第 0 步：确认工作区与结果目录（必做）

LabPulse 有两种常见打开方式，结果目录不同。**先判断，再写任何文件**：

```powershell
if ((Test-Path "server.js") -and (Test-Path "app") -and (Test-Path "reviews")) {
    $ReviewsRoot = "reviews"          # 当前就在 LabPulse 工作区
} elseif ((Test-Path "labpulse\server.js") -and (Test-Path "labpulse\app")) {
    $ReviewsRoot = "labpulse\reviews" # 当前在上层工作区
} else {
    throw "找不到 LabPulse 工作区（server.js / app / reviews）"
}
Write-Output "结果目录：$ReviewsRoot"
```

后面所有命令都使用 `$ReviewsRoot`，不要写死 `labpulse/reviews`。

常见错误（会导致 UI「重新扫描」找不到）：

| 当前位置 | 错误写法 | 实际落点 | 正确写法 |
|---|---|---|---|
| LabPulse 工作区 | `labpulse/reviews/...` | `labpulse/labpulse/reviews/...` | `reviews/...` |
| 上层工作区 | `reviews/...` | `DeepWorks/reviews/...` | `labpulse/reviews/...` |

UI 服务器扫描的是 `labpulse/reviews/`（无论从哪一层启动，最终都指向这个物理目录）。

## 三、产物契约（必须遵守）

每次复盘必须在 `$ReviewsRoot/<session_id>/` 里产出**两个文件**：

```text
<ReviewsRoot>/<session_id>/
├─ findings.json    必需：疑点与规程对照结果
├─ report.md        必需：可直接下载的核查报告
└─ _frames/         可选：抽帧工作目录，界面不读取
```

硬性要求：

1. `findings.json` 的 `session_id` 必须与所在目录名完全一致。
2. 只有规程 + 录像时也要产出两个文件；此时 `eeg.status` 写 `"missing"` 并填写 `reason`。
3. 不要写到其他目录，不要修改前端、`server.js` 或规程模板。
4. `report.md` 必须与 `findings.json` 内容一致；优先用校验脚本生成。

### findings.json 字段（与 README 一致）

```json
{
  "schema_version": "labpulse.findings/v1",
  "session_id": "2026-11-12_exp-a",
  "created_at": "2026-11-12T14:30:00+08:00",
  "protocol": {
    "title": "实验名称",
    "source": "知识库：<规程名> / 上传文件：<文件名>",
    "steps": [
      { "id": "S1", "title": "准备试剂", "requirement": "规程原文…", "acceptance": "验收点…" }
    ]
  },
  "video": {
    "file": "C:\\path\\to\\experiment.mp4",
    "duration_s": 900.0,
    "fps": 30.0,
    "note": ""
  },
  "eeg": {
    "status": "ok",
    "reason": null,
    "file": "C:\\path\\to\\experiment.edf",
    "format": "edf",
    "sfreq_hz": 1000,
    "channels": ["Fz", "Cz"],
    "offset_s": 12.5,
    "alignment": { "method": "event_marker", "note": "以录像开头的 TTL 脉冲为 0 点" },
    "markers": [
      { "label": "trial_start", "video_time_s": 40.0, "eeg_time_s": 52.5 }
    ]
  },
  "findings": [
    {
      "id": "F1",
      "source": "video",
      "t_start_s": 120.0,
      "t_end_s": 135.0,
      "protocol_step": "S3",
      "step_title": "加样",
      "title": "疑似加样顺序颠倒",
      "visual_evidence": "画面中 A 管先加入试剂乙，规程要求先加试剂甲",
      "evidence_status": "clear",
      "review_advice": "回看 02:00–02:15，确认试剂瓶标签与加样顺序",
      "confidence": "medium"
    }
  ],
  "limitations": ["本次录像为单视角，试剂瓶标签在 02:04 被手部遮挡"]
}
```

字段要点：

| 字段 | 约定 |
|---|---|
| `findings[].t_start_s` / `t_end_s` | **视频内时间**（秒），界面用它跳转 |
| `eeg.offset_s` | `脑电时间 = 视频时间 + offset_s` |
| `eeg.status` | `ok` / `missing` / `misaligned` / `unreadable` |
| `eeg.reason` | 非 `ok` 时必填，说明缺失/未对齐/不可读的原因 |
| `eeg.alignment.method` | `event_marker` / `manual_verified` 等视为**已核对**；`file_timestamp` 为**推定对齐**（可跳转，标 ±0.5 s 需核对） |
| `eeg.feedback_markers` | 使用者「看到结果 / 收到反馈」的时刻（`eeg_time_s` 必填，`video_time_s` 可选）；ErrP 分析优先用它 |
| `eeg.markers` | 对齐锚点（需同时有 `eeg_time_s` 与 `video_time_s`），不要混入反馈事件 |
| `findings[].source` | `video`（视频画面发现）/ `eeg`（脑电文件发现）；缺省按 `video`；界面与报告按它分类 |
| `protocol_step` | 必须是 `protocol.steps` 中存在的步骤号；ErrP 线索用 `EEG` 标记来源 |
| `evidence_status` | `clear`（画面清晰）或 `insufficient`（证据不足） |
| `visual_evidence` | 只写画面看到什么，不写推测 |
| `review_advice` | 建议人工回看/核对什么 |

### report.md 结构

1. 基本信息：规程来源、录像、时长、脑电状态；
2. 疑点总览表：编号 / 来源 / 视频时间 / 规程步骤 / 证据状态 / 一句话；
3. 逐条详情：发生时间、规程要求、验收点、画面依据、核查建议、脑电窗口；
4. 证据不足清单；
5. 脑电与对齐说明；
6. 限制与边界。

## 四、硬性规则

1. **规程优先**：只使用用户本次 `@` 选中的规程或本次上传的规程文件；不要调用知识库 API 搜索，也不要用其他文件替代。
2. **视频是主证据**：视频疑点（`source="video"`）必须有视频时间范围 + 画面依据；脑电疑点（`source="eeg"`）
   必须有脑电依据与「待核验」说明，视频时间只能来自已验证对齐。两类都看不清/对不上时标 `insufficient`，
   不得脑补、不得编造操作细节。

   **关键动作复核（必做）**：粗看帧（2–4 秒间隔）只用于建立时间线，不能直接用来判定取管、揭盖/揭示、举管展示、开盖换管这类短动作。遇到这些动作，先把动作前后各 3–5 秒放慢回看；无法放慢时，用 0.1–0.2 秒间隔重新抽帧，再下结论。复核后仍看不清管号、液面、标签或动作是否完成，一律记 `insufficient`。
3. **先做视觉能力检查**：抽帧后先读取一张帧图确认能看图。若返回「无法读取图片内容」「视觉理解不可用」或类似提示，**立即停止正式复盘**并告知用户：需要切换到支持视觉的模型，或提供带时间戳的人工观察记录。绝不能在看不到画面的情况下生成疑点。
4. **脑电可选**：没有脑电、对不上、质量差，都不影响视频疑点和报告；脑电只用于界面展示疑点附近波形，不用于判定对错。
5. **不做的事**：实时闭环、机械臂控制、自动纠错、跨被试脑电结论、用公开数据冒充个人实验数据。

## 五、工作流

### 第 1 步：解析规程

把规程表格解析为步骤列表，保留步骤号、名称、操作要求、验收点。若规程不是表格，先整理成表格再继续。验收点是后续检查的锚点。

### 第 2 步：建立本次目录

```powershell
# 先确保第 0 步的 $ReviewsRoot 已确定
New-Item -ItemType Directory -Force -Path "$ReviewsRoot\<session_id>" | Out-Null
```

### 第 3 步：抽帧

```powershell
python .opencode\skills\labpulse-review\scripts\extract_frames.py "<录像路径>" --out "$ReviewsRoot\<session_id>\_frames" --interval 2.0
```

需要更密的帧时：

```powershell
python .opencode\skills\labpulse-review\scripts\extract_frames.py "<录像路径>" --out "$ReviewsRoot\<session_id>\_frames" --interval 0.2 --start 120 --end 180
```

脚本会生成 `_frames\index.json`，里面是每帧文件名与视频内时间（秒）。**时间一律以 `index.json` 为准**。

**关键动作复核**：粗看后遇到取管、揭盖/揭示、举管展示、开盖换管等动作，必须把该动作前后各 3–5 秒按 0.1–0.2 秒间隔重抽，再判断动作是否发生、是否到位、管号与液面是否可辨：

```powershell
python .opencode\skills\labpulse-review\scripts\extract_frames.py "<录像路径>" --out "$ReviewsRoot\<session_id>\_frames\detail" --interval 0.1 --start 84 --end 92
```

### 第 4 步：视觉能力检查（必做）

用 Read 工具读取任意一张帧图（例如第一帧）：

- 能看到画面 → 继续；
- 无法读取图片 / 视觉理解不可用 → **停止**，按硬性规则第 3 条告知用户。

### 第 5 步：逐段对照，记录疑点

按时间顺序逐批读取帧图（建议每批 8–12 张），对照规程检查：

- 动作顺序是否与规程一致；
- 用量、容器、试剂是否与规程描述一致；
- 关键动作是否在镜头可见范围内；
- 验收点是否达成。

每条疑点记录：`t_start_s` / `t_end_s`（来自 `index.json`）、`protocol_step`、
`step_title`、`title`、`visual_evidence`、`evidence_status`、`review_advice`、`confidence`。

关键动作已按「关键动作复核」用 0.1–0.2 秒重新抽帧；其余疑似片段可用 0.2–0.5 秒加密。确认不了就保留为 `insufficient`，不要抬高结论。
疑点数量不设目标，**宁少勿滥**；正常完成的步骤不必生成条目。

### 第 6 步：处理脑电（可选）

```powershell
python .opencode\skills\labpulse-review\scripts\eeg_probe.py "<脑电文件>" --markers "<时间标记.csv>" --out "$ReviewsRoot\<session_id>\_eeg_probe.json"
```

- 脑电支持 EDF/BDF/CSV/TSV 和 OpenBCI GUI 导出的 `OpenBCI-RAW-*.txt`。OpenBCI 会自动跳过开头的 `%` 设备说明，读取 `EXG Channel` 与 `Marker Channel`；probe 输出的 `markers` 是文件内 Marker 的非零跳变，可用于核对“marker 是否写进原始 EEG”。

- 能确认「脑电时间 = 视频时间 + offset」→ `eeg.status="ok"`，填写 `offset_s`；
- 只有事件标记、无法与视频画面对应 → `status="misaligned"`，`reason` 写清楚缺什么；
- 文件读不了 → `status="unreadable"`，`reason` 写错误信息；
- 没有脑电 → `status="missing"`，`reason="未提供同次实验脑电文件"`。

**不要**根据脑电波形判断操作对错；脑电只用于界面展示疑点附近窗口。

### 第 6b 步：运行 ErrP 分析（可选）

只要有「反馈事件标记」就能跑：

- 有个人模型 → 逐事件打分；
- 没有个人模型 → 冷启动：按每个反馈事件直接截窗，不评分，这些窗口就是训练样本。
  **不要用合成演示模型给真实结论**（只在验证演示链路时显式 `--model ...demo_errp_lda.pkl`）。

```powershell
python "C:\Users\wshix\DeepWorks\LabPulse\analysis\errp_candidates.py" `
  --session "$ReviewsRoot\<session_id>\findings.json" `
  --out "$ReviewsRoot\<session_id>\_errp_analysis.json"
```

- 模型：默认只找 `LabPulse/models/personal_errp_lda.pkl`；不存在就冷启动。
- 反馈事件：优先 `eeg.feedback_markers`，其次标签含「反馈/结果」的 `eeg.markers`；
  「开始录像」「取管观察」这类对齐锚点不参与。
- 若使用者说明「第二个 Marker 是看到结果的时刻」，把它写进 `eeg.feedback_markers`。
- 对齐 `verified` / `inferred` 都能用；`inferred` 的时间带 ±0.5 s 不确定度。

输出只是中间结果，**不要直接写进 `findings.json`**；下一步再合并成疑点。

### 第 7 步：写 findings.json 并生成 report.md

先写 `$ReviewsRoot\<session_id>\findings.json`（严格按字段契约，每条疑点带 `source`：
`video` 或 `eeg`），然后执行：

```powershell
python .opencode\skills\labpulse-review\scripts\validate_findings.py "$ReviewsRoot\<session_id>\findings.json" --write-report
```

该命令会校验结构、检查 `protocol_step` 是否存在，并生成同目录的 `report.md`。
校验失败时按提示修正 `findings.json` 后重跑；不要手改报告绕过校验。

如果当前环境没有 Python，无法运行脚本，则按「report.md 结构」手写报告，
但必须保证报告中的时间、步骤号、证据状态与 `findings.json` 完全一致。

### 第 7b 步：把 ErrP 线索并入疑点（可选）

```powershell
python "C:\Users\wshix\DeepWorks\LabPulse\analysis\errp_to_findings.py" `
  --analysis "$ReviewsRoot\<session_id>\_errp_analysis.json" `
  --findings "$ReviewsRoot\<session_id>\findings.json"
```

- `verified` 与 `inferred` 都可合并；`inferred` 会写 `errp_alignment="inferred"` 和
  「时间按推定对齐 ±0.5 s，需核对」，`none` 才退出码 2。
- 每条线索：`source="eeg"`、`protocol_step="EEG"`、`step_title="反馈相关脑电"`、
  `evidence_status="insufficient"`、`confidence=medium|low`，标题带「待核验」；
  片段从察觉时刻前 3 秒开始，长度 1.5 秒。
- 冷启动线索：`errp_score=null`，标题写「未训练模型」，`confidence=low`。
- 合并后重跑第 7 步的 `validate_findings.py --write-report`，让报告包含新线索。
- 合成演示模型必须加 `--allow-demo`，且只能用于验证流程。
- 网页不单独展示 ErrP：用户打开复盘，在「疑点核验」里点这条疑点，就能看到对应录像片段、
  脑电窗口和「人工核验」按钮，按原流程判断。

### 第 7c 步：累积核验并训练个人模型（样本够了再做）

网页里的核验结论会由服务端写入 `$ReviewsRoot\<session_id>\_verifications.json`
（`error` / `clear` / `insufficient`）。样本够了再训练：

```powershell
python "C:\Users\wshix\DeepWorks\LabPulse\analysis\errp_dataset.py" `
  --out "C:\Users\wshix\DeepWorks\LabPulse\models\errp_dataset.npz"

python "C:\Users\wshix\DeepWorks\LabPulse\analysis\train_personal_model.py" `
  --dataset "C:\Users\wshix\DeepWorks\LabPulse\models\errp_dataset.npz"
```

- 标签：`error→1`（确认有误）、`clear→0`（未发现错误）、`insufficient` 跳过；
  视频疑点不参与 ErrP 训练。
- 门槛：≥16 条且每类 ≥6，否则退出码 3 并说明；不要为了「有模型」硬训。
- 产出 `models/personal_errp_lda.pkl`（`scope=personal`），下一次第 6b 步自动使用；
  样本继续累积就重复训练覆盖。
- 训练后再次运行第 6b/7b 步，把模型筛出的窗口并进疑点继续核验。
- 模型只作辅助线索；结论仍由人工核验，且只适用于本人、同设备、同接线。

### 第 8 步：交付

在会话里给用户一段简短摘要：

- 规程名称与步骤数；
- 疑点数量、其中视频疑点 / 脑电疑点各几条、证据不足几条；
- 每条疑点一行摘要（时间 + 步骤 + 一句话）；
- ErrP 线索：并入几条（个人模型 / 冷启动待核验）；对齐是推定还是已验证；没跑就写明缺反馈标记或对齐不足；
- 核验累积：`_verifications.json` 已有几条；模型样本是否够训练（不够就写明还差多少）；
- 结果目录：`$ReviewsRoot\<session_id>\`（含 `findings.json`、`report.md`）；
- 打开方式：先打开 <http://127.0.0.1:8765>；页面打不开时，在 `C:\Users\wshix\DeepWorks` 下运行
  `node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'`，启动后刷新页面，点右上角「重新扫描」；
- 脑电状态（可用 / 未提供 / 未对齐 / 不可读）及原因。

## 六、完成前自检

- [ ] 第 0 步已确定 `$ReviewsRoot`，且没有出现 `labpulse/labpulse/reviews` 之类路径；
- [ ] `$ReviewsRoot/<session_id>/findings.json` 存在且 JSON 可解析；
- [ ] `$ReviewsRoot/<session_id>/report.md` 存在且包含疑点总览与逐条详情；
- [ ] `session_id` 与目录名一致；
- [ ] 每条疑点都有 `source`（`video` / `eeg`）、`protocol_step`、`visual_evidence`、`review_advice`、`evidence_status`；
- [ ] 取管、揭盖/揭示、举管展示等关键动作已用放慢回看或 0.1–0.2 秒抽帧复核，未用粗看帧直接下结论；
- [ ] `eeg.status != "ok"` 时都有 `reason`；
- [ ] `eeg.feedback_markers` 只在确属「看到结果/收到反馈」时填写，未把对齐锚点混入；
- [ ] 若合并了 ErrP 线索：`model_scope` 与对外口径一致（合成演示模型不得当个人结论），全部为 `insufficient`；
  `verified` 跳转已核对，`inferred` 已标「±0.5 s 需核对」；
- [ ] 已运行 `validate_findings.py` 且没有 errors；
- [ ] 已在会话中告知用户结果目录与回看方式。

## 七、边界

- 只做实验结束后的离线复盘，不做实时监控或自动纠错；
- 不判断实验结论对错，只定位值得回看的片段；
- 证据不足的片段必须人工复核；
- 脑电只作辅助佐证，不替代人工回看视频。
- ErrP 线索只是「疑似，待核验」的线索，不据此判定操作对错；推定对齐可以给录像时间，但必须标
  「±0.5 s，需核对」；合成演示模型不得用于真实结论。
- 个人模型从核验数据逐步训练；样本不足时保持冷启动，不要硬训。
