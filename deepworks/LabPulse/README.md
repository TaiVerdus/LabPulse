# LabPulse · 实验操作复盘助手

实验结束后，如果你怀疑某一步有偏差，LabPulse 帮你**按规程快速定位值得回看的录像片段**：
画面里实际看到了什么、对应规程哪一步、建议核查什么；有点击即跳转的界面，报告可下载。
有同一次实验、且能对齐的脑电时，点击疑点还会显示对应脑电窗口的波形。

> 核心复盘在 **DeepWorks 会话**里完成：你用 `@` 引用知识库里的规程、提供录像，
> 复盘 Skill 对照规程分析视频，产出 `findings.json` 与 `report.md`。
> 本目录的界面只负责读取这些结果，供你跳转与回看。

> **启动方式（先看这个）**：先打开 <http://127.0.0.1:8765>；页面打不开时，在 `C:\Users\wshix\DeepWorks` 下运行下面这条命令。复盘结果目录统一为 `LabPulse/reviews/<本次编号>/`，`server.js` 按自身所在目录定位结果，不受启动时所在目录影响。

```powershell
node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'
```

---

## 启动

需要 Node.js（建议 18+，无需 `npm install`）。

先打开 <http://127.0.0.1:8765>；如果页面打不开（连接被拒绝或无响应），在 `C:\Users\wshix\DeepWorks` 下运行：

```powershell
node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'
```

启动后刷新 <http://127.0.0.1:8765>。

换端口：

```powershell
$env:PORT=8766; node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'
```

## 目录

```
labpulse/
├─ server.js                  本地服务器（零依赖）
├─ app/                       界面：深蓝 + 半透明磨砂
│  ├─ index.html
│  ├─ styles.css
│  ├─ app.js                  交互：加载结果、跳转、卡片、缺文件提示
│  ├─ lanyard.js              首页工牌：Three.js 挂绳卡片（ReactBits Lanyard 的原生移植）
│  ├─ vendor/                 three.module.js + three.core.js（本地托管，r171）
│  └─ eeg.js                  EDF/BDF/CSV/OpenBCI txt 解析 + 波形绘制
├─ reviews/                   会话产出的复盘结果（每个会话一个子目录）
├─ templates/
│  └─ protocol-template.md    可填写的规程模板
└─ README.md
```

## 一次完整复盘怎么做

1. **准备规程**：复制 `templates/protocol-template.md`，按真实实验填写步骤表。
2. **上传知识库**：在 DeepWorks 知识中心创建知识库并上传该 Markdown；
   或在会话里直接上传规程文件。
3. **开始复盘**：新建会话，输入 `@` 选择该规程，然后提供录像路径；
   有同次脑电时一并提供脑电文件与时间标记/对齐依据。
4. **运行 Skill**：输入 `/` 选择 `labpulse-review`（或直接说“用 labpulse-review 复盘”）。
   它对照规程逐段看视频，把结果写到
   `reviews/<本次编号>/findings.json` 和 `report.md`
   （若在上一层工作区运行，则为 `labpulse/reviews/<本次编号>/`）。
   画面看不清的片段会标为「证据不足」。
   界面里的提示词预览可以直接编辑；点「复制提示词」复制的是你改过的版本，
   想回到自动生成的内容时点「恢复模板」。
5. **回看**：回到界面点右上角「重新扫描」，选中本次复盘。疑点以卡片栈呈现：
   点击卡片 / 右侧箭头 / 左右拖动 / 键盘方向键逐张翻看，
   每张卡含标题与步骤、该时段的录像片段（可播放）、脑电窗口，
   鼠标移到画面上会出现放大镜，方便看清取样和管号细节；
   这次复盘没有提供脑电时，脑电窗格里会显示「404 / not found」，不影响看录像和结论；
   以及折叠的「填写核验结论」——选好结论即自动保存，切换到下一张也不会丢；
   翻到哪张，左侧主视频就跳到对应片段，下方大波形显示同一窗口。
6. **全屏观察**：点疑点列表右上角「全屏」，卡片栈铺满窗口，看画面和波形更清楚；按 Esc 或点右上角 ✕ 收起。

## findings.json 约定（供 Skill / 手工排查）

```json
{
  "schema_version": "labpulse.findings/v1",
  "session_id": "2026-11-12_exp-a",
  "created_at": "2026-11-12T14:30:00+08:00",
  "protocol": {
    "title": "实验名称",
    "source": "知识库：实验操作规程 / 上传文件",
    "steps": [
      { "id": "S1", "title": "准备试剂", "requirement": "规程原文…", "acceptance": "验收点…" }
    ]
  },
  "video": {
    "file": "C:\\path\\to\\video.mp4",
    "duration_s": 900.0,
    "fps": 30.0
  },
  "eeg": {
    "status": "ok",
    "reason": null,
    "file": "C:\\path\\to\\eeg.edf",
    "format": "edf",
    "sfreq_hz": 1000,
    "channels": ["Fz", "Cz"],
    "offset_s": 12.5,
    "alignment": { "method": "event_marker", "note": "以录像开头的 TTL 脉冲为 0 点" },
    "markers": [{ "label": "trial_start", "video_time_s": 40.0, "eeg_time_s": 52.5 }]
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
      "evidence_status": "insufficient",
      "review_advice": "回看 02:00–02:15，确认试剂瓶标签与加样顺序",
      "confidence": "medium"
    }
  ],
  "limitations": ["…"]
}
```

### 时间约定

- `findings[].source`：`video`（视频画面发现）/ `eeg`（脑电文件发现，如 ErrP 线索）；
  缺省按 `video` 处理。界面在卡片上标「视频疑点 / 脑电疑点」，栈头显示两类数量，报告也分列。
- `findings[].t_start_s` / `t_end_s`：**视频内时间**（秒），界面用它跳转。
- `eeg.offset_s`：`脑电时间 = 视频时间 + offset_s`，界面用它取脑电窗口。
- `eeg.status`：`ok` / `missing` / `misaligned` / `unreadable`。
  非 `ok` 时必须写 `reason`，界面会显示原因；视频与报告仍然可用。

## 脑电支持格式

- **EDF / EDF+**（16-bit，最常用）
- **BDF**（24-bit，BioSemi）
- **CSV / TSV**：首行表头；含 `time` / `timestamp` / `时间` 列时按该列取时间，
  否则按 `eeg.sfreq_hz` 推算采样率。
- **BrainFlow CSV**（无表头 32 列，Cyton+Daisy）：列 1–16 为 EXG，列 30 为 Unix 时间戳，
  列 31 为 Marker；采样率由时间戳总跨度估计。
- **OpenBCI raw TXT**：`OpenBCI-RAW-*.txt`。自动跳过开头 `%OpenBCI ...` 设备说明，
  读取 `EXG Channel 0…` 作为波形通道，`Marker Channel` 的非零跳变作为标记；
  时间轴优先用 `Sample Index` / `%Sample Rate`，也会兼容 Unix 秒/毫秒的 `Timestamp`。

**OpenBCI TXT 怎么导入**

- 界面右上角「选择本地脑电」直接选 `OpenBCI-RAW-*.txt`；或
- 在 `findings.json` 的 `eeg.file` 写 TXT 绝对路径，`eeg.status="ok"` 时自动加载；
- 文件里没有 `Marker Channel` 也能显示波形，只是没有自动标记线。

EDF/BDF 按记录分块读取；CSV/OpenBCI TXT 会先解析文本再按窗口取数，超大文件请先截取本次实验时段。

## ErrP 线索（复盘时分析，并入疑点）

ErrP 分析只在 DeepWorks 复盘会话里运行，网页不提供单独的分析面板。结果会作为普通疑点
写进 `findings.json`：在「疑点核验」里点开，即可看到对应录像片段、脑电窗口和「人工核验」
按钮，判断流程与画面疑点完全一致。

前提（缺哪项就写明；**没有模型也能先跑**）：

| 需要 | 说明 |
|---|---|
| 反馈事件 | 必需。`eeg.feedback_markers`，或标签含「反馈/结果」的标记；「开始录像」「取管观察」这类对齐锚点不参与 |
| 有效信号 | 必需。通道顺序与采样率能对上；平线/饱和通道会在 `checks` 里列出 |
| 对齐 | `verified` 或 `inferred` 都可；`inferred` 只给 ±0.5 s 的推定时间，界面标「时间推定，需核对」 |
| 个人模型 | 可选。没有就冷启动：每个反馈事件截一条「待核验窗口」，不评分；核验结果用于训练 |

如果采集约定「第二个 Marker」表示看到结果，把它登记到 `eeg.feedback_markers` 即可
（`2026-11-22` 已按此登记：Marker 2 @ 193.572 s，对应录像约 03:00.4）。

两步（复盘技能里已封装）：

```powershell
python "C:\Users\wshix\DeepWorks\LabPulse\analysis\errp_candidates.py" `
  --session "C:\Users\wshix\DeepWorks\LabPulse\reviews\<id>\findings.json" `
  --out "C:\Users\wshix\DeepWorks\LabPulse\reviews\<id>\_errp_analysis.json"

python "C:\Users\wshix\DeepWorks\LabPulse\analysis\errp_to_findings.py" `
  --analysis "C:\Users\wshix\DeepWorks\LabPulse\reviews\<id>\_errp_analysis.json" `
  --findings "C:\Users\wshix\DeepWorks\LabPulse\reviews\<id>\findings.json"
```

口径：

- 有个人模型：标题写「疑似察觉异常…（P=…，待核验）」；
- 没有个人模型：标题写「反馈后脑电窗口（未训练模型，待核验）」，`errp_score=null`；
- `evidence_status=insufficient`、`protocol_step=EEG`；片段 = 察觉时刻前 3 秒到后 1.5 秒；
- `verified` / `inferred` 都可合并；`inferred` 会写入「时间按推定对齐 ±0.5 s，需核对」，
  `none` 才拒绝合并（退出码 2）；
- 合成演示模型必须显式 `--model` 且合并加 `--allow-demo`，仅用于流程验证。

### 个人模型：从核验数据里长出来

1. 在网页「疑点核验」里判断脑电疑点（确认有误 / 未发现错误 / 证据不足），
   结果会自动写入 `reviews/<id>/_verifications.json`；
2. 累积后导出训练集：`error→1`、`clear→0`、`insufficient` 跳过（视频疑点不参与）：

   ```powershell
   python "C:\Users\wshix\DeepWorks\LabPulse\analysis\errp_dataset.py" `
     --out "C:\Users\wshix\DeepWorks\LabPulse\models\errp_dataset.npz"
   ```

3. 训练个人模型（≥16 条且每类 ≥6，否则拒绝，避免个位数样本）：

   ```powershell
   python "C:\Users\wshix\DeepWorks\LabPulse\analysis\train_personal_model.py" `
     --dataset "C:\Users\wshix\DeepWorks\LabPulse\models\errp_dataset.npz"
   ```

4. 产出 `models/personal_errp_lda.pkl`（`scope=personal`），之后分析自动优先使用；
   样本继续累积就重新训练覆盖。模型只作辅助线索，结论仍由人工核验。

## 常见问题

**界面一直显示「待导入」？**
说明 `reviews/` 下还没有结果。先在 DeepWorks 会话里跑一次复盘 Skill。

**有复盘结果，但提示录像不可用？**
`findings.json` 里 `video.file` 指向的文件被移动/改名了。手动选择本地录像即可继续回看。

**脑电显示「未对齐」？**
会话里没有确认视频与脑电的时间关系。这不会影响视频疑点和报告；
需要波形时，在会话中补充时间标记或明确偏移后重新生成结果。

**能改成别的端口吗？**
可以，`$env:PORT=8766; node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'`。

## 边界

- 不做实时监控、机械臂控制、自动纠错。
- 不做跨被试脑电结论；脑电只用于展示本次实验疑点附近的波形。
- ErrP 线索是「疑似，待核验」的线索，已并入疑点列表；不是操作对错的判定；个人模型只适用于本人同设备数据，
  合成演示模型的结果不能用于真实结论。
- 证据不足时明确标注，不脑补画面细节。
