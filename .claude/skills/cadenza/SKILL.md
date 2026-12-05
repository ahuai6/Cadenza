---
name: cadenza
description: Cadenza 项目的开发范式：分层与依赖规则、新增功能／设置／特效／空间对象的固定流程、测试与发布流程、界面文案与设计语言的规则。在这个项目里写任何代码、文案或设计之前加载。
---

# Cadenza 开发范式

> 3.6.0 是对比基准，当前交接基准包含 G8，详见 [开发交接](../../../docs/HANDOVER.md)。重构阶段按独立授权进行。历史决策用于解释已存在的实现。当期产品要求、数据安全、锁定的平台能力和可复现的测试决定改动范围。有效的约束继续执行，有证据的规则变动同步更新代码、测试与文档。
>
> 文档地图在 `docs/README.md`；方向与用户已决定的事在 `docs/DIRECTION.md`；架构在 `docs/ARCHITECTURE.md`（细节在 `docs/parts/`）；测试在 `docs/TESTING.md`；发布与维护在 `docs/MAINTENANCE.md`。

按 [开发工具与官方资料索引](../../../docs/MAINTENANCE.md#按需调用的开发工具) 只调当前任务需要的技能和工具。建议有冲突时，以产品要求、锁定的平台能力、源码和可复现结果决定。React 组件规则用于 UI，浏览器诊断是补充证据，正式行为通过 Electron、Windows 和对应硬件验收。

## 1. 这个项目是什么

一个本机音乐库播放器，由以下相互协作的部分组成（各部分与位置见 `CLAUDE.md` 的表）：音乐库与播放（含高保真输出）、节奏分析、歌词（解析、分词、取得）、特效歌词（导演与渲染）、正在播放页、歌词工坊，以及共用同一套逻辑的两种界面（经典与空间）。

**播放时钟推进音乐时间，节奏分析提供拍点等事件，歌词模型提供文本和时间戳。** 菜单、页面和悬停动画使用界面单调时钟，无音频工坊和离线导出有自己的时间域。先查实际调用链，再按获授权阶段收敛各处的时钟与状态。

做任何决定时的优先级：

1. 播放不中断、不走音、不泄漏内存。
2. 优先保证音乐分析与 GPU 视觉质量，再处理工坊与导出。画面跟音乐是同一件事（任何动态都应该能回答「它跟着音乐的什么在动」）。
3. 界面安静、成熟：技术细节不出现在主要画面上。
4. 代码让下一个人看得懂、接得上。

## 2. 分层（当前实现与过渡规则）

```
core      数学、颜色、乱数、事件。不依赖任何东西。
rhythm    节奏分析与 RhythmMap。             ← core
lyrics    歌词解析与模型。                    ← core, text
text      字体、文字量测、分词。
theme     风格数据（外观、动态、旋钮）。纯数据。
director  排版、运镜、转场的规划（纯函数，可在 worker 跑）；镜头程序登记表。
folia     Folia 的风格与背景（有版本记录的上游生成代码和 Cadenza 执行层）。在 director 旁、render 之下。
render    把规划画出来；特效、背景、转场的样子都是登记表里的插件。
engine    Session（视觉计划）＋ Engine（视觉时间、画布、工坊预览）。对外只有 engine/index.ts。
app       界面。只能引用 engine/index.ts、core、theme、i18n。
  ├ state.ts / bridge.ts / playback / actions   逻辑（两种界面共用）
  ├ ui/        两种界面共用的组件
  ├ views/     经典界面
  └ space/     空间界面
electron  主进程：音乐库、设置、窗口、Hi-Fi 输出、原生推理。
native    Rust 音频核心：Hi-Fi 设备流和独立的 ALAC PCM 解码。
```

规则：

- `views/` 与 `space/` 互不引用。两边都要用的东西放 `ui/`（组件）或逻辑层。
- 逻辑层不引用任何界面。
- 界面经 `bridge.ts` 使用桌面能力。依赖检查拒绝渲染端直接导入 Electron 源文件、Electron 包或 Node 内置模块。
- 空间界面的场景只经过 `space/bind.ts` 读写 Cadenza（它是唯一的门）。
- 当前 `engine/index.ts` 是过渡入口。播放、视觉和共享契约拆分时，按职责调整公开入口与测试，避免把每种能力继续转接到引擎。
- 桌面生命周期只由 `playback/coordinator.ts` 决定。模块仅依赖 `core`，输出与视觉从两边接入。所有异步提交检查当前请求，输出位置、结束和错误还要检查运行代次。视觉准备与尾卡不能持有播放授权。
- 普通输出使用经过曲库授权的媒体 URL 和 Web Audio 图。完整 PCM 只能由明确的分析、工坊或导出入口申请。验证流式播放要同时采集文件字节、图内信号和状态，端点验证另行采样。
- ALAC 走原生按区间解码的 WAVE 媒体响应，继续使用普通输出的音量和空间路径。原始歌词结构必须保留。写入 MP4 标签用同目录副本，回读目标值并校验音频和未改元数据再提交。
- Hi-Fi 时钟按流单位换算，以 `seq/runId/epoch` 与子进程代次校验结果。恢复以最后确认消费的歌曲位置为准，界面只在当前输出提交范围内短暂插值。设备报告、模拟端点样本和物理 DAC 波形分别验收，操作说明见 `docs/TESTING.md`。
- `tests/unit/arch.test.ts` 用 Vite 的 TypeScript AST 和模块解析检查静态引用与运行时循环边。已有循环有逐边记录。生命周期、IPC、异步时钟和资源释放以行为测试验收。

## 3. 功能只定义一次（目标）

现况的问题：同一个功能在经典与空间各写一份（队列、歌词列表、专辑展开、设置页）。之后一律照下面做。

**指令登记表 `src/app/commands/`**：每个用户动作定义一次（名称、图标、何时适用、做什么）。

```ts
// commands/library.ts
define({
  id: 'track.favorite',
  on: 'track',                 // 作用对象：track（一首歌）、tracks（一组歌）、playlist
  section: 'collect',          // play / collect / make / remove；菜单在不同段之间画线
  icon: 'heart',
  label: (t) => tx(isFav(t.track.id) ? 's.unfav' : 's.fav'),
  when: (t, host) => true,     // 不适用就不出现
  run: (t, host) => Lib?.favorite(t.track.id, !isFav(t.track.id)),
});
```

画面组件只做两件事：`menuFor(target)` 取得菜单，`run('track.favorite', target)` 执行。不在 `onClick` 里重写逻辑、名称或提示。需要界面配合的动作（问一个名字、开标签编辑器）通过 `host`：每个界面启动时用 `setHost` 说自己能做什么，做不到的指令在那个界面自动不出现。

现况：歌曲、一组歌、歌单的指令已登记；经典界面的右键菜单与空间界面的卡片按钮都从登记表取。空间的准星右键菜单也从登记表取（3.1.4）。播放器本身也是一个对象（`{ kind: 'player' }`，`commands/playback.ts`）：播放与暂停、上一首、下一首、循环方式都登记在那里，两种界面的播放按钮、空间的玩家卡、媒体键都执行它们。图标可以是函数（播放键随状态变成暂停）；`keys` 写这个指令的快捷键（`KeyboardEvent.code`），界面用 `commandForKey` 查。哪个键在哪里生效（例如工坊页把空格留给自己的预听）仍由界面决定；没有名称的界面内操作（在歌词页用方向键快退快进、空间里的走动与收音机）不进登记表。**新增一个歌曲库动作：在 `commands/library.ts` 加一个 `define`，两种界面的菜单就都有了。**

**设置纲要 `src/app/settings/schema.ts`**：每个设置声明一次（键、默认值、类型、分组、是否高级、作用范围）。主进程的默认值、`Settings` 类型、两种界面的设置页都由它产生。`advanced: true` 的设置只在「高级」里出现。

现况：`Settings` 类型、界面的默认值、主进程的默认值（`electron/settings.defaults.json`，由 `npm run gen:settings` 产生，单元测试会检查是否过期）已由纲要产生。经典界面的设置页里，开关、选项列由 `<SettingField k="…" />` 依纲要画出：纲要写了 `label`（字典键）、`help`、选项名称（默认是 `label + '.' + 选项`，或 `optionLabel`）的设置，放一个 `SettingField` 就出现；单元测试会检查六种语言的名称都在。**新增设置：在纲要加一项（含 label），跑 `npm run gen:settings`，在设置页合适的分组放 `<SettingField k="新键" />`。** 需要特别画法的（文件夹、输出设备、字体、语言、读取节奏的状态）仍手写。空间界面的设置卡也用同一个组件（`ui/SettingField.tsx`，各页传入自己的列样式），空间的字符串在主字典的 `sp.` 底下（3.1.4）。

**空间的场景是数据 `src/app/space/`**（格局在 `plan.ts`，纯数字、有单元测试；墙的形状在 `shapes.ts`；新增房间或改格局先改这两个；声音的来源——扬声器、收音机、声场——都是 `systems/audio.ts` 的 `SoundSource`，加一个就是在 `SPEAKERS` 放一笔）：

```
scene/      场景描述：房间、对象、光源、可站立区域（纯数据＋建造函数；现况：配色、材质、画布、几何、家具、墙饰、光柱与全部歌曲那面墙已拆出）
render/     后制：墨线、光束、曝光与雾、界面玻璃（现况：已拆出，`render/passes.ts`）
systems/    input、audio、camera、lyrics、interact —— 各自一个档，有类型（现况：`systems/audio.ts`、`lyrics.ts`、`tint.ts`、`sight.ts`、`glare.ts`、`captions.ts` 已拆出；镜头在 `rigs/`：`walk.ts` 自由行走、`shots.ts` 定点镜位，场景只读取目前控制器的姿态）
entities/   可交互对象：统一接口 { hover, use, hold?, sound? }
rigs/       镜头控制器：walk（自由行走）、director（固定视角／自动运镜）
```

拆出的模块不认识建筑：需要的东西（场景、镜头、声源、声音怎么穿过门）在创建时交给它。这是之后换场景、加收音机与多声道的前提。

新增一个场景＝新增一份场景描述；新增一个可拿起的对象＝实现 entity 界面并登记。不允许再往单一闭包里加东西。

## 4. 新增东西的固定流程

**新增一个功能**

1. 它是不是一个「动作」？是 → 写成指令。它需要记住用户的选择吗？是 → 加进设置纲要。
2. 逻辑写在逻辑层（`playback/`、`actions/`、或主进程），有单元测试。
3. 经典与空间各自接上（多半只是把指令放到合适的位置）。两边都要能用到，除非这个功能本质上只属于一边。
4. 文案：先查 `docs/COPY.md` 的词汇表；没有的词先加进词汇表再用。六种语言一起补。
5. 测试（见第 6 节），然后更新 `docs/RELEASE.md`。

**新增一个特效或背景**（现况）：在 `src/render/effects/` 新增文件并 `register({ id, label, layer, kind, z, params, draw })`（背景是 `kind: 'backdrop'`）；参数由 `params` 声明（可带 `showIf`），界面自动生成控制项。不改渲染器本身。背景要出现在外观的背景清单，加进 `views/panes.tsx` 的 `BG_STYLES`。

**新增一种镜头**（现况，3.5.0）：`director/cameras.ts` 的 `registerCamera()`，只写和 `base` 不同的特征；导演只读特征，**不准在导演或渲染里写 `if (style === '某镜头')`**。字典加 `cut.<id>`。

**新增一种转场的样子**（现况，3.5.0）：`render/transitions.ts` 的 `registerTransition()`；字典加 `trf.<id>`。转场「何时」由导演的段落决定，不在这里改。

**新增一种风格（动态）**（现况）：在 `theme/style.ts` 的 `MOTIONS` 加一笔；需要的话在 `director/recommend.ts` 加推荐条件。新增属于风格的字段时，也要加进 `motionPart` 与 `withSavedMotion`（我的风格），并给默认值让旧数据读得进来。

**新增 Folia 风格**：先读 `docs/FOLIA.md` 和 `docs/records/G7.md`。执行层登记在 `render/engines.ts`，能力（谁排版运镜、新读取在哪里换上）登记在 `render/worlds.ts`，代码只读能力、不判断风格 id；它的歌曲规划是 `stagePlan`，不经过导演（`docs/records/VISUAL-WORLDS.md`）。插件通过公共图层及能力契约组合。新风格随歌曲时间运行，拥有本身的镜头和转场，复用二维 GPU 设备及已有音乐、歌词和 Session 数据。登记上游来源并跑画面对照与上下文生命周期测试。

**新增一种外观**（现况）：在 `PRESETS` 加一笔。颜色默认取自封面（`render/palette.ts`）。

**新增主进程能力**：在 `electron/ipc.contract.cjs` 的对应全局里加一笔（`invoke`、`send`、`on` 或 `value`），跑 `npm run gen:ipc` 重写 `preload.cjs`（它在沙箱里跑，引用不了契约，所以由契约生成，不手改）；再在 `electron/*.cjs` 加 `ipcMain.handle`，在 `bridge.ts` 的接口里加类型。只有桌面能给的能力（窗口、桌面歌词、Hi-Fi 之类）在契约里用 `desktop(...)` 标出，`bridge.ts` 里写成可选，使用处先判断有没有；其余每个平台的宿主都必须给（`docs/ARCHITECTURE.md`「平台边界」）。单元测试 `tests/unit/ipc-contract.test.ts` 核对预加载与契约一致、每个通道都有处理者且没有契约之外的处理者、每个全局的方法与 `bridge.ts` 的接口一一对应，以及平台范围与可选标记一致。

## 5. 代码规范

现况的债：许多函数过长、区域变量名过短（全项目在 3.0.3 之后做过一次纯格式化，但只改了排版，没有改结构）。`space/world.ts` 已有完整类型（4.0.0 第 7 阶段），但各房间的建造、输入和每帧循环仍在一个闭包里。这不是风格，是债，不要模仿。

新写与改到的代码：

- 格式由 Prettier 决定（行宽 120，设置在 `.prettierrc.json`）：提交前跑 `npm run format`，`npm run format:check` 必须通过。不手动排版、不为了省行数把叙述挤在一行。
- 不使用 `@ts-nocheck`、`any`（确实需要时用 `unknown` 加收窄）。`tests/unit/no-any.test.ts` 用语法树检查 `src`（同步来的 `src/folia/vendor` 除外），出现 `any` 即失败。
- 注释写「为什么」和「不变量」，英文，放在它说明的那一行的上一行。**不要把注释接在代码同一行后面再接代码**——曾有一行缓存检查被行内注释吃掉，造成每帧泄漏。
- 热路径复用临时对象并减少布局读取与射线检测。需要逐帧同步的几何先定义采样范围，以测量确定布局、帧时和卡顿预算。
- 任何「创建」都要有对应的「释放」：纹理、材质、几何、事件监听、计时器、音频节点。长时间执行的东西加上限（LRU）。
- 数值有单位与来源：魔术数字抽成具名常量并注明意义（秒、公尺、NDC…）。
- 动态用弹簧或有明确曲线的补间，不用线性、不用写死的 `setTimeout` 串。
- 音乐相关场景按歌曲时间和节奏事件求值。界面动效用界面时间，离线导出按明确的帧时刻求值。
- 曲库节奏分析复用 G5 内容缓存和现有后台任务。算法读取分块 PCM，只写经过校验的完整结果。临时无节奏时维持基础画面，显式创作网格才使用手动 BPM。修改模型、算法或时间语义时运行对应回归并核对缓存兼容签名。 [G6 节奏契约](../../../docs/records/G6.md)

## 6. 测试流程

入口是 `npm run check`（`scripts/check.mjs`），每个套件测什么、依赖什么、对应哪些源码都登记在那里一次：

```
npm run format                  # 先排版
npm run check                   # 每次改动：格式检查、类型、单元测试（约 1 分钟）
npm run check -- --changed      # 提交前：再加上改动的文件涉及的套件（构建只做一次）
npm run check -- --full         # 出 alpha 之前：全部无人值守的套件
npm run check -- render space   # 指定套件；--list 列出全部
```

`--changed` 按清单里的源码前缀挑套件；改到清单没有覆盖的地方，或者改了某个套件依赖的公共部分，自己补上对应套件。只能在 Windows 实机确认的（主进程窗口行为、Hi-Fi 真实设备、声音）跑手动套件（`hifi-wasapi`、`output-handoff --real`），汇报时明说。空间测试跑完**打开截图看**（`tests/.cache/check/space-shots`）。各套件的内容、门槛与做法在 `docs/TESTING.md`。

空间测试（`tests/space.cjs`）的做法：用 Playwright＋SwiftShader 开 `dist-app/index.html`，注入假的 `window.cadenzaDesktop` 与 `cadenzaLib`，用 `window.__cad` 的钩子（`go`、`stand`、`look`、`fakeNow`、`fakeBeats`、`hits`）摆位置与假歌曲。它检查：各房间、空中歌词与字幕、进度条拖动、交互距离、设置卡、播放列、小窗的可点区域、30 秒堆积大小、页面无错误。新增空间功能时在这里加一段检查。

内存：`test:space` 会量 30 秒的堆积大小（差距须小于 1.5 MB）；经典界面的每帧逻辑改动后也要另外量一次。

**汇报时必须区分**：「测过且通过」「只改了逻辑、没有验证」「这个环境无法验证（实体显卡、声音、Windows 窗口行为）」。不把没验证的写成已完成。

修改既有测试的门槛或断言时，在测试里注明哪个版本、为什么改。

## 7. 本机验收与发布

4.0.0 重构以 `docs/MAINTENANCE.md` 中的阶段工作流为准。获授权的 Goal 在 `refactor/4.0.0` 上完成 Windows 本机验证后提交并推送同名远端分支，报告 SHA、验证结果和问题后停止。重构期间构建全部留在本机。远端 `main` 与 Actions 等待全部阶段完成、本机验收和明确的发布批准。

以下为常规维护流程：

1. 日常直接在本地 `main` 开发，大改动需要独立测试时临时开分支。
2. 在用户的 Windows 本机构建、启动并验证改动，交付用户可以打开的本地版本。用户确认后再推送或手动触发 GitHub 构建。
3. 正式发布时更新 `package.json` 与 `package-lock.json` 的版本号，在 `docs/RELEASE.md` 顶部说明用户能看到的变化，然后提交并推送 `main`。已有同版本发布时，`release` 会跳过构建与发布。临时分支需要预览包时，手动运行 `preview`。
4. 发布后等工作流完成（GitHub 一律用 REST：`gh api`），把发布页链接汇报给用户。细节与命令见 `docs/MAINTENANCE.md`。
5. 用简体中文汇报改动、实际验证结果和剩余事项。

## 8. 界面文案（现况：词汇表在 `docs/COPY.md`）

- 主要画面不出现技术词：扫描、分析、解码、推理、缓存、采样率、位深、引擎名称、API 名称。这些只在「高级」与「信息」弹层出现。
- 一个概念只有一个名字，六种语言各一个。先查词汇表。
- 需求描述里的临时称呼（例如「小窗置顶」「节能模式」「空间模式」「圣堂」）不能直接当产品名称使用，要经过命名。
- 用户需求里的口语说法由开发者改写成规范文案，按 `docs/COPY.md` 的「文案标准」：名称不带括号与冒号解释，解释写成 `.d` 说明（选项用 `ui/kit` 的 `option()`），单位跟着数值，推荐与来源用说明或「 · 」，不用口语。
- 按钮是动词；说明一句话、不超过 30 个中文字；不解释实现，只说对用户的结果。
- 进行中的背景工作不显示计数与进度条，除非用户主动打开查看。

## 9. 设计语言「书页」

写界面之前读 `docs/DESIGN.md`。经典与空间共用纸面、墨色、陶土强调色、字体、组件、层级和动效。经典的右侧播放栏与歌词跨页用一条可反向进度，端点量测集中在 `layers.ts`。底座向左伸展、封面移动、歌词渐入都跟着这条进度。空间保留马赛克画面，使用同样的导航和浮层规则。

- 共用组件在 `src/app/ui`，色彩、圆角与时间在 `styles/tokens.css`。可关闭的浮层离场前保留其画面并禁用交互。
- 必要动作提供点击与键盘入口。窄屏保留合理的可视范围与触控目标，Windows 窗口装饰与共享交互分开。
- 内容画布和音频继续使用现有底层功能。封面和背景色不直接驱动应用级配色。

## 10. 已知的债与不要重蹈的坑

- `space/world.ts`：已有完整类型，场景模块（`scene/`）、系统（`systems/`）、全部歌曲那面墙（`scene/songWall.ts`）、镜头与后制已拆出，但仍有约 3200 行。要改它，先在这份文档第 3 节的结构里找到它将来的位置，照那个边界写；新东西不往闭包里加。
- `src/folia/vendor/` 是同步脚本产生的，不手改；要改上游的行为写 shim 或在 `upstream.json` 加注明原因的修补。
- 对照 Folia 时，两边都要固定乱数；只比一边的截图不算数。
- 云端容器没有显卡、磁盘有配额：性能只看相对变化；浏览器莫名崩溃先查磁盘（`docs/MAINTENANCE.md`）。
- Electron 的拖动区（`app-region: drag`）不看 z-index：盖在上面的按钮仍会被下面的拖动区吃掉点击。拖动区只放在没有任何按钮重叠的矩形上。
- Hi-Fi 播放核心独占设备：切回标准输出时要明确 `release`，否则标准输出会静音到它自己放手为止。
- 画到 WebGL 的 canvas 来源图片必须 `crossOrigin='anonymous'`，否则每帧丢 SecurityError。
- 软件绘图（测试环境）下看不出性能问题；性能结论只能来自实机。

歌词查询仅返回与本地歌曲匹配的歌词候选。AI 凭据留在主进程；翻译先验证行 ID 和草稿修订，文件提交继续使用已有歌词字段事务。详见 `docs/SERVICES.md`。
