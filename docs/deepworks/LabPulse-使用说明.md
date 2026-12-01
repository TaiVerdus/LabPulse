# LabPulse 使用说明（首版）

> 适用版本：LabPulse v1.0（2026-11-12）
> 位置：`labpulse/`；复盘 Skill：`.opencode/skills/labpulse-review/`

---

## 一、启动

先打开 <http://127.0.0.1:8765>；如果页面打不开（连接被拒绝或无响应），在 DeepWorks 工作区根目录（`C:\Users\wshix\DeepWorks`）执行：

```powershell
node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'
```

启动后刷新 <http://127.0.0.1:8765>。换端口：

```powershell
$env:PORT=8766; node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'
```

首次打开会显示**待导入**状态：左侧是空的录像区和脑电区，右侧列出需要准备的三份材料与四步操作。

---

## 二、需要准备什么

| 材料 | 必需 | 说明 |
|---|---|---|
| 实验操作规程 | 是 | Markdown 表格；含步骤号、操作要求、预期结果/验收点 |
| 实验录像 | 是 | mp4 / webm / mov；录屏或摄像头视角均可 |
| 同次实验脑电 + 时间标记 | 否 | EDF / BDF / CSV / OpenBCI txt；能对齐才展示波形 |

### 规程模板

模板文件：`labpulse/templates/protocol-template.md`
界面右上「下载规程模板」也可以直接下载。

填写要点：

1. 每个步骤都有唯一编号（`S1`、`S2`…）；
2. 「操作要求」写规程原文，不写实际发生了什么；
3. 「预期结果 / 验收点」写清楚“做到什么算对”；
4. 「常见偏差提示」可选，但很有用——它告诉复盘时该重点看什么。

---

## 三、知识库怎么建、在哪里引用

如果 DeepWorks 知识中心里还没有你的规程：

1. 打开 DeepWorks 的**知识中心 / 知识库**入口；
2. 新建一个知识库（例如命名为 `LabPulse 实验规程`）；
3. 上传填好的 `protocol-template.md`（可改名，如 `膜片钳样品制备-v1.md`）；
4. 等待解析完成（Markdown 一般很快）；
5. 回到会话，在输入框输入 `@`，选择这份规程文档。

> 也可以跳过知识库：直接把规程文件拖进会话上传，效果一样。
> 复盘 Skill 只使用你本次 `@` 选中的规程或本次上传的文件，**不会自己去搜索其他规程**。

---

## 四、从引用规程到查看报告（完整路径）

### 1. 开始一次复盘会话

新建 DeepWorks 会话，输入：

```text
@膜片钳样品制备-v1

录像：C:\Users\wshix\Videos\exp-2026-11-12.mp4
脑电（可选）：C:\Users\wshix\EEG\exp-2026-11-12.edf
时间标记（可选）：C:\Users\wshix\EEG\exp-2026-11-12-markers.csv
请用 labpulse-review 对照规程复盘，找出值得回看的片段。
```

### 2. Skill 会做什么

- 解析规程表格为步骤清单；
- 用 ffmpeg 按间隔抽帧（默认 2 秒一帧，可疑段可加密）；
- **先检查当前模型能否看图**；不能看图会停下来说明，不会凭空生成疑点；
- 逐段对照规程，记录：视频时间、步骤号、画面依据、核查建议、证据状态；
- 画面看不清的片段标为「证据不足」；
- 有脑电时，读取文件头并用时间标记估算偏移；对不上就写明原因；
- 写入：
  - `labpulse/reviews/<本次编号>/findings.json`
  - `labpulse/reviews/<本次编号>/report.md`

### 3. 回到界面查看

1. 点右上角「重新扫描」；
2. 在「复盘结果」下拉里选中本次会话；
3. 点任意疑点卡片：
   - 视频跳到 `t_start_s` 对应的片段并播放；
   - 卡片展开：发生时间、对应规程步骤（含规程要求与验收点）、画面依据、核查建议；
   - 有对齐脑电时，左侧脑电面板显示该疑点对应的窗口波形，高亮疑点区间。
4. 点「下载核查报告」保存 `report.md`。

### 4. 报告内容

- 基本信息（规程来源、录像、时长、脑电状态）；
- 疑点总览表；
- 逐条详情；
- 证据不足清单；
- 脑电与对齐说明；
- 限制与边界。

---

## 五、脑电对齐约定

统一公式：

```text
脑电时间 = 视频时间 + offset_s
```

- `offset_s` 写在 `findings.json` 的 `eeg.offset_s`；
- 界面点疑点时：视频用 `t_start_s` 跳转；脑电用 `t_start_s + offset_s` 取窗；
- 时间标记 CSV 至少两列：视频时间、脑电时间，列名可用
  `video_time_s` / `视频时间` 与 `eeg_time_s` / `脑电时间`；
- 标记偏移不一致（抖动超过 0.05 s）时，Skill 会判为未对齐并说明原因。

脑电状态：

| 状态 | 界面表现 |
|---|---|
| `ok` | 显示波形；点疑点自动取窗 |
| `missing` | 提示「未提供脑电」；视频与报告可用 |
| `misaligned` | 提示「未对齐」及原因；不画波形 |
| `unreadable` | 提示读取失败原因；视频与报告可用 |

支持格式：EDF / EDF+、BDF（24-bit）、CSV/TSV、OpenBCI raw TXT。
OpenBCI TXT 会自动跳过开头 `%OpenBCI ...` 设备说明，读取 `EXG Channel` 与 `Marker Channel`；
界面「选择本地脑电」直接选 `OpenBCI-RAW-*.txt`，或在 `findings.json` 的 `eeg.file` 写 TXT 绝对路径。
EDF/BDF 按记录分块读取；CSV/OpenBCI TXT 会先解析文本再按窗口取数，超大文件请先截取本次实验时段。

---

## 六、检查清单（拿到真实资料后）

- [ ] `node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'` 能启动，页面显示待导入；
- [ ] 规程已上传知识库，`@` 能选中；
- [ ] 会话里提供了录像路径，Skill 抽帧成功；
- [ ] Skill 的视觉检查通过（能读到帧图）；
- [ ] `findings.json` 通过 `validate_findings.py` 校验；
- [ ] 界面「重新扫描」能看到本次结果；
- [ ] 点疑点视频跳转正确、卡片展开内容完整；
- [ ] 有脑电时，点疑点能看到对应窗口波形；
- [ ] 报告能下载且内容与界面一致。

---

## 七、常见问题

**页面一直「待导入」**
`labpulse/reviews/` 下没有 `findings.json`。先跑一次复盘 Skill，再点「重新扫描」。

**有结果但录像不可用**
`findings.json` 里的 `video.file` 路径失效。手动选择本地录像即可继续。

**脑电显示未对齐**
会话里没有确认视频与脑电的时间关系。补充时间标记或明确偏移后重新生成结果；不影响视频与报告。

**抽帧脚本报错找不到 ffmpeg**
安装 ffmpeg 并加入 PATH；`ffmpeg -version` 能输出版本即可。

**端口被占用**
`$env:PORT=8766; node 'C:\Users\wshix\DeepWorks\LabPulse\server.js'`。

---

## 八、边界

- 只做实验结束后的离线复盘，不做实时监控或自动纠错；
- 不判断实验结论对错，只定位值得回看的片段；
- 证据不足的片段必须人工复核；
- 脑电只用于展示疑点附近波形，不做跨被试结论或个人模型训练。
