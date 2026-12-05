# 节奏（`src/rhythm`）

节奏分析提供时间轴上的拍点、段落、重音和其他特征。导演、特效、正在播放页、专辑节奏环、Folia 和空间需要这些特征时读取 `RhythmMap`。当前播放位置来自音频输出，界面交互使用界面时钟。总览在 `docs/ARCHITECTURE.md`。

G7 在原内容缓存中记录已取得的实际质量，模型恢复后补全现有结果。比较缓存前先读取旧行的已验证分析，避免把缺少质量字段的完整结果重新分析。Folia 直接读取 DSP 发布的事件或神经网络的拍点、重音与 trackScale，鼓轨失败保留已完成的部分。详见 [G7](../records/G7.md#g6-修缮)。

## 接口

```ts
analyze(pcm: Float32Array[], sampleRate: number, opts?): RhythmAnalysis   // 在 Worker 中执行
class RhythmMap {
  constructor(a: RhythmAnalysis, audioStart: number)  // 文件时间 → 歌曲时间
  beatAt(t): BeatPos                        // { bt 连续拍号, phase 拍内相位, inBar 小节内第几拍, … }
  timeOf(bt), beatLen(t), snap(t, tol, div) // 拍号 ↔ 时间、对齐格线
  grid(t0, t1, div): number[]               // 拍、半拍、三连音…
  eventsIn(t0, t1, minTier?), eventNear(t, tol?, minTier?), accentAt(t)
  select(opts): RhythmEvent[]               // 依灵敏度选事件（闪光/冲击/碎玻璃共用）
  level(t), loud(t), spec(t), sounding(t), section(t), build(t)
}
interface RhythmEvent { t; s /* 感知强度，约 0..3 */; tier: 0|1|2 /* 轻/中重/重 */; band: 'low'|'mid'|'high'|'broad';
                        pos: number /* 小节内位置（拍） */; off: boolean /* 反拍 */; push?: number /* 抢拍：所属的拍 */ }
accentClock(map, t): number                 // 漂浮物共用的时间：重拍时减速、悬停再恢复（羽毛、花瓣、光点…）
```
`accentClock` 从给定的歌曲时间计算按节奏变速的动画进度，预览与导出使用同一张表。需要重音变速的漂浮效果使用这一映射。固定时长的动效直接使用所属时间域。
算法（实现在 `src/rhythm/analyze.ts` 与 `src/rhythm/dsp.ts`）：多频带对数频谱通量 → 自适应阈值取峰（抛物线内插的精确时间）→ 节奏图（tempogram）+ 感知先验估速 → 动态规划拍点追踪 → 小节/拍号/乐句 → 每个起音的**感知显著度**（音量、频带、相对于同位置的意外度、节拍位置）分三层 → 切分/弱起标记 → 自相似新颖度切段落、能量、渐强与爆点。
一拍内可以有多个不同强度的事件；最小间隔取感知融合门槛（约 70 ms）。

### 两个引擎，一个接口

拍点可以由两个引擎找出，但输出永远是同一份 `RhythmAnalysis`。下游所有模块（`RhythmMap`、`Signals`、Director、特效）只读这份数据，不必知道是哪个引擎做的。

- **神经网络引擎**（`src/rhythm/neural`，移植自 [Folia](https://github.com/chthollyphile/folia-major)，见 `NOTICE.md`）：
  - **拍点与强拍**：Beat This! 在 WebGPU 上推理，以 30 秒为一块，不用 DBN，直接取 logit 峰值。
  - **每拍重音**：包括「感受到的拍」（6/8 拍或被数成两倍速的慢歌会换算回来）、HPSS 律动门槛，以及模型拿不准的段落。
  - **鼓点**：HTDemucs 分出鼓声后，分底鼓、军鼓、钹三类找出鼓点；没有鼓的歌不给鼓点。
  - **执行方式**：在自己的 Worker 中执行，独占一个 GPU device，以 `auto` 切片提交，不抢歌词绘制的帧。
  - **本机加速**（桌面版，2.11）：两个网络改由 ONNX Runtime 在独立的 utility process 执行（`electron/infer.cjs`；Windows 用 DirectML，macOS 用 Core ML，其他或失败时用 CPU）。只换「跑网络」这一步：梅尔频谱、30 秒窗口（补到 1500 帧）、HTDemucs 分段、峰值选取、鼓点与人声判读都还在 Worker 里，Worker 以 RPC（`{rpc, op, args}`）经页面的 `NativeRuntime`（`src/app/engineConfig.ts` → `window.cadenzaInfer` → `infer:run`）调用主行程（`electron/inferHost.cjs`），一次一个请求，闲置两分钟后结束该行程。HTDemucs 分段长度用 ONNX 导出版的 343980 样本。
  - **HTDemucs 在 DirectML 上**（4.0.0-alpha.9）：原图有两个问题。一是末尾的反短时傅里叶变换（`real_istft`，两个 2049 通道、4096 抽头的 ConvTranspose，外加约两万个计算窗口平方和的节点）在 8 GB 笔记本 RTX 3070 Ti 上显存不足（8007000E）；二是 DirectML 的图融合把时域分支算错，误差上千，而且不报错，所以显存够的机器上以前分出的鼓轨也可能是错的。现在第一次用时从下载的模型生成一份截断图 `cache/htdemucs-split.onnx`（`electron/onnx-outputs.cjs`：只改图的输出，并剪掉用不到的节点和权重），输出频域分支的频谱 `/Pad_2_output_0` 和时域分支 `/Add_4_output_0`；会话关掉图融合（`ep.dml.disable_graph_fusion`），逆变换在推理进程里用 FFT 完成（`electron/htdemucs-istft.cjs`，只算鼓和人声两轨，与原图整网输出相差约 4e-5，即原图 fp16 的 DFT 核本身的量化误差）。每段约 0.3 秒，CPU 上 2.5–5 秒。每台设备第一次分出的那段与 CPU 对照一次，相差超过最大值的千分之一就判为不可用，写下 `*.unusable` 改用 CPU（最多 4 个线程），通过则写下 `*.checked`；GPU 报错时同样转 CPU。两种标记的文件名带 ORT 版本，换了执行环境就重新试 GPU。Beat This! 在同一设备上融合与否结果一致（误差约 2e-5），保持原样。
  - **本机模型**（4.0.0 阶段 7 起随安装包附带）：`beat_this.onnx`、`htdemucs.onnx`，约 356 MB，清单在 `electron/native-models.json`（各自钉选上游 revision 与 SHA-256）。打包前 `scripts/models.mjs`（`npm run fetch:models`）把它们下载并校验到 `models/native`，electron-builder 放进 `resources/models/native`；开发检出用同一个目录。`inferHost.cjs` 先找用户目录 `userData/models/native`（下载过、校验过的，修复后的副本也在这里），再找随附的那份；测试可用 `CADENZA_NATIVE_MODELS` 只指定一个目录。随附的缺了或坏了，启动 20 秒后自动下载到用户目录（先写 `.part`、校验 SHA-256 再改名）；下载进度、失败原因和重试按钮在主页的后台活动里，测试用的隔离用户目录不自动下载。优化后的图和设备标记写在用户目录的 `cache/`（依执行提供者与 ORT 版本分档），之后以 `graphOptimizationLevel: 'disabled'` 直接打开，加载从数十秒降到不到一秒。
  - **没有选项**（4.0.0 阶段 7 的设置审计）：读取方式、本机还是浏览器 GPU、推理设备、要不要分鼓都不再给用户选，固定为最好的状态：本机模型在优先的 GPU 上跑，GPU 不行转 CPU；没有模型或平台没有对应的二进位档时回到 WebGPU 核心（`neuralStatus()` 的 `native` 标记决定 Worker 走哪条路）。缓存的读数仍以原来最好那一档的名字 `auto-drums-auto-auto` 存放，所以默认设置下读过的歌不必重读。
- **内置引擎**（`analyze.ts` 第 3–5 步）：没有 WebGPU 也没有模型档时使用；每首新歌也先用它读出一份基础读数，再由神经网络升级。测试可以在隔离的用户目录里把内部设置 `rhythmEngine` 设为 `dsp`，只用内置引擎（快、每次结果一样）；这个设置不出现在任何页面上，普通用户目录里旧的值在读入时丢弃。
- **接合点**：`analyzeInBackground` 先取得神经网络的读数（`NeuralRhythm`），再交给 `analyze()`：
  - 第 3–5 步改用它的拍点和逐小节强拍（`bars`）；
  - 第 6 步以鼓点为事件，其他乐器的起音保留在旁边；没有律动的小节不出重拍；
  - 每拍重音写入 `accents`，`Signals.grooveHits` 直接使用。
  - 第 1、2、7 步两个引擎完全相同。结果带 `engine` 和 `beatEvidence` 字段，版本为 4。
- **模型档**：`beat_this-wgsl.bin` 和 `htdemucs-wgsl.bin` 都是 MIT 授权，不进 git。`scripts/models.mjs` 按 `src/rhythm/neural/models.json` 的 SHA-256 下载并校验，打包进 `resources/models`，再由主行程以 `cadenza://model/` 提供（只提供这两个文件）。

**开头读取**（4.0.0-alpha.8）：播放一首没读过的歌时，分析 Worker 读完开头 30 秒（`OPENING_SECONDS`）就先用内置分析给出一份读取（`AnalysisFeatures.reading()`），页面用 `extendHead` 按它最后一段拍子的周期与相位延伸到整首，标成 partial、从不写入缓存。场景带着它出现，所以开头就有拍点，拖到哪里都有（延伸出的）拍点。完整读取到达后，`Session.stage` 按质量排序（无 < 开头延伸 < 内置 < 神经网络 < 神经网络带鼓轨）决定是否替换。

**带鼓点的开头读取**（4.0.0-alpha.9）：神经网络模式下，前两个 30 秒窗口读完（`EARLY_WINDOWS`，覆盖开头 54 秒，本机 GPU 上约 9–11 秒）时，Worker 用这两个窗口合并出的神经网络读取（`NeuralWindows.sofar()`，拍点、鼓点、人声）再给一份开头读取（`AnalysisFeatures.reading({ neural, seconds })`，截在 54 秒），页面同样用 `extendHead` 延伸到全曲。开头延伸的读取之间按同样的顺序排（内置 < 神经网络 < 带鼓轨），都低于任何完整读取，所以它会换掉内置的开头读取，之后再被完整读取换掉。只交这一次，因为每份读取都要重新规划一次场景。自动模式第一次播放走内置分析，不经过这一步。

**衍生信号**（`Signals`）由事件流以解析式脉冲响应叠加得到，**决定性**（导出与预览一致）：
- `pulse(t)`：快速起音、指数衰减的脉冲（背景呼吸、光环、频谱）；
- `cone(t)`：二阶阻尼弹簧（低音扬声器纸盆），重拍推出、带一次微小回弹；镜头的「弹动」只读它；
- `energy(t)`、`sounding(t)`：平滑能量与「是否真的有音乐在响」。

**完整性校验**（`rhythm/validate.ts` 的 `checkAnalysis(a, duration?)`）：一份分析只有通过校验才会被存下或使用——版本、拍点递增且覆盖全曲、速度与拍距一致（容许 6%，含 ½、2、⅓、3、⅔、1.5 倍的读法）、事件与小节在范围内。自动模式可在模型不可用时使用内置引擎。神经网络的一个 30 秒窗口读不出来（工作者丢失、超时）时再读一次，仍不行才放弃整首。失败分两类：当下的失败（神经网络没有及时回应、设备或工作者丢失、显存不足）30 分钟后自动再试；歌曲本身的失败（没有声音、超出预算、校验不过）等待内容、设置或算法版本变化。后台任务面板有失败项目时出现「重试失败的项目」，清除这些失败并带着重试指纹的标志扫描一次。缓存里尚未校验过的分析，在背景队列清空后逐一检查，坏的退回重新分析。

**流式分析**：本地曲库走 G6 的 PCM 分块输入、单任务队列和内容缓存。播放与歌词先到，等待期间没有猜测的拍点。完整结果经校验后由 `Session.stage()` 接入当前会话，现有引擎负责视觉修订的交接。工坊或有声导出仍可显式请求离线 PCM。 [G6 输入与生命周期](../records/G6.md)

**数据与音频的绑定**：缓存使用 G5 验证的 `AudioContentId`、实际分析配置和独立的数据版本。内容 SHA-256 与曲库条目身份独立。标签、封面或歌词变化时，只要重新验证得到相同内容即可复用分析。 [内容身份与修订](../IDENTITY.md)
