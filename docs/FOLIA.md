# Folia 的特效歌词在 Cadenza 里

Folia（https://github.com/chthollyphile/folia-major，AGPL-3.0，与 Cadenza 相同）的歌词可视化作为风格接入特效歌词。初次移植以保持上游构图为基准，生成文件保留来源与版本。G7 可以在可追踪、可回归和可同步的前提下改良构图、运镜与特效算法，详见 [项目方向](DIRECTION.md#g7-风格构图与共享-gpu-基础设施)。

## 结构

| 位置 | 内容 | 谁维护 |
| --- | --- | --- |
| `src/folia/upstream.json` | 钉住的上游版本、要搬的文件、要抽出的声明、转接（shim）、少数必要的修补 | Cadenza |
| `src/folia/vendor/` | 上游文件，路径与上游相同（去掉开头的 `src/`）；**不手改** | `scripts/folia-sync.mjs` 产生 |
| `src/folia/host.ts` | Pixi 宿主（4.0.0 阶段 5 起）：上游代码直接用真正的 Pixi 8（`pixi.js` 钉在上游锁定的 8.21.0），渲染器不挂进页面、由 Cadenza 的帧驱动；按用途（屏幕、离线）和上下文属性共享，画面作为独立的透明图层交给合成器（[世界图层](records/WORLD-LAYERS.md)）。带回读缓冲的渲染器每次渲染前清空自己的画布（不挂进页面的画布不会被浏览器清空）；只对 8.21.0 修正 `FilterSystem` 的两处（回读复制的取整、复用栈条目里已销毁的纹理）。此前的 Pixi 兼容舞台 `src/folia/pixi/` 已退役 | Cadenza |
| `src/folia/shim/` | 上游依赖、Cadenza 另有来源的模块：动态信号、节拍来源、图标、framer-motion 的类型、按网格取字号的 pretext | Cadenza |
| `src/folia/pixi.ts`、`textSize.ts`、`warm.ts` | 各风格共用的一层：交给上游代码的 Pixi 模块对象，其中 `Text` 与 `TextStyle` 把字号取到 2% 一档的网格上（量测经 `shim/pretext.ts` 用同一网格，排版和绘制的字号一致）；场景缓存里的文字在显示前每帧花 1.5 毫秒以内先画好字形并上传 | Cadenza |
| `src/folia/adapt.ts` | Cadenza 的歌词模型 → Folia 的 `Line`（用 Cadenza 的分词，含用户自订）；外观 → Folia 的 `Theme` | Cadenza |
| `src/folia/live.ts` | 每个视觉实例各自推进节拍状态。频段和节拍按当前媒体时间采样，实际音乐特征优先取已覆盖的分析区间 | Cadenza |
| `src/folia/engines/` | 各风格的执行层（取代上游的 `create…PixiRuntime.ts`） | Cadenza |
| `src/render/engines.ts` | 根据风格登记选择视觉世界、时间与参数接入。Folia 拥有自己的镜头和转场，公共背景及屏幕效果在外层合成 | Cadenza |

G8 的同步清单登记了商籁装饰种子与音乐时间改动。对照工具可连续采样并输出 Shot、镜头和转场时刻。 [G8 原生场景验证](records/G8.md#folia-原生场景)

分层：`folia` 在 `director` 旁、`render` 之下（`tests/unit/arch.test.ts`）。

## 跟上游更新

```
git clone https://github.com/chthollyphile/folia-major /tmp/folia && git -C /tmp/folia checkout <新版本>
# 改 src/folia/upstream.json 的 commit
node scripts/folia-sync.mjs /tmp/folia
npx tsc --noEmit -p . && FOLIA_UPSTREAM=/tmp/folia npx vitest run tests/unit/folia.test.ts
```

同步脚本遇到未对应的 import、找不到的声明、或某条修补不再吻合时会失败并列出来，不会默默搬进坏掉的文件。新增一个上游模块：加进 `copy`，若它依赖 Cadenza 另有来源的东西就加 shim。

## 上游文件 → Cadenza

| 上游 | Cadenza |
| --- | --- |
| `components/visualizer/sonnet/*.ts`（构图、排版、MG、转场、后制滤镜、片尾） | `src/folia/vendor/components/visualizer/sonnet/`（原样） |
| `sonnet/createSonnetPixiRuntime.ts` | `src/folia/engines/sonnet.ts`（重写：场景缓存、逐帧更新、片尾模糊照搬，画布与时钟交给 Cadenza） |
| `sonnet/sonnetIcons.ts`（React 渲染 Lucide） | `src/folia/shim/sonnetIcons.ts`（内置数个 Lucide 图标的 SVG，其余函数照搬） |
| `sonnet/VisualizerSonnet.tsx`、`SonnetSettingsPanel.tsx`、`tuning.ts` | Cadenza 的风格页与设置（不搬） |
| `components/visualizer/tempera/*.ts`、`compositions/*.ts`（构图、色块、排线、反相滤镜、景深、墨迹、转场、片尾） | `src/folia/vendor/components/visualizer/tempera/`（原样） |
| `tempera/createTemperaPixiRuntime.ts` | `src/folia/engines/tempera.ts`（重写：场景缓存、预卷、色块扫过、墨迹与景深开关照搬；换歌与用户图层交给 Cadenza） |
| `tempera/tuning.ts`、`Tempera*Panel/Controls/Dialog*.tsx`、`useTemperaLayerImageThumbnails.ts` | Cadenza 的风格页（不搬） |
| `components/visualizer/hanabi/**`（编排、镜头、烟花、拼贴、贴纸、夜空、画框、全屏光晕、片尾） | `src/folia/vendor/components/visualizer/hanabi/`（原样） |
| `hanabi/createHanabiPixiRuntime.ts` | `src/folia/engines/hanabi.ts`（重写：场景缓存与每帧至多一项重活的顺序、随拍绽放、随拍推镜、全屏光晕、片尾照搬；换歌、尺寸防抖和时钟交给 Cadenza） |
| `hanabi/VisualizerHanabi.tsx`、`HanabiSettingsPanel.tsx`、`entry.tsx`、`tuning.ts` | Cadenza 的风格页（不搬）；画质跟随 Cadenza 自己的画面设置 |
| `components/visualizer/lumiere/**`（编排、光位、光场着色器、烟雾、浮尘、线稿、歌词窗口、转场、片尾）与 `utils/lumiereTuning.ts` | `src/folia/vendor/components/visualizer/lumiere/`（原样） |
| `lumiere/createLumierePixiRuntime.ts` | `src/folia/engines/lumiere.ts`（重写：暗场、场景缓存与每帧至多一项重活的顺序、画质档、片尾照搬；音乐响应读 Cadenza 的实时频段，导出时按歌曲时间平滑；换歌、尺寸防抖和时钟交给 Cadenza） |
| `lumiere/VisualizerLumiere.tsx`、`LumiereSettingsPanel.tsx`、`entry.tsx`、`tuning.ts` | Cadenza 的风格页（不搬）；画质跟随 Cadenza 自己的画面设置 |
| `components/visualizer/fume/*.ts`（排版、镜头、印字、纸面装饰）与 `utils/glowBlurQuantize.ts` | `src/folia/vendor/components/visualizer/fume/`（原样，一处修补见清单） |
| `fume/useFumeCanvasStage.ts` 与 `VisualizerFume.tsx` 里跑舞台的部分 | `src/folia/engines/fume.ts`（重写：整页排版分片做在 prepare 里，每帧的绘制照搬；镜头弹簧与纸面漂浮在导出时按歌曲时间走；首句印出时的缩放按歌曲时间算；字幕层与排版中的等待卡由 Cadenza 自己的字幕与准备代替） |
| `components/visualizer/nebbia/*.ts`（书写、雾面、雨珠、凝露、雪、萤火、水族箱、聚光、着色器）与雨珠贴图 | `src/folia/vendor/components/visualizer/nebbia/`（原样；贴图按 `assets` 逐字节复制，一处修补见清单） |
| `nebbia/createNebbiaRuntime.ts` | `src/folia/engines/nebbia.ts`（重写：每帧的顺序照搬；玻璃、雨和窗外景物的时钟在导出时按歌曲时间走；「窗外」「玻璃上」改了要重编着色器，由执行层重建；人声能量读 Cadenza 的实时人声频段） |
| `services/analysis/vocalEnvelope.ts`（浏览器内分离人声取起音） | `src/folia/shim/vocalEnvelope.ts`（返回空：Cadenza 有人声响度但没有起音，雾笺的雨按上游的退路跟着人声频段落） |
| `nebbia/nebbiaStrokes.ts`（载入 AnimCJK 笔顺数据） | `src/folia/shim/nebbiaStrokes.ts`（返回空：笔顺数据是 Arphic 授权，不随附；书写按上游的退路沿字形骨架描） |
| `components/visualizer/metaphor/*.ts`（分镜、版面、融球、线稿、网点、字形图集、着色器） | `src/folia/vendor/components/visualizer/metaphor/`（原样） |
| `metaphor/createMetaphorRuntime.ts` | `src/folia/engines/metaphor.ts`（重写：一个 cue 一套、空闲时备下一套、两遍绘制照搬；导出时下一套在画帧里现建；音量平滑在导出时按歌曲时间走） |
| `components/visualizer/machi/**/*.ts`（三个场景、镜头、天光、天气、湿地面、倒影、后处理、招牌、编排、环境） | `src/folia/vendor/components/visualizer/machi/`（原样；后处理 pass 的方法补上 `override`，见清单） |
| `machi/createMachiRuntime.ts` | `src/folia/engines/machi.ts`（重写：场景分段建、着色器在后台编好再画第一帧、环境渐变、编排、换场景经黑场淡入淡出照搬；不能拖动视角，只用默认构图；不自动降级，细节按上游的高、平衡、低三档；导出时时钟按歌曲时间走，换场景不淡入淡出） |
| `components/visualizer/diorama/*.ts` 与 `CameraRig.tsx`、`DioramaScene.tsx`、`DioramaParticleField.tsx`、`DioramaActiveUnitPlanes.tsx`（路径、镜头、点云、浮尘、立体歌词） | `src/folia/vendor/components/visualizer/diorama/`（原样，React Three Fiber 组件照搬） |
| `diorama/VisualizerDiorama.tsx` | `src/folia/engines/diorama.tsx`（重写：用 R3F 自己的 `createRoot` 把场景挂到执行层自己的画布上，帧循环设为 `never`，每帧按歌曲时间 `advance` 一次；行号状态机、纯音乐的虚拟行、间奏停在上一句、单曲循环时飞回开头照搬；换歌由 Cadenza 自己过渡，字幕和等待文字是 Cadenza 的） |
| `@react-three/fiber` | 真正的 React Three Fiber 9.8.1（与上游同版本） |
| `components/visualizer/GlowWord.tsx`、`glowWordTiming.ts`、`glowWordVariants.ts`、`glowWordOverlap.ts`、`wordGlow.ts`（流光、云阶共用的逐词发光） | 时序、variants、重叠计算原样；`GlowWord.tsx` 重写为 `src/folia/engines/glowWord.ts`（画布上的三层：逐字光晕、正文、合唱涟漪；模糊都画成字形的阴影，元素自身和所在行的模糊按高斯叠加） |
| `framer-motion`（DOM 风格的动画） | `src/folia/motion.ts`：用 framer-motion 自己的生成器（`motion-dom` 13.4.2 的 spring、keyframes、默认过渡、颜色与滤镜插值）按引擎给的时钟取值，屏幕上是界面时间，导出是歌曲时间 |
| `classic/Visualizer.tsx` | `src/folia/engines/classic.ts`（重写：整句的随机排版、词距与防重叠、flex 换行、行的进出（旧行在原处离场）、整片歌词区的呼吸浮动逐步照搬；字幕和等待文字是 Cadenza 的） |
| `utils/lyrics/cjkSemanticLayout.ts`（显示用的词组） | 原样 |
| `partita/partitaLayout.ts`、`partitaOverlap.ts`（云阶的分段、错位与防重叠间距） | 原样（三处没用到的声明按 `noUnusedLocals` 修补） |
| `cappella/` 的消息、排序、逐字出现、量测与列表模块（`cappellaMessages.ts`、`cappellaMessageSenders.ts`、`cappellaMessageLayout.ts`、`cappellaReveal.ts`、`cappellaBubbleMetrics.ts`、`cappellaIntensity.ts`、`cappellaConstants.ts`、`cappellaTypes.ts`、`avatarImages.ts`、`emoImages.ts`）和 `avatar/`、`emo/` 的图片 | 原样；图片是上游用 AI 生成的 Folia 拟人形象，上游声明不受 AGPL 约束、任何人都可以自由使用、修改和分发（见同目录 README.md） |
| `cappella/VisualizerCappella.tsx`、`CappellaMessageRow.tsx`、`CappellaBubbleParts.tsx` | `src/folia/engines/cappella.ts`（重写：按 Tailwind 的盒子画出整列、行的进出、列表变化时行的滑动（framer-motion 的 layout 动画）、说话人那组的弹簧、气泡的尺寸补间、阴影、描边、扫光和逐字打出的正文、头像、表情的摆动和时间戳；正文按 DOM 用的真实字体换行，不经过对齐 Pixi 网格的 shim）。头像「取自封面」用引擎帧带来的封面（`FoliaEngineFrame.cover`）；用户上传的头像和表情包没有接 |
| `pendolo/` 的几何、投影、视差、时间轴、换行、字幕行、配色、动态档位、齿轮（Canvas2D 与 WebGL 两种画法、网格、运动）与仿真鼓面模块（`pendoloGeometry.ts`、`pendoloDialProjection.ts`、`pendoloParallax.ts`、`pendoloTimeline.ts`、`pendoloTextLayout.ts`、`pendoloSubtitleTracks.ts`、`pendoloColorRuns.ts`、`pendoloMotionProfile.ts`、`pendoloClockwork*.ts`、`pendoloBeatFx*.ts`），以及它们用到的 `monet/monetLyricsModel.ts`、`utils/lyrics/alternateText.ts`、`subtitleTrackStyle.ts` | 原样 |
| `pendolo/VisualizerPendolo.tsx`、`PendoloRotatingLine.tsx`、`PendoloActiveLyricSweep.tsx`、`PendoloClockworkCanvas.tsx`、`usePendoloBeatFx.ts` | `src/folia/engines/pendolo.ts`（重写：擒纵轮的弹簧、轨道绕轮心的转动、每句按盒子左侧中点的回转、倾斜与缩放、可见弧的淡出、正在唱的句子的软边遮罩扫光、副歌光晕与发光、字幕行；齿轮用上游自己的 Canvas2D 画法（它的 WebGL 画法的后备，两者对齐过）；仿真鼓面接 Cadenza 的鼓点。上游的倾斜视角与轮心视角靠 CSS 3D 透视，2D 画布画不出（上游自己退回 2D 时也关掉它们），没有接；手动滚动歌词、点句子跳转也没有接） |
| `cadenza/cadenzaEnvelopes.ts`、`cadenzaFragments.ts`、`cadenzaPlacements.ts`、`cadenzaPreparedState.ts`、`cadenzaTypes.ts` | 原样（每句的预排版、词的落点与包络） |
| `cadenza/VisualizerCadenza.tsx` | `src/folia/engines/cadenze.ts`（重写，改名「cadenze」以免和应用同名：每个词的缓动状态、带模糊的正文、逐字光晕、副歌波纹、整句的淡入淡出与缩放；词按出现顺序叠放，同上游的 DOM 节点） |
| `claddagh/claddaghTimeline.ts`、`claddaghLayout.ts` | 原样（逐字时间轴、整行偏移角、实测字距） |
| `claddagh/VisualizerCladdagh.tsx`、`CladdaghRingLine.tsx` | `src/folia/engines/claddagh.ts`（重写：逐帧算每个字在倾斜椭圆上的位置、深度、焦点、淡出、缩放、倾斜、模糊、唱到的颜色与闪光和光晕、副歌错落、沿圆环的翻译、中间轴线、整台的进场；换句时圆环按弹簧转半圈） |
| `tilt/VisualizerTilt.tsx` 里的排版与时序函数（分行、斜体行、逐字时间、鼓起曲线） | 用 `extract` 原样抽出（同步脚本这次支持抽出的声明保留原来的值导入、先打补丁再抽）；补丁把窗口宽度换成引擎设的画面宽度 |
| `tilt/VisualizerTilt.tsx` 的组件 | `src/folia/engines/tilt.ts`（重写：行的竖排与间距、每行的进出、逐字淡入、斜体行上下错落、唱到的字鼓起） |
| `utils/lyrics/sentenceLayout.ts` | 原样（两处没用到的声明按 `noUnusedLocals` 修补） |
| `still/VisualizerStill.tsx` | `src/folia/engines/still.ts`（重写：三格居中的列、每行在 max-w-4xl 里按字号换行、字距、投影、译文和暗角；歌词间隙里保持上一句。上游不画背景，主题配 Cadenza 的纯色背景） |
| `partita/VisualizerPartita.tsx`、`PartitaChunk.tsx` | `src/folia/engines/partita.ts`（重写：一列的 flex 排版、每段自己的滑入与引导线、长句缩小与防重叠的缩放逐步照搬；防重叠给出的 `calc()`、`max()` 长度由 `src/folia/cssLength.ts` 算成像素）；歌词区、浮动和行的进出与流光共用 `src/folia/engines/domLine.ts` |
| `utils/lyrics/parserCore.ts`（歌词解析） | `src/folia/shim/parserCore.ts`（只留认出间奏行的函数：Cadenza 自己解析歌词） |
| `three`（three.js） | 真正的 three.js，与上游同为 0.185（空间界面一起从 0.160 升上来） |
| `services/lucideIconResolver.ts`（动态载入 lucide-react） | `src/folia/shim/lucideIconResolver.ts`（从内置的 Lucide SVG 解析，只给有内置的图标） |
| `@chenglou/pretext` | `src/folia/shim/pretext.ts`（转出原套件，`prepare` 的字号取到同一网格） |
| `services/analysis/drumHits.ts`（浏览器内分离鼓轨） | `src/folia/shim/drumHits.ts`（鼓点来自 Cadenza 节奏分析的 htdemucs 鼓轨） |
| `pixi.js` 的 `Mesh` + 自订着色器（墨迹闪光） | 真正的 Pixi 8（原样） |
| `services/beatFx/beatFxLive.ts`、`clock.ts` | 拍点来自 `src/folia/live.ts`。同步清单补上可选的绝对媒体时间接入，复用上游包络常数和重音曲线 |
| `services/beatFx/beatFxSource.ts`（Beat This! 推理、分轨） | `src/folia/shim/beatFxSource.ts`（只留类型；拍点来自 Cadenza 的节奏） |
| `stores/motionSignals.ts` | `src/folia/shim/motionSignals.ts` |
| `types.ts` | 由同步脚本抽出需要的声明到 `src/folia/vendor/types.ts` |
| `utils/lyrics/graphemeTiming.ts`、`renderHints.ts`、`wordSegmentation.ts`、`utils/fontStacks.ts`、`colorMix.ts` | 原样 |
| `pixi.js` | 真正的 Pixi 8，经 `src/folia/host.ts` 的渲染器绘制；上游的 `pixiWebGLContext.ts`、`pixiProgramLinks.ts` 原样搬来，用于提前建上下文和在页面之外链接着色器 |
| `components/visualizer/backgrounds/*`（通用、隐现、空、莫奈、漫游；React 图层） | `src/folia/backgrounds.ts` 逐格画在 Cadenza 的画布上（`src/render/effects/foliaBackdrops.ts` 登记成背景）。上游的每个图层（底色、封面、Paper 着色器、几何图形、粒子、渐变、遮罩）一一对应合成器的图层（`core/compositor.ts`），在共享的 WebGL2 设备上叠好后一次画进画面；Paper 着色器用它自己的顶点程序与片元程序跑在同一个设备上（`src/folia/paper.ts`），不再各开一个上下文。纯计算的部分（隐现的速度与配色、空的着色器、莫奈的上色与漂移、漫游的放大量、通用的封面柔焦）由同步脚本抽出原样使用 |
| `@paper-design/shaders-react` | `src/folia/paper.ts`：用同一个套件的 `ShaderMount` 与片段着色器，依歌曲时间画一格 |
| 背景配色 | 只用 Cadenza 外观的颜色（背景、文字、强调、闪光色）与封面取色；不接 Folia 的主题色生成 |

## 与 Folia 本身对照

四支脚本把同一份歌词、主题、拍点与时间点交给 Folia 自己的执行层（真正的 Pixi 8 与它的 React 背景，`tests/folia-ref/` 在 Folia 的 checkout 里建置）与 Cadenza 的移植，逐格截图比较：舞台、全曲（静止与播放中）、背景（静止与动态）。指令、做法与最近一次的数字在 `docs/TESTING.md` 的「Folia 对照」。

## 交给 Folia 的输入

- **时间**：逐字计时的行用各字的时间；只有整行时间的行照 Folia 自己的 LRC 读法（`estimatedLineTiming.ts`）：持续到下一行，间隔很长时不超过读完的时间加两秒，字平均分在九成的时间里。每行都带 Folia 的 render hints（`renderHints.ts`）。
- **分词**：默认用 Cadenza 的分词（含用户自订）；风格设置「用 Folia 自己的分词」打开时改给 Folia 的自动分词（同一个 icu-folia 分词器）。
- **频段**：Folia 的五个频段（20–150、150–400、400–1200、1000–3500、3500–12000 Hz）与它的放大曲线，从 Cadenza 节奏分析的频谱读出；power 照 Folia 由低音与中低音算。
- **分析共享**：同步锚点为上游 `a82d000d`（2026-11-28，阶段 4d）；与之前的 `6ee9404` 相比，商籁、凝彩、背景与节拍核心的代码没有改动，渲染对照沿用 `6ee9404` 的结果。网络推理、HPSS 门槛、分鼓模型及拍上重音计算留在节奏层，Folia 优先读取同一份 `RhythmAnalysis.accents`，通过自己的信号层表达构图与动效。DSP 路径仍从共享事件和频谱统计推导需要的视觉信号。 [G6 分析契约](records/G6.md)
- **拍点**：每拍的力道与音色照 Folia 的 beatAccents：拍上低、中、高音的上升（对前 40–120 毫秒）与周围的响度，各自在整首里规范化后混合；没有鼓的小节不触发拍点特效（以分离出的鼓轨判断）。

## 拆开与交叉搭配

能从 Folia 的风格拆出来、给任何风格用的部分，各自登记成 Cadenza 的东西：

| 拆出的 | 登记成 | 位置 |
| --- | --- | --- |
| 画面处理（颗粒、网点、色偏、暗角、镜头弧度） | 特效「画面处理」 | `render/effects/folia.ts` |
| 版面标记（商籁的线框与标记） | 特效「版面标记」 | 同上 |
| 五种背景 | 背景 `f-*` | `render/effects/foliaBackdrops.ts` |
| 商籁的段落转场（模糊、撕裂、淡出） | 转场的样子 `blur`、`glitch`、`fade` | `render/transitions.ts` |

商籁和凝彩由各自的执行层运镜。`Engine.frameAt()` 仍计算 Cadenza 导演帧，通用背景、合成和转场可继续消费这份帧数据。G7 需要在对照测试中查清跨风格影响，把构图、镜头和转场的所有权归还给各自风格，再通过明确的组合接口共享底层资源。

## 还没搬的

按渲染方式分批搬（2026-12-06 用户决定提前）：Pixi 的花火、绘光与画布的浮名（fume）、自己画 WebGL 的雾笺（nebbia）、three.js 的隐喻（metaphor）、町景（machi）与 React Three Fiber 的镜台（diorama），以及 DOM 加 framer-motion 的流光（classic）、云阶（partita）、静止（still）、倾诉（tilt）、回环（claddagh）、心象（cadenze，上游的 cadenza 改名）、群唱（cappella）、擒纵（pendolo）（画布重画）已接入；见 [项目方向](DIRECTION.md) 与 [3.6.0 对照基线](records/BASELINE-3.6.0.md)。

## 授权与注意

- 搬进来的每个文件开头标明来源与版本。上游文件里的 `@note Version Control` 等注释保留原样。
- 对上游生成文件的修订通过同步脚本和 `upstream.json` 的 `patches` 记录，说明改动原因、适用的上游版本及验证方法。Cadenza 自有执行层的改良也要有对应的上游对照。
- Lucide 图标为 ISC 授权；Paper 着色器（`@paper-design/shaders`）为 Apache-2.0 授权。
