# DeepWorks 网页交互检查

`check_deepworks_library.cjs` 使用临时目录中的两条合成复盘，不读取或删除正式实验记录。
覆盖记录加载、键盘展开、鼠标左滑、分享结果/ZIP 下载、取消删除、确认删除及触屏左滑。
运行需要 Node.js、Playwright 和可用浏览器；网页运行本身不依赖 Playwright。

安装 Playwright 后，在仓库根目录运行：

```powershell
node tests/check_deepworks_library.cjs
```

可选环境变量：`LABPULSE_TEST_PORT`（默认 18766）、`LABPULSE_BROWSER`（浏览器可执行文件）、`LABPULSE_PLAYWRIGHT_MODULE`（现有 Playwright 包位置）。
测试文件和截图保留在脚本输出的系统临时目录中。浏览器测试不覆盖真实 EEG 分析效果或 DeepWorks 模型可用性。
