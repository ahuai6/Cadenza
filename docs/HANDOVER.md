# Cadenza 开发交接

Cadenza 是以本地音乐为核心的播放器，提供曲库、歌单、队列、普通与 Hi-Fi 输出、桌面歌词、随音乐变化的特效歌词、空间玩法、歌词工坊及 MP4 导出。开发在 `refactor/4.0.0` 分支上进行：G0–G8 是重构的前几轮（交接时为 G8 提交 `d11dc47`、`4.0.0-alpha.4`），之后按下文「接手后的阶段路线」推进，每个阶段在本机打包一个 alpha 版本试用。当前版本和运行时以 [package.json](../package.json) 与锁文件为准，各阶段做了什么、测到什么见 [阶段记录](records/)。

当前主运行环境是 Windows x64、Electron 45.1.0、React、TypeScript 和 Vite。普通输出使用 Web Audio，Hi-Fi 由 Rust/Symphonia/WASAPI 提供。二维音乐视觉使用 WebGL2、GPU 批次与局部 Canvas2D，空间场景使用 Three.js。神经推理采用 WebGPU 或桌面 ONNX 运行时，视频使用 WebCodecs 与 Mediabunny。Android 是未来目标，当前没有 Android 客户端。

## 入口与调用关系

| 模块 | 源码入口、职责与调用关系 | 深入阅读 |
| --- | --- | --- |
| Electron 主进程与 Renderer | [start.cjs](../electron/start.cjs) 取得单实例锁并准备资料（正式版第一次启动的说明与清除），[main.cjs](../electron/main.cjs) 管理窗口和系统集成，加载 `dist-app/index.html`。桌面 [index.html](../index.html) 和网页 [web.html](../web.html) 都进入 [app/main.tsx](../src/app/main.tsx)，再挂载适用界面。 | [架构](ARCHITECTURE.md)、[应用](parts/app.md) |
| IPC 与本地资源 | Renderer 经 [bridge.ts](../src/app/bridge.ts) 调用 [preload.cjs](../electron/preload.cjs) 暴露的接口，接口由 [ipc.contract.cjs](../electron/ipc.contract.cjs) 生成。主进程注册 `cadenza:`，由 [library.cjs](../electron/library.cjs) 按曲库条目、文件修订和授权范围提供媒体、封面、MV 等资源。资料目录与启动策略在 [profile.cjs](../electron/profile.cjs)。 | [架构](ARCHITECTURE.md)、[维护](MAINTENANCE.md) |
| 播放与媒体时间 | 界面和系统命令进入 [player.ts](../src/app/playback/player.ts)，由 [coordinator.ts](../src/app/playback/coordinator.ts) 管理队列、请求代次和输出交接。[outputs.ts](../src/app/playback/outputs.ts) 选择后端。普通路径在 [pcm-output.ts](../src/app/playback/pcm-output.ts) 把原生解码的 PCM 经 Worker 送进 [Web Audio 图](../src/engine/audio.ts) 的 AudioWorklet，Hi-Fi 路径从 [hifi.ts](../src/app/playback/hifi.ts) 和 [hifi-clock.ts](../src/app/playback/hifi-clock.ts) 接收原生事件和时间观测。视觉消费当前有效输出提供的歌曲时间。 | [引擎](parts/engine.md)、[G4R](records/G4R.md) |
| Rust 原生音频 | [audio.cjs](../electron/audio.cjs) 管理原生进程与 IPC。[main.rs](../native/cadenza-audio/src/main.rs) 是原生入口，[player.rs](../native/cadenza-audio/src/player.rs) 管播放， [output.rs](../native/cadenza-audio/src/output.rs) 管设备及缓冲，[clock.rs](../native/cadenza-audio/src/clock.rs) 将设备观测映射到媒体位置。媒体时间的实测依据随输出后端不同，物理 DAC 延迟需独立验证。 | [G4R](records/G4R.md)、[测试](TESTING.md) |
| 曲库、身份与缓存 | [library.cjs](../electron/library.cjs) 管扫描、用户资料、后台索引与缓存。 [audio-identity.cjs](../electron/audio-identity.cjs) 调用原生 [identity.rs](../native/cadenza-audio/src/identity.rs) 识别音频内容。曲目条目身份独立于内容身份，重复内容可共享分析，用户编辑仍按条目保存。 | [内容身份](IDENTITY.md)、[G5.5-R](records/G55-R.md) |
| 后台任务与音乐分析 | [playback/analysis.ts](../src/app/playback/analysis.ts) 调用曲库的任务接口，按内容修订提交。[rhythm/index.ts](../src/rhythm/index.ts) 和 [file-analysis.worker.ts](../src/rhythm/file-analysis.worker.ts) 处理 DSP、分块和渐进交付，[neural/index.ts](../src/rhythm/neural/index.ts) 与 [inferHost.cjs](../electron/inferHost.cjs) 连接 Beat This!、HTDemucs 和可用运行时。[RhythmMap](../src/rhythm/map.ts) 按媒体时间向视觉提供分析结果。 | [节奏](parts/rhythm.md)、[G6](records/G6.md)、[G8](records/G8.md) |
| 歌词与 AI | [src/lyrics](../src/lyrics) 负责歌词模型、解析及多轨结构，[tag-lyrics.cjs](../electron/tag-lyrics.cjs) 处理标签写入。[lyric-service.cjs](../electron/lyric-service.cjs) 与 [ai-lyrics.cjs](../electron/ai-lyrics.cjs) 提供按需联网查询及翻译。译文先进入可审核草稿，按目标字段保存。 | [歌词](parts/lyrics.md)、[服务](SERVICES.md) |
| 视觉 Session 与 GPU | [session.ts](../src/engine/session.ts) 组织歌词、分析、样式和规划，[engine.ts](../src/engine/engine.ts) 建立时间与帧输入，[renderer.ts](../src/render/renderer.ts) 按图层合成，[gpu.ts](../src/render/gpu.ts) 处理字形和图集。 | [引擎](parts/engine.md)、[渲染](parts/render.md)、[G7](records/G7.md) |
| 原生导演、Folia 与风格世界 | [src/director](../src/director) 负责原生排版、镜头和转场规划。[render/engines.ts](../src/render/engines.ts) 选择独立风格世界，Folia 的 [风格执行层](../src/folia/engines) 在 [Pixi 宿主](../src/folia/host.ts) 的真正 Pixi 8 上画出自己的图层（[世界图层](records/WORLD-LAYERS.md)）。上游版本及本地补丁由 [upstream.json](../src/folia/upstream.json) 和 [同步脚本](../scripts/folia-sync.mjs) 管理。 | [导演](parts/director.md)、[Folia](FOLIA.md) |
| 风格与预设 | [theme/style.ts](../src/theme/style.ts) 定义风格数据和默认值，[preset-choice.ts](../src/app/preset-choice.ts) 连接实际日常选择。[风格执行层](../src/render/engines.ts) 决定能力、镜头归属及公共效果槽位。完整风格应用、局部外观与运动覆盖、个人和单曲配置仍需区分。 | [风格系统](records/STYLE-SYSTEM.md) |
| 空间玩法 | [SpaceShell.tsx](../src/app/space/SpaceShell.tsx) 与 [world.ts](../src/app/space/world.ts) 管展馆、交互及空间音频路由，共用曲库、播放协调和命令。当前仍从已有启动路径进入。 | [空间](SPACE.md)、[产品](PRODUCT.md) |
| 工坊与导出 | [project.ts](../src/app/workshop/project.ts) 管独立工坊项目与时钟。 [export.ts](../src/engine/export.ts) 用快照、独立引擎及固定帧时间执行同一套渲染，[export-file.cjs](../electron/export-file.cjs) 管桌面输出的暂存与提交。 | [引擎](parts/engine.md)、[G8](records/G8.md) |

其他常用位置包括 `src/app/views`（经典界面）、`src/text`（字体与分词）、`src/i18n`（文案）、`scripts`（构建及上游维护）、`tests`（单元、桌面、性能与基线）和 `docs`。构建产物在 `dist-app`、`dist-web`、`dist-harness` 及 `release`。

## 产品与工程边界

- 正常播放始终有最高资源优先级。音乐分析不能阻塞起播，分析与 GPU 视觉引擎优先于工坊和导出。播放时钟推进歌曲时间，节奏提供拍点与特征。
- 优先沿用已有身份、任务和缓存基础设施。派生缓存适合小文件化，按真实依赖精确失效，充分复用有效数据，并和用户资料分开清理。
- 各风格拥有自己的导演、镜头和视觉世界，共享音乐理解、渲染资源及时间契约。Folia 的维护以理解和还原上游原生行为为起点，再做有依据的改良。特效歌词默认 **16:10**，用户已保存的比例继续生效。空间属于同一个播放器的玩法。
- 在线来源是现行功能（4.0.0 在线部分起）：用户自己开启并登录网易云、QQ、酷狗、波点等来源，搜索、歌单、榜单、边下边播与离线保留都在用；只用账号权限内的地址，不绕过会员。在线歌词搜索、官方 Sign in with ChatGPT、OpenAI API、DeepSeek API 和兼容 API 同样有效，按用户操作及相应授权使用。现有接入不等于对某个来源的保存或分发授权，新接入仍按 [服务实现](SERVICES.md) 的边界逐项确认。（更早版本这里写着「在线业务已取消」，那是 4.0.0 在线部分之前的记录，5.0.3 审计时更正。） [产品边界](PRODUCT.md) · [服务实现](SERVICES.md)

## 在 Windows 开发与验证

在仓库根目录运行。需要 Node.js/npm，原生构建使用 Rust `x86_64-pc-windows-gnu` 与对应 GNU 工具链。桌面与浏览器测试另需可由 Node 解析的 Playwright，涉及媒体样本的套件按需准备 FFmpeg/FFprobe；经典界面与 Hi-Fi 桌面套件的素材需要 Python 的 NumPy 和 Pillow（MSYS2 安装与生成步骤见 [测试](TESTING.md#桌面测试素材)）。Windows PowerShell 如拦截 npm 的脚本入口，可使用 `npm.cmd` 和 `npx.cmd`。

~~~powershell
npm ci
npm run check                # 每次改动：格式、类型、单元测试（约 1 分钟）
npm run check -- --changed   # 再加上改动涉及的套件
npm run check -- --full      # 出 alpha 之前：全部无人值守的套件
npm run electron             # 构建并启动桌面版
npm run dist:win -- --publish never
~~~

全新 Windows 机器上的构建前提（2026-11 实测）：

- Rust 用 rustup 安装 `stable-x86_64-pc-windows-gnu`。`windows` crate 在 GNU 目标上需要完整的 `dlltool` 与 `as`。rustup 自带的 `self-contained/dlltool.exe` 缺汇编器，用 `llvm-ar` 冒充 `dlltool` 生成的程序启动即访问冲突。可用做法是装 MSYS2 并安装 `mingw-w64-ucrt-x86_64-toolchain`，构建时把 `C:\msys64\ucrt64\bin` 放在 PATH **末尾**，并设 `RUSTFLAGS=-C link-self-contained=yes`，只借用它的 `dlltool` 与 `as`，链接仍用 Rust 自带的 MinGW 运行库。
- 新版 npm 会拦截依赖的安装脚本。`npm ci` 后若缺 `node_modules/electron/dist`，运行 `node node_modules/electron/install.js` 补装（按包内 `checksums.json` 校验）。`onnxruntime-node` 的 Windows DirectML 二进制已在包内，被拦截的脚本不影响本地推理。
- 打包前 `node scripts/models.mjs` 下载并校验 WebGPU 权重；ONNX 权重由应用在用户请求时下载到资料目录。

测试入口、各套件测什么、依赖和何时运行见 [测试](TESTING.md)（`npm run check -- --list` 列出全部套件）。安装或首次运行开发构建前先读资料版本规则，桌面验证使用隔离 profile 与合成素材。可用 `CADENZA_TEST_EXE` 的脚本可指向同提交拆包 EXE。默认输出交接脚本使用模拟设备，`--real` 走真实 Windows 设备，硬件覆盖与证据边界分别记录。打包是本地操作，发布另按授权执行。 [测试入口与前置条件](TESTING.md) · [维护与发布规则](MAINTENANCE.md)

## 接手后的阶段路线

产品的核心是完整的本地播放体验，音乐分析是为播放服务的基础设施。阶段按对听感和使用体验的影响排序。每个阶段完成实现与对应测试后，在本机打包一个 alpha 版本（NSIS 安装包；4.0.0 阶段 7 起不再做便携版）交给用户试用，修完反馈再进入下一阶段。

| 阶段 | 目标 | 主要内容 |
| --- | --- | --- |
| 0 准备与基线 | 本机打包流程可用，用户先试用现状 | 检查工具链与模型；开发版跨版本保留资料（`alpha.5`）；打包 G8 基线 |
| 1 播放连续性 | 听感上没有断点和杂音 | 普通输出改为自建 PCM 管线，普通输出与 Hi-Fi 无缝续播；MP4 编码器延迟裁剪；Hi-Fi 时钟以原生时间戳为锚；切歌时画面与歌词的交接（alpha.6） |
| 2 曲库与数据 | 大曲库流畅，数据归属唯一 | 曲库索引增量持久化与增量推送；外观、预设、单曲选择、工坊项目迁回主进程存储；拆分 `player.ts` 的编排职责（从阶段 1 移来）；大曲库压力测试（alpha.7） |
| 3 分析不打扰播放 | 分析在后台完成，不抢播放与画面资源 | 新歌先读开头并延伸到全曲，完整读取在模糊转场时替换；HTDemucs 在 GPU 跑不动时改用 CPU；单窗口重试与当下失败自动重试；「重试失败的项目」；扫描的歌词文件检查改为异步（alpha.8）。实测数据中转只占主线程 0.4% 以下，暂不改；工坊打开曲库歌曲已共用曲库管线，导入文件与网页版保留整段缓冲路径 |
| 4 视觉世界独立 | 各风格拥有自己的规划和生命周期 | 视觉世界接口；Folia 不再依附原生导演的规划；下一首场景随音频预读预先就绪；对照新的上游 Folia。先行（alpha.9）：HTDemucs 在 GPU 上运行（截断图、推理进程内逆变换、关图融合、首次与 CPU 对照）；神经网络模式两个窗口后交出带鼓点的开头读取；播放页歌词入场 720 毫秒。alpha.10：特效歌词等待画面。4a（alpha.11）：视觉世界登记表与能力声明，Folia 不再经过导演规划，歌曲自己的选择先于规划，运行时按内容共享（`VISUAL-WORLDS.md`）。4b（alpha.12）：显示之前离屏准备第一帧，Folia 运行时第一次建好之前不画，文字着色不再读回显卡。4c（alpha.13）：上一首最后 25 秒预建下一首的场景，自然换歌时与音频同时出现。4d：上游钉到 `a82d000d`，商籁、凝彩、背景的代码与之前相同，阶段 4 完成 |
| 5 渲染路线 | 解决高分辨率长帧 | 实测后用户选定路线 C（2026-12-02）：每个视觉世界在自己的 GPU 画面上渲染、由引擎合成，Folia 的 Pixi 风格改用真正的 Pixi 8，导演纳入同一约定（`WORLD-LAYERS.md`）。5a：整页样式重算（`:root:has()`）与 Folia 着色器重复编译两项修复。5b、5c（alpha.14）：每个世界画在自己的图层上，导演同样纳入；商籁、凝彩改用真正的 Pixi 8，兼容舞台退役，凝彩渲染的 GPU 时间降到原来的五分之一左右。5d（alpha.15）：修正凝彩导出的连串拖影（回读缓冲的画布从不清空）与 Pixi 8.21 改变尺寸后的滤镜崩溃，唱片成图、液态色场改到着色器上。5e（alpha.16）：帧时探针进入 `tests/`，默认帧率上限 120（用户决定，按显示器帧的整数倍取最接近的一档），测试与文档整理：统一入口 `npm run check`、单元测试拆分、阶段记录移入 `docs/records/` |
| 6 界面整合 | 书页设计覆盖全局 | 用户直接给出方向（2026-12-03）。alpha.17：中性配色（纯白、黑、灰的大块）为默认，8 像素网格，播放页改为从右侧滑入的整窗覆盖层，成套的「主题」（导演与 Folia 各自原本的搭配），统一的动效时长，换歌时的字形预烘焙移到 Worker。alpha.18（试用后重做，[方案](records/UI-REDESIGN.md)）：大块分割落到按钮与列表，播放栏浮成一块，播放页恢复封面跟随、阴影随进度、「显示」不需编辑模式，特效歌词与播放页共用上下两条、只过渡中间，设置面板改为一级分页（主题、画面、动态、特效、歌词、导出），歌词编辑改为逐行编辑器，界面文字全部进字典；alpha.19 修了试用反馈：封面氛围背景过暗、等待三点的上下位移、展开收回时背景强度与投影的跳变、圆舞尾奏里重击引起的抽动。alpha.20：歌词面板改为先选择后编辑、保存位置跟着格式走，播放条加编辑模式开关，播放页背景不随特效镜头运动，换主题先准备再揭开，Hi-Fi 音频程序退出节能调度，设置文案去掉开发期说法。alpha.21（阶段 6 收尾）：长歌名的播放栏排版、展开瞬间的闪烁、歌词面板的主操作与试听开关、YRC/KRC 显示、原文译文音译同用、Hi-Fi 时钟容许报告晚到；清单与实测见 [界面整合](records/UI-INTEGRATION.md) |
| 在线部分 | 跟随 Folia 的在线服务 | 用户插入（2026-12-03），在阶段 7 之前。[调研与方案](records/ONLINE.md) 与授权取舍已定（接入开放歌词库与网易云、QQ、酷狗、波点、汽水；不接洛雪自定义源、librespot、YouTube Music 抓取；自建服务器与 Apple Music 挪到发布后）。第一批 alpha.22：AMLL 歌词改走官方接口、成为独立来源。之后用户插入一批界面改进 alpha.23（首字母条、回到顶部、顶栏、歌单封面墙、提示卡等，[记录](records/UI-INTEGRATION.md)）。alpha.23 至 alpha.25 为插入的界面改进。alpha.26：第 2a 批，来源框架、网易云扫码登录、设置「账号与来源」、在线页（搜索、歌单）、整首下载后收为保留的在线歌曲再播放，热修复 alpha.26.1、26.2（扫码走 weapi，取地址走 xeapi），用户确认可以播放。alpha.27：第 2b-1 批在线与本地同权（用户数据与缓存分离、重新取回按内容身份核对、指令与收藏歌单队列全部开放、来源与已缓存标记、坏封面修复）。alpha.27.1 热修复（歌词来源、封面、译文对齐）。alpha.28：第 2b-2 批边下边播（含节奏分析）、续租、存储空间与离线保留、加入音乐库。之后的第 3–6 批见 [剩余路线](records/ROADMAP-4.0.md) |
| 6 补 空间即时进入 | 阶段 6 欠下的「空间与经典即时切换」 | 从主页进入，进出不重启，按需创建、退出释放；排在在线第 3 批之前（[剩余路线](records/ROADMAP-4.0.md) 第一节） |
| 7 收尾与发布准备 | 达到 4.0.0 正式版质量 | 设置审计、遗留问题（alpha.38–39）；三笔技术债与正式版的干净安装（alpha.40）；界面审计与性能（alpha.41）；文案审计（alpha.42）；深度代码审计与安卓铺垫（alpha.43）；复核全部自行决定的事（2026-12-05）；第 8 节文档、全量回归与最终安装包，用户批准后合入 `main`（[剩余路线](records/ROADMAP-4.0.md) 第三节） |
| 4.0.0 之后 | 整帧 GPU 合成；安卓版与双线开发 | 先把公共背景与特效改到整帧 GPU 合成（两个平台共用，用户 2026-12-05 决定）；移植安卓版，方案在发布后单独请用户过目；自建服务器与 Apple Music 按需 |

阶段 4 动工前先给出接口设计请用户过目，阶段 5 由用户决定路线（路线 C）；阶段 6 的方向由用户直接给出（2026-12-03，见 [方向](DIRECTION.md#用户在-400-重构期间决定的事)），一路做到成品。

### 试用反馈与归属

| 来源 | 现象 | 根因 | 归属 |
| --- | --- | --- | --- |
| alpha.5 | 特效歌词内切歌时整个画面黑屏，音乐已经切过去 | `Engine.clear()` 置空会话后，渲染循环只清空画布；旧画面的淡出只在有会话时绘制，新会话就绪后又无过渡地出现。视觉构建要等音频准备完成后才开始 | 阶段 1 已修（alpha.6） |
| alpha.5 | 歌曲加载后，主页与正在播放页的歌词瞬间出现 | 歌词随异步加载到达，没有入场交接 | 阶段 1 已加入场（alpha.6），整体动效在阶段 6 |
| alpha.5 | 部分歌曲分析失败：速度与拍点不一致 | 神经网络路径的速度取 8 拍跨度间隔的中位数，校验取单拍间隔的中位数，有停顿或变速的歌两者可差 8%，正常结果被当成损坏数据 | 阶段 1 已修（alpha.6），旧失败记录自动重试 |
| alpha.6 | 特效歌词内拖动进度条或「上一首」回到开头后画面卡住不动 | 普通输出跳转时记下目标位置，新流开始发声后没有清除，时钟一直停在目标位置；之后暂停再继续还会跳回该位置 | 已修（alpha.6.1），回归见 `continuity-desktop.cjs` 与 `streaming-desktop.cjs` |
| alpha.6.1 | 连续切多首歌时特效歌词黑屏 | 第一次切歌保留了上一首的画面，新场景就绪前再切一次时已没有当前场景可截取，引擎丢掉了保留中的画面 | 阶段 2 已修（alpha.7），回归见 `continuity-desktop.cjs` |
| alpha.6 | 特效歌词内手动切歌时画面停顿约半秒 | 下一首的场景要等切过去后才开始构建，其间显示上一首的静止快照；新场景第一次绘制时现场创建图层与排版，出现一帧 100 ms 左右的长帧 | 阶段 3–4：随音频预读预先构建下一首场景，首帧准备移出显示帧 |
| alpha.6 | 仅神经网络模式下分鼓（HTDemucs）在本机原生推理失败，只得到拍点 | DirectML 在 HTDemucs 末尾的反短时傅里叶变换（`real_istft/ConvTranspose`）上显存不足（8007000E），与优化图缓存和设备选择无关 | 阶段 3 已修（alpha.8）：改用 CPU 并记住，换设备时重试 |
| alpha.8 | 分鼓太慢 | CPU 上每段 7.8 秒音频要 2.5–5 秒；GPU 原图除了显存不足，DirectML 图融合还会把时域分支算错 | 阶段 4 已修（alpha.9）：截断图在 GPU 上运行，逆变换在推理进程里完成，关掉图融合，首次与 CPU 对照；4 分钟歌带鼓点的完整读取 197 秒 → 约 40 秒，约 11 秒先交出带鼓点的开头读取。没有做信号分析的临时鼓点（用户同意） |
| alpha.8 | 播放页歌词淡入上浮太快 | 与列表交错共用 420 毫秒的 `--t-stagger` | 阶段 4 已改（alpha.9）：单独的 `--t-lyrics-in`，720 毫秒；曲线换成柔和减速的 `--ease-rise`（默认曲线前三成时间就走完九成，只拉长时长看起来仍然很快） |
| alpha.11 | Folia 镜头在每句歌词结尾突然停住；有分词的句子会硬停，再快速挪到下一个分词 | 商籁的镜头跟随（上游 `sonnetCameraTracking.ts`、`sonnetMotion.ts`，与上游最新版逐字相同，不是移植造成的）：焦点按每个字的开始时间线性插值，到这句最后一个字开始的那一刻就钳住不动，前后只有 ±0.12 秒的平滑，所以在约 0.2 秒内从匀速降到零；分词分在画面不同位置时，各段的权重按时间距离的高斯函数（σ 0.35 秒）切换，切换集中在两段之间空隙的中点，空隙越长切得越陡，平滑又会丢掉相距 96 像素以上的采样。逐帧计算：匀速约 167 像素／秒，停下后在空隙中点以约 8 倍速度（峰值约 1330 像素／秒）挪向下一段，镜头还会在下一段开始前就先到位 | 不改（用户决定，2026-12-02）：这是 Folia 自己的镜头行为，保持与上游一致，方便同步；上游改了随 4d 跟进 |
| alpha.8 | 视觉还没准备好时进入特效歌词会黑屏 | 场景要等开头读取（最多 0.9 秒）和第一帧创建 WebGL 上下文与图层 | 阶段 4 已改（alpha.10）：画布没有画面（场景没画出、没有保留的旧画面、Folia 风格还在加载）时以封面与模糊背景遮住，第一帧画好后淡出。本机没有复现出黑屏，用强制清空画布验证；缩短等待留给场景预建与阶段 5 |
| alpha.5 | 仅神经网络模式下偶发 `neural engine unavailable` | 任意一个推理窗口失败就使整首失败，且失败后要等设置变化或手动重新识别才重试 | 阶段 3 已修（alpha.8）：窗口再读一次；当下的失败 30 分钟后自动再试 |
| alpha.5 | 新歌和拖动后没有节奏响应，整曲完成后才明显叠化切换 | 流式交付只提供能量、频谱和零散拍点，导演规划仍基于空节奏构建，直到完整结果到达才重规划并叠化；解码不按跳转位置重排 | 阶段 3 已修（alpha.8）：开头读取延伸到全曲，场景一出现就有拍点；完整读取等模糊转场再换。代价是没读过的歌场景晚约 1 秒出现，阶段 4 预建场景后缓解 |
| alpha.5 | 「后台任务」的「重新扫描并验证」看不出作用 | 它重扫文件夹并重试指纹失败，不重试面板列出的分析失败；与设置的「重新识别」（清除全部分析）职责不同 | 阶段 3 已改（alpha.8）：换成「重试失败的项目」，有失败时才出现。面板其余文字仍写死在组件里，阶段 6 并入字典 |
| alpha.7 | 播放中再次点同一首歌（重播），歌词没有淡入上浮 | 入场动画按歌曲键判断是否换歌，同一首歌再播一次键不变 | 阶段 3 已修（alpha.8）：按每次打开的 `Session.showing` 判断 |
| alpha.5 | 界面不统一、排版、背景色、网格对齐 | — | 阶段 6 审查后处理 |
| alpha.14 | 导出的凝彩视频里，一些字的入场在预览里是几个拖影，导出后成了一串 | 凝彩的 Pixi 渲染器开着回读缓冲，Pixi 把画面铺到画布上时不清空画布；页面上的画布由浏览器在显示后清空，Cadenza 的渲染器画布不在页面上，从不被清空，透明处叠着前几帧。帧率越低拖影越长（30 帧的导出最明显），还盖暗了凝彩下面的封面背景 | 阶段 5 已修（alpha.15）：带回读缓冲的渲染器每次渲染前清空画布；回归见 `npm run check -- render` 的 `layers` 检查 |
| alpha.14 | （排查时发现）凝彩播放中改变窗口大小或导出结束后，画面可能停住 | Pixi 8.21 的滤镜栈复用条目时读取一张已还给纹理池的纹理；任何渲染器改变尺寸或销毁都会让纹理池销毁它，之后嵌套的滤镜每帧报错 | 阶段 5 已修（alpha.15）：只对 8.21.0 修正这一处（Pixi 8.23 已删掉这段查找） |

## 推荐阅读顺序

1. 先读本页和 [PRODUCT.md](PRODUCT.md)，再读 [ARCHITECTURE.md](ARCHITECTURE.md) 对照实际调用链。
2. 动手前看 [CLAUDE.md](../CLAUDE.md)、[项目 Skill](../.claude/skills/cadenza/SKILL.md) 和 [TESTING.md](TESTING.md)，之后按 [文档地图](README.md) 查模块细节。设计和预设分别看 [DESIGN.md](DESIGN.md) 与 [STYLE-SYSTEM.md](records/STYLE-SYSTEM.md)。
3. 按问题回查 [方向记录](DIRECTION.md)与 [阶段记录](records)。历史报告保留当时的环境、样本和证据。任务范围以用户当前授权为准，技术决策可通过源码和复现实验重新评估。

建议接手者按后续授权自行复核 G8 报告中的长曲跳转优先分析、完整神经分离的吞吐、Folia 全曲场景还原、GPU 长帧和高分辨率内存，以及超长作品的导出 PCM 占用。涉及输出设备时，分别验证图内信号、设备消费时间和物理端点，沿用已有观测口径。
