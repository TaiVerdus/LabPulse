# LabPulse Windows 桌面版

适用于 Windows 11 x64。双击 `LabPulse-Windows-x64.msi` 安装，从开始菜单打开 **LabPulse**。安装包包含应用和 Node.js 运行环境。窗口使用 Microsoft Edge WebView2，Windows 11 通常已预装。缺少该组件时，安装 x64 版 Evergreen Runtime 后再打开应用。[微软下载页](https://developer.microsoft.com/microsoft-edge/webview2/)

## 第一次使用

1. 打开「复盘库」，选择「编号牌归位检查」，点一条疑点回看对应的模拟录像，保存一次人工核验。
2. 打开「素材」，展开导入旧结果的选项，选择已有的 `findings.json`。为当前复盘补选录像或脑电文件后，可从复盘库再次打开。
3. 退出 LabPulse 再打开，在「复盘库」查看保存的记录。随包提供的两个示例均使用合成素材。

桌面应用将导入的录像和脑电副本、复盘结果、核验和偏好写入当前 Windows 账户的 `%LOCALAPPDATA%\LabPulse\Data`。点击窗口菜单「文件 → 打开本地数据文件夹」即可查看。在软件关闭后复制整个 Data 文件夹可以备份资料。卸载请用 Windows「设置 → 应用 → 安装的应用」。卸载后数据保留在原处。

本次发布覆盖安装、本地存储和回看。界面里的 DeepWorks 页沿用已有的手动工作流程。桌面端可以直接读取已有分析结果，自动生成新疑点仍沿用原分析流程。

本安装包为本地构建的试用版，尚未添加发布者数字签名。

## 预览中的脑电分类试验

在「素材 → 脑电分类试验」点击「运行合成示例」，可对比 scikit-learn 收缩 LDA 和 MetaBCI 0.2.0 的官方 DCPM。两种算法使用同一份训练集和测试集，在本机计算平衡准确率及混淆矩阵。矩阵的行是实际标签，列是预测标签，顺序均为 0、1。

「选择试次 JSON」接受 `{ "train": { "trials": [...], "labels": [...] }, "test": { "trials": [...], "labels": [...] } }`。每个试次是按通道排列的等长采样数组。训练与测试需使用同样的采样率、通道顺序和时间窗，并来自独立录制。标签 0 和 1 的含义由实验记录定义。

桌面预览在本机调用 Python。预览启动脚本通过 `LABPULSE_PYTHON` 选择已安装 scikit-learn 和 MetaBCI 的解释器。分类器版本随安装包分发时另行处理依赖与许可。[MetaBCI GPL-2.0 许可证](https://github.com/TBC-TJU/MetaBCI)

## 构建和验证

在 Windows x64、PowerShell 和 Node.js 24.20.0 x64 环境中，从仓库根目录执行

```powershell
node --test desktop/test-persistence.cjs
.\desktop\build-installer.ps1
```

安装包生成在 `dist\LabPulse-Windows-x64.msi`。构建脚本使用系统自带的 .NET Framework 编译器、Windows Installer 和 MakeCab。WebView2 SDK 通过固定版本和 SHA-256 校验；离线构建可传入 `-WebView2Package <官方 nupkg 路径>`。更新 Node.js 时，通过 `-NodeExecutable` 与 `-NodeLicense` 指定对应版本的二进制和完整许可。
