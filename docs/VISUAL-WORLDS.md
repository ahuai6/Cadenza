# 阶段 4：视觉世界接口（设计稿，待用户审阅）

> 状态：用户已确认第 6 节的三项取舍（2026-12-02），4a 已完成（`4.0.0-alpha.11`，见第 7 节），4b–4d 待做。第 1 节的现状描述对照的是 `821925b` 的源码。

## 1. 要解决的问题

特效歌词现在有两类风格：Cadenza 原生导演（疾走、滚筒等）和 Folia 风格（商籁、凝彩）。它们在概念上已经叫“视觉世界”，代码上却仍然以导演为中心，问题有四个：

1. **Folia 依附导演的规划。** `Session.build` 对每一首歌都调用 `planSong`，Folia 风格也不例外。导演在 Worker 里排版、规划镜头、触发和转场（新歌第一次约 0.66 秒），Folia 只用到其中的歌词模型、标题、时长和画面高度，其余全部丢弃。Folia 的运行时挂在 `ScenePlan` 上（`render/engines.ts` 的 `WeakMap<ScenePlan, Held>`），导演每次重新规划（换读取、调设置）都会产生新的 plan，Folia 只能靠 `retainWorld` 逐项比较输入来判断要不要重建。
2. **能力判断写死在风格 id 上。** `cameraOwner(style) === 'world'` 这类判断散落在 `engine.ts`（5 处）、`renderer.ts`、`backdrops.ts`（2 处）和 `panes.tsx`，加一个新风格就要逐处检查。节奏替换时机也因此只对导演有效：Folia 风格换上新读取时没有模糊转场可等，只能在画面上直接叠化。
3. **第一帧在显示帧里创建。** Folia 的舞台、纹理和 WebGL 上下文在第一次 `draw` 时才建（`engineFor` 在绘制路径里懒创建），商籁还要等图标纹理加载完才开始画。alpha.9 的逐帧采样里，新内容出现后的第一帧常卡 110–310 毫秒。
4. **下一首的场景在换歌之后才开始建。** `visual.ts` 在换歌后才 `Session.open`，期间靠保留上一首的画面撑着（最多 4 秒）。播放协调器其实早已为无缝播放预读了下一首的音频，视觉却没有跟上。

## 2. 接口

一个**视觉世界**（`VisualWorld`）是一种风格的实现，登记一次；它为每首歌生成一个**世界实例**（`WorldInstance`）。Session 不再拥有“导演的规划”，而是拥有所有世界共用的歌曲数据，加上一个世界实例。

```ts
/** 所有世界共用的、一首歌的输入（Session 已有，只是不再经过导演） */
interface WorldSong {
  seed: string;               // 歌曲身份（Folia 用它做构图种子）
  doc: LyricDoc;              // 歌词模型：分词、逐字时间、和声、翻译
  map: RhythmMap; sig: Signals; // 节奏图与衍生信号
  look: Look;                 // 外观：配色、字体、封面取色、背景
  titles: SongInfo;
  dur: number; musicEnd: number; endLen: number;
  aspect: number;
}

interface VisualWorld {
  id: string;                         // 'director' | 'sonnet' | 'tempera' | …
  caps: {
    camera: 'director' | 'own';       // 镜头由导演规划，还是世界自己运镜
    swap: 'passage' | 'scene' | 'cut';// 新读取在哪里换上：导演的模糊转场高点、世界自己的段落切换、直接切换
    backdrop: 'shared' | 'own';       // 用 Cadenza 的公共背景，还是自己画
    usesDrums: boolean;               // 读鼓轨（没有时节奏分析可少做一份工作）
    usesWordSegmentation: boolean;    // 用户保存的分词会改变它画的东西
  };
  params: EngineParam[];              // 风格页的设置项（已有）
  /** 启动时或空闲时预先准备：编译着色器、加载图标纹理（对应上游的 prewarm / prewarmWhenIdle） */
  prewarm?(): Promise<void>;
  /** 为一首歌做规划。导演：planSong（在 Worker）；Folia：只做自己的构图，不经过导演 */
  plan(song: WorldSong, signal: AbortSignal): Promise<WorldPlan>;
  /** 由规划建出实例，不在显示帧里 */
  create(plan: WorldPlan, song: WorldSong): WorldInstance;
}

interface WorldInstance {
  /** 离屏准备好第一帧要用的一切（舞台、纹理、GPU 资源、第一段场景），完成后才可显示 */
  prepare(t: number, signal: AbortSignal): Promise<void>;
  readonly ready: boolean;
  draw(g: CanvasRenderingContext2D, frame: WorldFrame): void;
  /** t 之后可以换上新读取的时刻（caps.swap 为 'passage' 或 'scene' 时） */
  nextSwapPoint(t: number): number | null;
  /** 输入变了：能就地吸收的返回 'kept'，否则 'rebuild'（取代 retainWorld 的逐项比较） */
  update(change: { song?: Partial<WorldSong>; tuning?: Record<string, unknown> }): 'kept' | 'rebuild';
  /** 交接动画要的锚点：封面和当前歌词行在场景里的位置（导演从版面取，Folia 从自己的场景取） */
  anchors(t: number): HandoffAnchors | null;
  dispose(): void;
}
```

要点：

- **公共的留在外面。** 时钟、节奏数据、歌词模型、外观、公共背景、屏幕特效、MV、片尾卡和合成都由 Engine 与 Session 负责，世界只管“这首歌的歌词怎么排、怎么动、怎么画”。
- **能力用声明代替 id 判断。** `cameraOwner`、`engineOf` 之类的分支改为读 `caps`；`trySwap` 按 `caps.swap` 和 `nextSwapPoint` 决定替换时机，所以 Folia 风格也能在自己的段落切换处换上新读取，不再直接叠化。
- **命名尽量与上游对应。** 上游 Folia 在 11 月 19 日之后加入了风格登记表（`registry.tsx`、`definition.ts`），其中有 `prewarm`、`prewarmWhenIdle`、`usesWordSegmentation`、`beatEffects`，还有两帧换歌交接（`pixiSongSwap.ts`：先离屏 stage，下一帧 commit）。本接口的 `prewarm`、`usesWordSegmentation`、`prepare` 加切换与它们一一对应，以后移植上游的新风格时，可以照着对照表逐项接上。

## 3. 生命周期

```
登记 → prewarm（启动时只为保存的风格，其余在空闲时）
一首歌：WorldSong 就绪 → world.plan（Worker）→ world.create → instance.prepare（离屏）
        → Engine.show（只接受 ready 的实例；pictured 与等待画面照旧兜底）
        → 新读取：Session 重建 WorldSong 的节奏部分 → instance.update → 'kept' 就地换；'rebuild' 则离屏建新实例，
          在 nextSwapPoint 切换
        → 换歌 / 换风格：旧实例在交接结束后 dispose
```

**下一首预建。** 播放协调器开始预读下一首的音频时，`visual.ts` 以较低优先级为它打开 Session（有缓存的读取就用缓存，没有就带开头读取的等待逻辑），走到 `prepare` 完成为止，但不显示。换歌时，如果预建的就是这首，`Engine.show` 直接接上，画面在音频切换的同一时刻换场；不是这首（队列变了、用户跳到别处）就丢弃。同一时间最多预建一首，并且只在特效歌词或正在播放页开着时预建，以控制内存与 GPU 占用。

## 4. 分步与验收

| 步骤 | 内容 | 怎么验收 |
| --- | --- | --- |
| 4a 接口与登记 | 定义 `VisualWorld` / `WorldInstance`；导演、商籁、凝彩各自实现；Session 改持有 `WorldSong` 加实例；去掉按 id 的能力判断 | 单元测试覆盖登记与能力声明；`tests/folia-compare.cjs` 与上游逐帧对照不退化；Folia 歌曲打开时间减少约一次导演规划（实测给出数字） |
| 4b 离屏准备 | `prepare` 在显示之前完成；`prewarm` 在启动与空闲时运行 | 逐帧采样新场景出现前后的长帧（现在 110–310 毫秒）；商籁首次绘制不再有空白帧 |
| 4c 下一首预建 | 跟随协调器的预读打开并准备下一首 | 特效歌词开着时自然换歌：新场景与音频切换的时间差（现在约 1–2 秒，目标一帧以内）；跳歌、改队列时预建被丢弃、没有泄漏 |
| 4d 跟进上游 | 把商籁、凝彩、背景同步到上游最新版本（`upstream.json` 现在钉在 11 月 19 日的 `6ee9404`，之后上游又有约 470 个提交）；更新映射表 | `scripts/folia-sync.mjs` 无失败；对照脚本截图一致 |

每一步都单独打一个测试版本给用户试用。4a 是基础，后面三步依赖它；4b、4c 之间互不依赖。

## 5. 风险与边界

- **交接动画。** 正在播放页飞进特效歌词时，封面与歌词行的落点现在取自导演的版面。Folia 世界需要通过 `anchors` 给出自己的落点；给不出时退回淡入，不会飞到错的位置。
- **工坊与导出。** 它们也使用 Session 和导演规划，接口改动要让离线渲染与确定性帧时钟保持不变，G8 的对照测试作为回归。
- **内存与 GPU。** 预建意味着同时有两个实例。上限是一首；精简画质下不预建；预建实例在 30 秒没有用到时释放。
- **上游的新风格**（流光、雾笺、时计等十余种）不在阶段 4 内。接口按能容纳它们来设计，移植放进后续积压。

## 6. 用户已决定的事（2026-12-02，均按建议）

1. **Folia 风格不再生成导演规划。** 这意味着 Folia 风格里不会再出现导演的转场节点，新读取改在世界自己的段落切换处换上。我建议这样做，因为导演为 Folia 规划的内容本来就不会画出来。
2. **下一首预建默认开启**，但只在特效歌词或正在播放页开着时进行，精简画质下关闭。另一种选择是放进设置里做开关。我建议默认开启、不加开关，因为它没有画面上的副作用，代价只是一首歌的内存。
3. **4d 只同步现有的商籁、凝彩和背景**，不在本阶段移植上游的新风格。

## 7. 4a 的实现

- **登记表**：`src/render/worlds.ts`。`VisualWorld` 目前只带用得到的能力：`layout`（`director` 或 `own`：谁排版、运镜）和 `swap`（`passage`：导演的模糊转场高点；`line`：下一句开始时）。第 2 节草图里的其余字段（`prewarm`、`usesDrums`、`usesWordSegmentation` 等）等到有地方读它们时再加，不预先放空字段。`worldOf(style)`、`layoutOf(style)` 取代了原来的 `cameraOwner`；引擎、渲染器、背景、特效登记表和风格页都改读能力声明，`effectSupported` 的第二个参数改为 `'director' | 'own'`。
- **Folia 不再经过导演**：`director/plan.ts` 的 `stagePlan` 给出各世界共用的计划：歌词模型、画面尺寸、时长、标题、屏幕特效的触发点（闪光、碎玻璃、色散、故障、光环，与导演规划出的完全相同，单元测试逐项对照），没有排版、镜头、段落和字形纹样。它在页面上直接算，长歌约 5 毫秒。`Session.planOf` 按 `layoutOf(style)` 选择导演或 `stagePlan`。
- **歌曲自己的选择先于规划**：`Session.open` 先读歌词、建节奏图但不规划（`build(signal, false)`），再套上推荐的动态风格和这首歌自己的选择（`choose`，即 `applySongChoices`），最后只规划一次。之前选择是在场景建好之后才套上的，所以选了商籁的歌每次打开都要先跑一遍导演规划再扔掉，导演风格的歌也常常多规划一两次。实测同一首 4 分钟歌：导演风格的规划约 930 毫秒，商籁现在 0.8–2.5 毫秒。
- **运行时按内容共享**：Folia 运行时不再挂在某一份 `ScenePlan` 上，而是按它画的内容（风格、歌曲种子、时长、专辑名、按该风格读取的歌词行）登记，画同样内容的计划共用一个运行时，最后一份计划退下时才释放。新读取只改变节奏时，计划换了，运行时照旧（`retainWorld`、`drawsSame`）。
- **新读取的替换时机**：`swap: 'line'` 的世界，新读取不改变画面上的歌词时立即换上，画面上看不出来，只有跟着节拍动的部分改用新读取；改变了歌词（例如按分离出的人声重新断句）时，在下一句开始处用 0.9 秒叠化换上。
- **还没做的（4b 起）**：`WorldInstance` 的离屏 `prepare`、`nextSwapPoint`、`anchors` 以及由 Session 持有实例，留到 4b 与离屏准备一起做；在那之前 Folia 运行时仍在第一次绘制时创建。
