# LabPulse 便携包 · 从这里开始

这个压缩包让你在另一台 Windows 电脑上，用与原作者一致的流程使用 LabPulse：

- 打开本地网页界面，回看复盘结果、录像片段、脑电窗口和报告；
- 在 DeepWorks 会话里运行 `labpulse-review` Skill，按实验规程复盘一段录像；
- 结果自动落在 `LabPulse/reviews/<本次编号>/`，回到网页点「重新扫描」即可。

包内**不含任何实验录像、脑电或历史复盘结果**，是一个干净的程序包。第一次打开界面显示「待导入」是正常的。

---

## 一、包内结构

```text
LabPulse-portable/
├─ LabPulse/                 程序与数据目录
│  ├─ server.js              本地服务器（零依赖）
│  ├─ app/                   网页界面（Three.js 已本地托管，无需联网）
│  ├─ analysis/              ErrP 分析与个人模型脚本
│  ├─ templates/             可填写的实验规程模板
│  ├─ reviews/               复盘结果（初始为空）
│  ├─ incoming/              网页上传临时文件（初始为空）
│  ├─ media/                 演示/预览媒体（初始为空）
│  ├─ models/                ErrP 个人模型（初始为空）
│  └─ README.md              界面与数据格式参考手册
├─ .opencode/skills/labpulse-review/   复盘 Skill
├─ scripts/                  启动与环境自检脚本
├─ Start-LabPulse.bat        双击启动界面
├─ Check-Environment.bat     双击检查依赖
├─ AGENTS.md                 DeepWorks 工作区指令
└─ README-FIRST.md           本文件
```

> 建议解压到较短、稳定的本地路径，例如 `D:\LabPulse-portable`。
> 不建议放在 OneDrive/网盘同步目录里，避免运行中文件被同步锁定。

---

## 二、只想打开界面看结果（最少依赖）

### 1. 安装 Node.js 18 或更高版本

任选一种：

```powershell
winget install OpenJS.NodeJS.LTS
```

或从 <https://nodejs.org/> 下载 LTS 安装包，安装时保持默认选项。

安装后新开一个命令窗口验证：

```powershell
node -v
```

应显示 `v18.x` 或更高。

### 2. 启动

双击包根目录的 **`Start-LabPulse.bat`**。

脚本会：

1. 检查 Node.js；
2. 如果 8765 端口空闲，启动 `LabPulse/server.js`；
3. 等待服务就绪后自动打开 <http://127.0.0.1:8765>；
4. 保持一个命令窗口——**关掉这个窗口就停止 LabPulse**。

如果 8765 已被占用，脚本会自动改用 8766、8767……并在窗口里显示实际地址。

### 3. 手动启动（可选）

在包根目录打开 PowerShell：

```powershell
node LabPulse\server.js
```

或者进入 `LabPulse` 目录：

```powershell
node server.js
```

然后打开 <http://127.0.0.1:8765>。换端口：

```powershell
$env:PORT=8766; node LabPulse\server.js
```

macOS / Linux 没有 `.bat`，直接在包根运行 `node LabPulse/server.js` 即可。

---

## 三、要自己跑一次完整复盘（完整依赖）

除了 Node.js，还需要：

| 依赖 | 用途 | 安装 |
|---|---|---|
| DeepWorks 桌面端 | 在会话里调用复盘 Skill | 从你们内部渠道安装 |
| Python 3.10+ | 抽帧、脑电探测、结果校验、ErrP 分析 | `winget install Python.Python.3.12` |
| ffmpeg / ffprobe | 从录像抽帧 | `winget install Gyan.FFmpeg` |
| numpy、scikit-learn | ErrP 分析 | `python -m pip install numpy scikit-learn` |

安装完**新开一个命令窗口**，双击 **`Check-Environment.bat`** 逐项检查。
它会告诉你缺什么、该装什么；Node.js 缺失会直接标红。

> Python 安装时请勾选 “Add Python to PATH”。
> 如果 `python` 命令不可用，但 `py -3` 可用，Skill 里的命令把 `python` 换成 `py -3` 即可。

### 1. 用 DeepWorks 打开“整个便携包文件夹”

打开 DeepWorks，把 **`LabPulse-portable` 这一层文件夹**作为工作区打开（不是只打开里面的 `LabPulse`）。

这样 DeepWorks 才能同时看到：

- `.opencode/skills/labpulse-review/`（复盘 Skill）
- `LabPulse/reviews/`（结果目录）

### 2. 准备规程

两种方式任选：

- 在 DeepWorks 知识中心上传规程 Markdown，会话里用 `@` 引用；
- 直接把规程文件拖进会话上传。

没有现成规程时，复制 `LabPulse/templates/protocol-template.md`，按真实实验填写步骤表和验收点。

### 3. 新建会话，提供材料

在会话里输入（把路径换成你自己的）：

```text
@<知识库里的实验规程>

录像：D:\data\experiment.mp4
脑电（可选）：D:\data\experiment.edf
时间标记（可选）：D:\data\markers.csv

请用 labpulse-review 复盘。
```

也可以输入 `/` 选择 `labpulse-review`。

Skill 会对照规程逐段看视频，把疑点写进：

```text
LabPulse\reviews\<本次编号>\findings.json
LabPulse\reviews\<本次编号>\report.md
```

画面看不清的片段会标为「证据不足」，不会脑补。

### 4. 回到界面回看

1. 刷新 <http://127.0.0.1:8765>；
2. 点右上角「重新扫描」；
3. 选中本次复盘，逐张翻看疑点卡片：录像片段、脑电窗口、核验结论、报告下载。

---

## 四、常见问题

**双击 `Start-LabPulse.bat` 闪一下就没了？**
说明启动失败。改在包根打开 PowerShell 手动运行，查看完整报错：

```powershell
node LabPulse\server.js
```

**提示 `node` 不是内部或外部命令？**
Node.js 没装好或没进 PATH。重装 Node.js LTS，然后**新开**命令窗口。

**页面打开是空白 / 一直转圈？**
先确认启动窗口还在、没有报错；再确认地址是 <http://127.0.0.1:8765>，不要用 `https`。
端口被占用时用启动脚本显示的备用端口。

**界面一直显示「待导入」？**
`LabPulse/reviews/` 里还没有复盘结果。先在 DeepWorks 会话里跑一次 Skill，或确认结果确实写进了这个目录。

**有结果但提示录像不可用？**
`findings.json` 里的 `video.file` 指向原作者的电脑路径。在界面里手动选择本地录像即可继续回看。

**提示找不到 ffmpeg / ffprobe？**
安装 ffmpeg 后新开命令窗口；运行 `ffmpeg -version` 能输出版本即可。

**提示 `No module named numpy` / `sklearn`？**

```powershell
python -m pip install numpy scikit-learn
```

**Windows 提示“已保护你的电脑”（SmartScreen）？**
这是未签名脚本的常规提示。确认文件来自可信来源后，点「更多信息」→「仍要运行」。

**DeepWorks 会话里看不到 `labpulse-review`？**
确认你打开的是 `LabPulse-portable` 整个文件夹，且根目录下存在
`.opencode/skills/labpulse-review/SKILL.md`；然后关闭工作区重新打开，或新开一个会话。
仍看不到时，可以直接说“用 labpulse-review 复盘”，或把该 Skill 目录复制到你当前工作区的
`.opencode/skills/` 下。

**能在 mac / Linux 上用吗？**
界面和 Skill 可以，命令为 `node LabPulse/server.js`、`python3 ...`；本包的 `.bat` 启动脚本只适用于 Windows。

---

## 五、隐私与边界

- 本包不含任何实验录像、脑电、复盘结果或个人模型；对方产生的数据只留在对方电脑。
- 把别人的实验录像、脑电或含人脸/样本身份的画面打包外发前，请先确认授权。
- LabPulse 只做实验结束后的离线复盘：不做实时监控、不自动纠错、不判断实验结论对错。
- 脑电只用于展示疑点附近的窗口；ErrP 线索是「疑似，待核验」，不能当作操作对错的判定。

---

版本：LabPulse 1.0.0 · 打包日期 2026-11-24
