# LabPulse

LabPulse 帮助科研人员对照实验规程，定位实验录像中值得人工复核的片段；有同次、可对齐脑电时展示相应波形。

## 最新迭代

- [2026-12-01 迭代记录](docs/iterations/2026-12-01.md)
- [本次验证记录](docs/iterations/verification-2026-12-01.json)
- [产物文件与校验值](docs/iterations/artifact-manifest-2026-12-01.json)
- [本地保留资料索引](archives/local-artifact-index-2026-12-01.json)

## 打开当前 DeepWorks 网页

Windows 下双击 [deepworks/Start-LabPulse.bat](deepworks/Start-LabPulse.bat)。
启动后打开 <http://127.0.0.1:8765>；端口冲突时以启动窗口提示为准。

网页准备文件和分析任务，在 DeepWorks 会话中引用规程及 `labpulse-review` Skill 并发送，网页读取生成的结果供人工核验。
首次下载没有真实录像与脑电，需要使用者准备自己的资料。

- [便携使用说明](deepworks/README-FIRST.md)
- [程序与结果格式说明](deepworks/LabPulse/README.md)
- [复盘 Skill](deepworks/.opencode/skills/labpulse-review/SKILL.md)
- [真实执行规程及记录表](docs/experiments/2026-11-13/)
- [界面草图与任务卡](examples/)

## 早期产物与课程材料

仓库保留 `deliverables/` 课程材料、`offline/` 离线流程、原有 `labpulse/` Python 包、`app/` 早期界面，以及 `docs/` 和 `reports/` 中的决策与验证记录。
这些材料属于不同阶段；实验复盘网页的当前源码以 `deepworks/LabPulse/` 为入口。

## 数据与模型

本仓库公开工程源码、规程、记录表及脱敏报告。原始录像、脑电、人物抽帧、模型权重及本机凭据保留本地；[归档说明](archives/README.md) 提供索引和获取边界。
个人模型仍需完善标签及独立验证；演示页面、合成数据和训练脚本不构成已验证的个人 ErrP 识别效果。
