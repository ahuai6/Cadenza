# 测试

现在怎么测：入口、每个套件测什么、要什么环境、门槛怎么读。各阶段当时跑了什么、测到的数字在 [测试记录](records/TEST-HISTORY.md)。流程规则（每次改动跑什么、汇报怎么写）在项目 Skill 第 6 节。

## 入口：`npm run check`

所有套件登记在 `scripts/check.mjs` 一处：命令、要先构建什么、在哪条线上跑、哪些源码改了要跑它。

| 命令 | 跑什么 | 何时 |
| --- | --- | --- |
| `npm run check` | 格式检查、类型、单元测试 | 每次改动 |
| `npm run check -- --changed [ref]` | 上面三项，加上改动的文件涉及的套件（默认比较未提交的改动；`ref` 可以是 `origin/refactor/4.0.0` 这样的分支，比较整个分支的改动） | 提交前 |
| `npm run check -- --full` | 上面三项，加上全部无人值守的套件 | 出 alpha 之前、合入 `main` 之前 |
| `npm run check -- render space` | 只跑点名的套件 | 查一个问题 |
| `npm run check -- --list` | 列出全部套件、依赖和说明 | |

它替你做的事：

- **构建只做一次**：选中的套件需要什么（`dist-app`、`dist-harness`、原生音频程序、神经网络模型）就先构建什么，套件自己不再各建一遍（`render`、`neural` 由它传入 `BUILD=0`）。构建失败时，依赖它的套件不跑并说明原因。
- **并行**：只用 Node 的套件一条线、无界面浏览器的套件一条线（它们很吃 CPU；三个同时跑时各自慢了一半，还让两边对时机敏感的检查失败，所以一个接一个），与桌面（Electron）套件同时跑；桌面套件的窗口真实显示在屏幕上，彼此一个接一个。对机器快慢敏感的桌面套件标为 `quiet`（目前是 `rhythm-opening`：开头读取要赶在场景出现前到达，和神经网络测试同时跑时会来不及），等其余全部跑完再单独跑。
- **偶发失败看得见**：桌面套件失败会自动重跑一次；重跑才通过的标为「passed on a second run」并给出第一次的日志，不当成干净的通过。
- **耗时**（本机，`4.0.0-alpha.16`）：快速档约 50 秒（格式 8 秒、类型 2 秒、单元 30–40 秒）；完整档约 19 分钟，瓶颈是浏览器那条线（`neural` 约 8 分钟、`space` 约 6.5 分钟、`render` 约 3 分钟），桌面线约 12 分钟与它重叠。同样这些套件一个接一个地跑要约 31 分钟（各项耗时之和），单元测试拆分前一项就要 109 秒。
- **日志**：每个套件一份，在 `tests/.cache/check/<套件>.log`；失败时在汇总里列出 `FAIL` 行或最后几行。截图在 `tests/.cache/check/*-shots`。

## 套件

`--changed` 按每个套件登记的源码前缀挑选；改到清单没有覆盖的地方，自己补上对应套件。

### 每次都跑

| 步骤 | 内容 |
| --- | --- |
| 格式 | `npm run format:check`（先 `npm run format`） |
| 类型 | `npm run typecheck` |
| 单元 | `npx vitest run`（约 30 秒）：节奏、歌词（LRC、TTML、分词、合词、规则）、导演（排版、镜头、转场、清场、取景、规划 worker 与页面一致）、风格数据、设置纲要与字典、指令、队列、空间格局、Folia 同步的黄金档、帧率上限、文档链接、**分层规则**（`arch.test.ts`） |

导演的测试分在 `director-camera`、`director-cases`、`director-framing` 三个文件里（共用 `director-kit.ts`），vitest 按文件并行，原来一个文件要跑 62 秒。

### 只用 Node

| 套件 | 测什么 | 依赖 |
| --- | --- | --- |
| `profile` | 资料版本、数据代次、清理与恢复、Windows 联接、独占文件句柄（破坏性用例全在新建的临时目录） | |
| `file-response` | 媒体响应：GET／HEAD、单区间 206、416、文件被改、请求中止 | |
| `lyric-services` | 歌词服务、AI 流式结果、OAuth 回调、安全存储事务 | |
| `online-sources` | 在线来源（假网易云服务）：两种请求编码、扫码登录、分页、音质档位、试听过滤、下载共享与撤回、登录失效、凭据名称、边下边播先收进曲库、地址过期续租、存储空间上限与离线保留、清空 | |
| `online-qq-kugou` | QQ 音乐与酷狗（进程内的假服务）：QQ 扫码经 QQ 互联换成 QQ 音乐的凭据、账号与会员、搜索（登录态被拒时按轻量版匿名再搜）、歌单与我喜欢、按账号档位取地址、试听与无权限拒绝、凭据失效与请求过频；酷狗的请求签名、扫码、账号、搜索、歌单（收藏的专辑不算）、逐档取地址与 key、按时长识别试听、要求验证、逐字歌词与译文；会员三态与标暗（QQ 付费标记、酷狗 `privilege`）、下架、酷狗概念版签名与每天一次的听歌领会员、歌名里重复的歌手、播放被拒后的标暗与重新登录后恢复（alpha.31） | |
| `online-bodian` | 波点（进程内的假服务）：请求签名、扫码（已扫未确认、确认）、账号、搜索、歌单（我喜欢在前、收藏的专辑不算、按种类读）、按页读取、先问播放权限再逐档取地址、试听与权限不足拒绝、地区限制、登录失效、逐字歌词还原；另起一个本地服务确认 Node 请求能发带正文的 GET、取消即停 | |
| `online-stream` | 边下边播的下载器（假 CDN）：按全长建文件与区间表、读取器等待的位置优先、不支持区间时按顺序、地址过期续租、撤回后区间表标为失败、文件头长度 | |
| `native-source` | 原生读取器读正在下载的文件：完整与写到一半的区间表、读到未下载处等待并留下等待位置、区间表移除后按完整文件读、失败即报错（`cargo test`） | Rust 工具链 |
| `hifi-clock` | 原生时钟单位、采样率变化后的恢复、解码下溢、设备重开、独占失败转共享、单次 EOF；`CADENZA_HIFI_SOAK_SECONDS=45` 另做长播 | 原生程序 |
| `audio-identity` | 音频指纹：标签变化、MP4 编辑时间、重新编码；旧索引迁移 | 原生程序 |
| `hifi` | Hi-Fi 输出对模拟 DAC：逐位一致、暂停与跳转、运行代次、设备释放 | 原生程序 |

原生程序由 `tests/native-bin.cjs` 统一取得：`CADENZA_NATIVE_TEST_BIN`，否则取 `npm run build:native`（打包用的 GNU 目标）和普通 `cargo build --release` 两份里较新的一份，与开发版应用自己的选择相同；都没有时用打包的那条命令构建。

### 无界面浏览器

| 套件 | 测什么 | 依赖 |
| --- | --- | --- |
| `render` | 每种外观与背景在每个时刻都画得出画面、GPU 歌词层与画布一致、距离场字形、剔除不吃掉可见的字、性能倍数、画质模式与转场、导出 MP4、世界图层（回读缓冲不留上一帧、改变尺寸后滤镜照常、液态色场的着色器与页面计算一致） | 测试页 |
| `space` | 空间界面：各房间、空中歌词与字幕、进度拖动、交互距离、设置卡、播放列、收音机、准星菜单、30 秒堆积大小（差小于 1.5 MB）、页面无错误；跑完**打开截图看** | 应用 |
| `neural` | 神经网络节奏模型在 WebGPU（SwiftShader）上端到端，对照已知的乐谱 | 测试页、模型 |

### 桌面（Electron）

| 套件 | 测什么 | 依赖 |
| --- | --- | --- |
| `desktop` | 经典界面端到端：音乐库、播放、队列、正在播放页、特效歌词与控制列、外观与风格页、工坊、设置、导出、小窗口、桌面歌词 | 应用 |
| `online-desktop` | 在线页端到端（假网易云服务）：开启来源、扫码连接、搜索、播放取回的歌与平台歌词、不能播放的歌、歌单分页、限速下边下边播（下载中开始播放、下载中读节奏、拖到未下载处继续、下载完按内容身份存分析）、加入音乐库、设置里的账号与存储空间、断开连接；两种主题截图 | 应用 |
| `continuity` | 换歌前后的画面：不留空白帧、预建的下一首场景、等待画面、歌词入场、跳转后时钟继续走 | 应用 |
| `playback` | 播放生命周期：视觉卡住时先出声、两种输出、100 次以上快速请求、资源释放 | 应用、原生程序 |
| `gapless` | 专辑无缝续播：一段正弦切成两首（WAV、FLAC、带编码器延迟的 AAC），两种输出上的残差、相位与缓冲 | 应用、原生程序 |
| `streaming` | 普通输出的流式播放：各格式、损坏文件、解码卡住、末尾跳转、进程退出、文件被改；空间聆听室的音量与路由；ALAC | 应用、原生程序 |
| `output-handoff` | 普通输出与 Hi-Fi 双向交接（模拟设备；`--real` 用真实默认设备，属手动） | 应用、原生程序 |
| `desktop-hifi` | 应用接模拟 DAC：Hi-Fi 播放、歌词、设备、切回普通输出时释放 | 应用、原生程序 |
| `alac` | ALAC 解码、跳转、分析、工坊、带声音的导出、MP4 标签写入 | 应用、原生程序 |
| `identity` | 曲库身份迁移、同一内容多个条目、移动、替换、过期写入、缓存损坏恢复 | 应用、原生程序 |
| `library-data` | 曲库日志与快照、localStorage 旧数据只搬一次、强行结束进程后数据还在 | 应用 |
| `lyrics` | TTML 编辑、增强 LRC 迁移、歌词字段的保存与删除、草稿恢复 | 应用 |
| `product` | 编辑权限、IPC 拦截、快捷键、草稿、单曲设置写回、日常预设、窗口数量 | 应用 |
| `profile-desktop` | 真实 Electron 里的版本更新、同版本重启、单实例锁、`--reset-data` | 应用 |
| `rhythm-opening` | 没读过的歌：场景带着开头读取出现，完整读取在模糊转场处换上 | 应用 |
| `rhythm-analysis` | 相同内容共享分析、长音频末段的拍点位置、分析期间播放和跳转、重启后缓存命中 | 应用 |

### 手动（需要硬件、曲库、上游代码或打包产物）

| 套件 | 测什么 | 怎么跑 |
| --- | --- | --- |
| `hifi-wasapi` | 真实默认 Windows 端点的共享与独占（低电平合成信号，不改系统设置） | `node tests/hifi-wasapi.cjs --real [--alac]` |
| `library-stress` | 一万首合成歌：扫描、扫描后 30 秒、重开；主进程停顿与内存（`CADENZA_STRESS_ASSERT=1` 断言预算） | `node tests/library-stress.cjs` |
| `profile-packaged` | 便携包与安装包解出的程序共用一个资料目录 | `CADENZA_PROFILE_PORTABLE`、`CADENZA_PROFILE_INSTALLER_PAYLOAD` 指向打包产物后 `node --test tests/profile-packaged.cjs` |
| `frame-probe` | 本机 GPU 上一帧的时间花在哪里（见下文「帧时探针」） | `node tests/frame-probe.cjs [选项]` |
| `folia-compare` | Folia 风格与 Folia 自己逐格对照（见下文「Folia 对照」） | `node tests/folia-compare.cjs <checkout> <输出> …` |
| `folia-bg-compare` | Folia 背景与 Folia 自己对照 | `node tests/folia-bg-compare.cjs <checkout> <输出>` |
| `g7-render` | 渲染器探针：上下文恢复（`--verify`）、大画布（`--extended`）、资源压力（`--pressure`） | `node tests/g7-render.cjs <测试页目录> <输出> [选项]` |
| `g8-library-bench` | 有授权的只读曲库上的分析吞吐 | `node tests/g8-library-bench.cjs <音频目录> <报告> [dsp\|auto\|neural]` |

`tests/baseline/` 是与 3.6.0 及早期阶段同口径对照用的探针（播放切换、续播、GPU 节奏、Hi-Fi 会话），用法见 [3.6.0 基线](records/BASELINE-3.6.0.md) 与测试记录里的 G2–G4。`tests/serve.cjs` 是测试共用的静态服务器，`tests/fixtures/` 是自己做的假数据（封面、长歌词、TTML、`gen/` 的合成歌曲）。**不放任何商业歌词或音乐。**

## 环境与素材

- **Playwright**：不在项目依赖里，装在单独的工具目录；`CADENZA_NODE_TOOLS` 指向这个目录，`npm run check` 会把它的 `node_modules` 加进 `NODE_PATH`。单独跑某个脚本时自己设 `NODE_PATH`。
- **FFmpeg／FFprobe**：在 PATH 上。
- **Rust**：原生程序用 `stable-x86_64-pc-windows-gnu`；`npm run check` 会把 `~/.cargo/bin` 加进 PATH。构建前提见 [开发交接](HANDOVER.md#在-windows-开发与验证)。
- **神经网络模型**：`node scripts/models.mjs` 下载并校验到 `models/`（`npm run check` 在 `neural` 需要时自己跑）。

### 桌面测试素材

`tests/.cache`（不入库）放生成的素材。`desktop` 与 `desktop-hifi` 先读 `tests/.cache/lib`，没有时调用 `tests/fixtures/gen/library.sh` 生成，它又用到三个合成脚本产生的 WAV（帧时探针用的 `hold128.wav` 也在其中）。本机做法：

1. 在 MSYS2 里安装 `mingw-w64-ucrt-x86_64-python`、`-python-numpy`、`-python-pillow`（与原生构建共用 `C:\msys64`，不改系统 Python）。
2. Windows 自带的 `python3` 只是应用商店的占位程序，而且在 PATH 里更靠前，所以生成素材和运行桌面套件时，把 `C:\msys64\ucrt64\bin` 放到 PATH **最前面**（`npm run check` 已这样做；`CADENZA_MSYS` 可改目录。原生构建则放在末尾，见开发交接）。
3. 在 `tests/.cache` 目录里依次运行 `tests/fixtures/gen/synth.py`、`synth2.py`、`synth3.py`，再运行 `sh tests/fixtures/gen/library.sh <tests/.cache 的绝对路径>`。

生成中途被打断会留下空的 `lib` 目录，套件看到目录已存在就不再生成，表现为等待曲目超时。删掉 `tests/.cache/lib` 重新生成即可。

## 门槛与判读

### 渲染测试的性能门槛（3.5.0 校准）

浏览器以软件绘图，快慢随机器而变：以毫秒为门槛时，同一份代码在慢的机器上就会失败。所以 `render` 的 `perf` 先量一段**不含 Cadenza 代码的固定画布工作**（渐层、带阴影的文字、缩放复制、读回一个像素）当这台机器的速度，再把每帧的时间换成它的倍数：

- 3.5.0 量到的倍数（三次在 5% 内）：liquid 9.4、gothic 12.5、cover 11。
- 超过基准 25% 才失败。基准要更新时，在 `tests/render.cjs` 的 `BASE` 改数字并写明版本与原因。

性能结论只能来自实机；这里的数字只看「有没有变慢」。

### 桌面套件

窗口真实显示在屏幕上，测试期间移动鼠标或切换窗口会干扰「静止后隐藏指针与播放栏」这类检查（alpha.15 时出现过一次，重跑通过）。跑桌面套件时别碰鼠标；`npm run check` 重跑才通过的要当成偶发问题看。

## Folia 对照

参考页（`tests/folia-ref/`）在 Folia 的 checkout 里建置，用真正的 Pixi 8 与 Folia 自己的 React 背景；Cadenza 这边用测试页（`npm run build:harness`）。参考页需要的套件照 Folia 的 lockfile 版本另外装进 checkout 的 `node_modules`（在 checkout 里直接 `npm install` 会被它的 git 依赖挡住）；依赖不在了时，`CADENZA_FOLIA_REF_BUILT=1` 复用 checkout 里已建好且与 `tests/folia-ref/` 一致的参考页。

```
node tests/folia-compare.cjs <checkout> <输出> sonnet,tempera 0.5                    # 全曲逐格（静止）
node tests/folia-compare.cjs <checkout> <输出> sonnet-beat,tempera-beat 2.1          # 播放中、拍点特效打开
node tests/folia-bg-compare.cjs <checkout> <输出>                                   # 五种背景（静止）＋动态（几何图形、莫奈漂移）
```

做法与注意：

- 两边的 `Math.random` 换成同一个固定种子（Folia 有几处细节用真乱数）。每格在全新状态下画。
- **拍点对照**：两边装同一份合成拍点清单，在虚拟时钟（`performance.now` 被换掉）上以每秒 60 步走过时间点前 1.5 秒，再画那一格。
- **动态背景对照**：Folia 的几何图形与莫奈漂移是浏览器动画，暂停后设到同一时刻（`BG.seek`）；几何图形的版面由同一个种子产生（`BG.seed`）。参考页用 1920×1080：Cadenza 把 Folia 的 CSS 像素当成 1080p 页面的大小。
- **参考页对凝彩会多叠两遍**：参考页每取一帧在同一个任务里连续渲染三次（让相邻场景先建好），凝彩开着回读缓冲，这期间画布不会被浏览器清空，半透明层叠了三遍（暗角更黑、半透明色块更亮）。真正的上游应用每渲染一次就显示一次，不会这样累积；Cadenza 修好拖影后（alpha.15）凝彩的重合率因此略降，不是退化。
- 软件 WebGL 偶尔掉格，脚本会重画；磁盘配额用完时浏览器会直接崩溃，先清空间。

最近的结果（粗略重合率，越大越像）：

| 对照 | 3.5.0（兼容舞台） | alpha.15（真正的 Pixi 8） |
| --- | --- | --- |
| 商籁，静止 | 95% | 94.8%（中位 96.5%） |
| 凝彩，静止 | 98% | 93.6%（中位 98.8%；低出来的部分见上一条） |
| 五种背景（静止，平均色差） | 0.00%–0.14% | |
| 通用背景的几何图形／莫奈的漂移（平均色差） | 0.02%／0.25% | |

## 帧时探针

`node tests/frame-probe.cjs` 在桌面版里放一首合成歌，测一帧的时间花在哪里：帧间隔、页面每帧的绘制时间与各层（背景、世界、歌词、后处理、屏幕），`--trace` 时从 Chrome 追踪算出页面主线程与 GPU 进程主线程的忙碌比例（Canvas2D 栅格与 WebGL 在 GPU 进程上），`--cpu` 时列出页面最热的函数。选项写在文件开头：窗口大小、风格、帧率上限、画质模式、`--exe` 量打包版。

本机 GPU 时间在两次启动之间可以差到 2 倍，所以比较一项改动要在**同一次启动里交替**：`--modes a,b,a,b` 每个模式开始前设 `window.__probeMode`，在被测代码里临时加一个读它的开关（不要提交）；`bare` 模式把背景换成纯色、去掉屏幕特效。结果写到 `tests/.cache/probe/`。

本机参考（RTX 3070 Ti 笔记本，2444×1528，`4.0.0-alpha.16`，不限帧率；这次屏幕刷新把帧率限在约 175）：

| 场景 | 帧率 | 页面每帧绘制 | 页面主线程 | GPU 进程主线程 |
| --- | --- | --- | --- | --- |
| 导演、封面背景 | 175 | 1.0 毫秒（背景 0.6） | 50% | 58–65% |
| 导演、纯色背景无特效 | 176 | 0.6 毫秒 | 41% | 32% |
| 凝彩、封面背景 | 175 | 1.0 毫秒（背景 0.5） | 46% | 59% |
| 凝彩、纯色背景无特效 | 176 | 0.6 毫秒 | 39% | 37% |
| 导演，片头 12 秒 | 174 | 最长 8.7 毫秒 | 第一次进入时有 25–34 毫秒的长任务（不在绘制里） | |
| 导演，40 秒起含转场的 12 秒 | 174 | 最长 9.9 毫秒 | 没有超过 16 毫秒的任务 | |

阶段 5 各项改动前后的对照数字见 [世界图层](records/WORLD-LAYERS.md) 第 10–12 节。

## 汇报

分清楚「测过且通过」「只改了逻辑、没有验证」「这个环境无法验证（实体显卡、声音、Windows 窗口行为）」。改既有测试的门槛或断言，在测试里注明版本与原因。
