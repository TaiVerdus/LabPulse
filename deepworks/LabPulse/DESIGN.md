# Design

## Source of truth

- Status: Active
- Last refreshed: 2026-11-18
- Primary product surfaces: LabPulse 复盘工作台（单页，零依赖原生 HTML/CSS/JS）
- Evidence reviewed: `app/index.html`、`app/styles.css`、`app/workspace-dock.css`、`app/side-rays.js`、`app/metallic-paint.js`、DeepWorks 标识参考图

## Brand

- Personality: 实验室仪器感，冷静、精确、夜间可用。动效服务于"观察"，不做装饰性炫技。
- Trust signals: 时间码、片段定位、可回溯的复盘记录。
- Avoid: 高饱和渐变、霓虹描边、四散飞舞的粒子雨。

## Product goals

- Goals: 让复盘者在同一屏内完成"看录像 → 对时间点 → 核疑点"。
- Non-goals: 实时监控、自动判定操作对错、模型训练。
- Success signals: 一次复盘内的跳转次数少，疑点定位不需要手写时间码。

## Personas and jobs

- Primary personas: 实验操作者、复核人（同实验室内部）。
- User jobs: 实验结束后确认某一步是否偏差，并留下可复查的证据。
- Key contexts of use: 实验室工位、夜间、单屏 1280–1600 宽。

## Information architecture

- Primary navigation: 底部 dock（首页 / 素材 / DeepWorks / 核验 / 规程库）。
- Core routes/screens: `#home`、`#materials`、`#deepworks`、`#verify`、`#library`，单页 hash 切换。
- Content hierarchy: 首页只有一张主视觉；其余视图为 视图标题 → 主工作区（核验页左录像 / 右疑点）→ dock。

## Design principles

- Principle 1: 背景可以有光，但正文对比度优先。
- Principle 2: 品牌标识的形状是资产，颜色随主题适配。
- Principle 3: 动效只做低频、缓慢的变化；能被 `prefers-reduced-motion` 关掉。
- Tradeoffs: 为保持零依赖与可离线，复杂视觉用原生 Canvas/WebGL 重写，而不是引入组件库。

## Visual language

- Color:
  - 页面底色 `#09080c`，叠加青 / 紫 / 绿三层径向环境光。
  - 面板 `rgba(17, 33, 62, 0.52)` + 玻璃模糊。
  - 强调色 `#5ec8ff`，弱化文字 `#9fb6d4`。
  - DeepWorks 品牌蓝 `#1b46b4`（仅用于浅色底）。
- Typography: 系统字体栈；标题用重字重压缩字距（`letter-spacing: -0.03em`）。
- Spacing/layout rhythm: 面板间距 18–22px，圆角 28px（玻璃）/ 14px（dock 项）。
- Shape/radius/elevation: 大圆角 + 内阴影高光，避免锐角。
- Motion: 光层 ~0.5rad/s 的极低频摆动；dock 项 hover 缩放 1.36，160ms ease-out；工作区切换时内容区 480ms 左右滑页（旧页滑出、新页从反侧同速滑入，规则见 `app/workspace-dock.css` 的「工作区滑页」），落位后页头文字逐字浮现（`app.js` 的 `morphIn()`：620ms / 38ms 字距 / 经过 `--morph-ink` 强调色）。
- Imagery/iconography: 线性 24px 图标，`stroke-width` 1.65–1.8，`currentColor`。

## 首页主视觉

- `#home` 是英文落地页：左侧品牌字 + Start 按钮 + AI 形象切换器，右侧一张半身形象图。
- 三张素材：`app/home-llama.webp`、`app/home-rabbit.webp`、`app/home-lion.webp`（1185 x 1327，RGBA）。原图为纯黑底 JPEG，抠图流程：`L = max(R,G,B)` -> 最大连通域 + 填洞 -> 膨胀 14px 约束背景 -> `smoothstep(0.028, 0.30, L)` 作为主体 alpha -> 主体外 `clip((L-0.008)/0.07)` 保留霓虹辉光 -> 半透明像素反预乘，避免放回深色背景后出现黑边。
- 切换器 `.avatar-switch`：玻璃胶囊 + 白色滑块（PillNav glide 的简化版），点击切到对应形象；滑块位置由 JS 读取 `offsetLeft` / `offsetWidth` 写入 `translateX`，字体加载完成与 resize 时重算。
- 切换方式：`.home-portrait` 内两层 `<img class="home-portrait__layer">` 交叉淡入（320ms），新图 `onload` 后才加 `is-active`，避免闪黑。
- 布局：`.home-view` 两列居中；`.home-portrait` 宽度 `min(100%, 500px, (100dvh - 300px) * 0.8)`，`aspect-ratio: 4 / 5`（竖版给工牌留出完整下落空间），底部 12% 渐隐融进背景；<=760px 单列，<=420px 时 Start 与切换器各占一行。
- 品牌字 TechText 使用 `selection: false, labels: false`，避免出现虚线选框与尺寸标注。

## Components

- Existing components to reuse: `.panel.glass-surface`（玻璃面板）、`.workspace-dock__item`（dock 项）、`.btn` 系列。
- New/changed components: `.side-rays`（背景光层）、`.brand-mark` + MetallicPaint（LabPulse 标识）、`.home-view` + `.home-portrait`（首页主视觉）。
- FoldText（`app/fold-text.js` + `app/fold-text.css`）: 回顾列表标题的逐字 3D 折纸展开；由共享 rAF 循环驱动（无 GSAP 依赖），支持 char/word/line 拆分、top/bottom/left/right 铰链、paper/blinds/flip 三种折法、mount/loop/hover/scroll 触发，以及指针邻近的 hoverRefold 局部折角。标题字号由 `.review-row__title` 的 `clamp(26px, 2.7vw, 42px)` 控制，行高 84px（≤760px 时 24px / 68px）。
- 首页 CTA（.home-actions + .home-cta--primary / .home-cta--ghost）: 品牌文案下方双按钮，左绿右白胶囊，左侧主按钮带 ↗ 图标；≤420px 并排平分宽度。
- 工作区滑页（`.page-slide--out` / `.page-slide--in`）: `showWorkspace` 切换时先把旧页按当前 rect 钉成绝对定位（`--turn-top/left/width/height`），再让两页按 `--turn-shift`（一屏宽 + 两页中更靠右的起点）同速平移；forward 向左、backward 向右，方向按 dock 顺序判定。动画结束或被再次切换打断时立即还原内联变量与 class。
- 素材页左右分栏（`.materials-split`）: 等宽 `1fr 1fr`、gap 17px、`align-items: start`。左栏 `.materials-media` 用 `.materials-grid.is-stacked` 把「实验录像 / 实时脑电」纵向铺满整行（16px 间距 + 18px 内边距 + `rgba(94,200,255,.13)` 细分隔线），下方是 `前往 DeepWorks / 下载规程模板`；右栏 `.materials-local` 的「导入已有复盘」三项单列堆叠。两栏卡片在 `margin-bottom` 上归零避免双倍间距，`<=900px` 折成单列。
- 翻页后文字入场（`.morph-char`）: `morphIn(el)` 把页头文字拆成逐字 span，620ms 内由「下方 0.26em + `blur(.16em)` + 强调色 `--morph-ink`」浮起并转白，逐字延迟 38ms；页头 `h2` 在滑页后 120ms 起跑、副标题再晚 150ms。动画结束立即还原为纯文本，`prefers-reduced-motion` 下直接跳过。效果对齐 ReactBits Text Morph 的 liquid 模式，但为原生 DOM/CSS 实现（本项目无 React 构建链）。
- 首页工牌（`app/lanyard.js` + `app/vendor/three.{module,core}.js`）: ReactBits Lanyard 的原生移植——去掉 React 外壳，保留 Three.js 场景、挂绳软体物理、拖拽与点击翻转。`createLanyard(container, settings)` 返回 `{ update, destroy }`；首页用当前角色的 `home-{key}-fabric-eeg.webp` 作 `frontImage` 贴在卡片正面（cover），切换角色时 `update({ frontImage })`。卡片就绪后 `.home-portrait` 加 `is-lanyard`，原 `<img>` 图层转为 visually-hidden（保留 alt 给读屏）；WebGL 不可用或 three 加载失败则保持原静态大图。
- 疑点卡片栈（`.finding-stack` / `.stack-card`）: 核验页的疑点列表改为点击翻页的卡片栈（对齐 ReactBits Click Stack 的交互，原生 DOM 实现）。每张卡含：时间码与证据徽标、标题、步骤、录像片段（静音 `<video>`，可播放该片段并到 `t_end` 自动停）、脑电窗口（`LabPulseEEGL.draw` 画 3 条通道 + 疑点区间高亮），以及折叠的「填写核验结论」（结论选择即自动保存，无保存按钮；展开时媒体区自动收窄保证表单完整可见）。卡片不重复展示画面依据、核查建议与规程原文。翻到哪张就同步主视频 `seek`、大波形面板和规程面板。翻页方式：点击卡片空白处/右侧箭头/圆点、左右拖动（>84px）、键盘 ← →；顶部卡飞出后按 depth 重排（`translateY(depth*18px) scale(1-depth*0.05)`），底部留 36px 露出叠层。`frameView` 同款安全余量：卡片高度不超过视口高 `- 顶部占比 - 10%`。核验页右上角「全屏」把 `.stack-shell` 临时移到 `body` 并铺满视口（`inset: 3vh 3vw`，媒体区同步放大），Esc 或窗口内右上角 ✕ 退出；移出面板是为了不被祖先堆叠上下文压到遮罩下面。全屏时录像按源视频原始宽高比（`--video-ar`，由 `loadedmetadata` 读取 `videoWidth/videoHeight`）自适应大小并居中，`object-fit: contain` 不裁切，脑电区宽度跟随画面同宽。录像上悬停会出现放大镜（`attachVideoLoupe`：canvas 取当前帧 2.4×，镜片跟随光标并在贴近边框时夹住，播放/声音按钮悬停时让位；仅 `hover: hover` 设备启用）。未提供脑电时（`.sc-eeg.has-no-eeg`）窗格内显示「404 / not found」占位字样（底部保留原因小字），窗格高度抬到 `clamp(104px,16dvh,156px)`，全屏字号 `clamp(38px,5.6dvh,60px)`；「加载中」「有脑电但未对齐」不显示 404，只保留说明文字。左侧大波形面板的空状态同样用「404 / not found」（`.eeg-empty-404`，`clamp(34px,4.6vw,58px)`）替代原「未提供脑电」重影字，下方保留补选提示与黄色说明条，空窗高度 154px。
- Variants and states: dock 项 idle / hover / `aria-current="page"`。
- Token/component ownership: 颜色写在 `app/styles.css` 顶部的 `:root`；dock 与滑页相关在 `app/workspace-dock.css`。

## Iconography

### DeepWorks dock 标识

- 语义: 一个水滴形整体，被两条近似平行的 S 形留白切成三块，暗示"流动 / 分段 / 过程"。
- 几何基线: `viewBox="0 0 24 24"`；图形包围盒 15.64 × 22，居中放置（左 4.18、上 1）。
- 路径: 三条闭合子路径，`fill-rule="evenodd"`，相邻块之间留白约 1.2–1.5 单位。
- 与参考图对齐: 轮廓经栅格叠加校验，形状重合度约 0.91；边缘误差在 24px 下小于 0.2px。
- 颜色: dock 深色底上用 `currentColor`（呈现近白 `#eef0fa`）；品牌蓝只出现在浅底物料。
- 禁止: 拆成两块、把 S 形留白改成直线、加描边、加阴影。

### LabPulse 标识

- 双层圆角方框（rx 11 / 7.6）+ 右上断口 + ECG 波形 + 三点 + 基线。
- 线宽: 外框 2.9 / 内框 1.3 / 波形 2.7。
- 材质: MetallicPaint 液态金属；WebGL2 不可用时回落到同一份静态 SVG。

## Accessibility

- Target standard: WCAG 2.1 AA（正文对比度 ≥ 4.5:1）。
- Keyboard/focus behavior: 所有 dock 项可 Tab，`:focus-visible` 2px 描边 #bde9ff。
- Contrast/readability: 背景光层用 `screen` 混合并压低强度，正文区域不叠亮色。
- Screen-reader semantics: 图标 `aria-hidden="true"`，语义由 `aria-label` 承担。
- Reduced motion and sensory considerations: `prefers-reduced-motion` 下光层静止、dock 缩放关闭。

## Responsive behavior

- Supported breakpoints/devices: ≥ 1024 双栏；≤ 720 单栏，dock 变全宽。
- Layout adaptations: `.layout` 从两列变一列；dock 间隙与高度缩小。
- Touch/hover differences: 触屏不触发指针视差（`pointerType === 'touch'` 直接忽略）。

## Interaction states

- Loading: 录像/脑电加载时保留面板骨架，不放全屏 spinner。
- Empty: 空面板给一句可执行的提示，而不是插画。
- Error: 顶部状态条 + 具体原因（缺文件 / 格式不支持）。
- Success: 时间码与疑点条目高亮，无弹窗。
- Disabled: 按钮降透明度 0.5，仍保留 `cursor: not-allowed`。
- Editable: 提示词预览是 textarea；hover 亮边框、focus 加外发光；编辑后出现「恢复模板」，编辑态不被表单改动覆盖。

## Content voice

- Tone: 直接、具体，像实验记录而不是营销文案。
- Terminology: 统一用"复盘 / 疑点 / 时间码 / 片段"，不用"亮点""智能洞察"。
- Microcopy rules: 动词开头；一句话不超过两行。

## ErrP 线索（v2）

- 网页不新增 ErrP 入口、面板或候选列表；分析在 DeepWorks 复盘会话里完成。
- 结果并入 `findings[]`，复用原有疑点卡片：录像片段、脑电窗口、「人工核验」三件套不变。
- 线索一律 `evidence_status=insufficient`，标题带「待核验」，用原有「证据不足」徽章，
  不引入新的成功/失败语义。
- 疑点按来源分类：`source=video`（视频画面）/ `source=eeg`（脑电文件）；卡片标「视频疑点 /
  脑电疑点」，栈头汇总两类数量，报告总览加「来源」列；核验流程共用一套。
- `verified` 与 `inferred` 都可写视频时间；`inferred` 在卡片/建议里标「±0.5 s，需核对」，
  `none` 才拒绝合并。
- 没有个人模型时走冷启动：每个反馈事件截一条待核验窗口（`errp_score=null`），
  核验结论经 `_verifications.json` 累积后训练个人模型。
- 合成演示模型默认不能合并（`--allow-demo` 仅验证流程），避免把演示分数读成个人结论。
- 原有的「按规程定位疑点 → 人工核验 → 导出」流程不变，ErrP 只是多来源的疑点。

## Implementation constraints

- Framework/styling system: 无构建、无框架；原生 ES 模块以 IIFE 挂到 `window`。
- Design-token constraints: 颜色集中在 `:root`，组件内不写死品牌色。
- Performance constraints: 背景动画降到 DPR 1.5 上限；不可见时停帧。
- Compatibility constraints: 需支持 `mix-blend-mode`、`backdrop-filter`；缺失时优雅降级。
- Test/screenshot expectations: 改动视觉后在 1200 与 1600 宽各截一次，确认正文对比度未下降。

## Open questions

- [ ] dock 的 DeepWorks 项是否需要在 hover 时露出品牌蓝而不是纯白？负责人：设计；影响：品牌识别度。
- [ ] 是否把 `.side-rays` 的 origin 随滚动位置变化，营造"窗光"视差？负责人：前端；影响：性能与眩晕风险。
