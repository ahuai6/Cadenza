# 安卓版方案

4.0.0 发布后移植安卓版，之后 Windows 与安卓双线开发（用户 2026-12-04 决定）。技术路线发布后单独请用户过目（`HANDOVER.md` 阶段表「4.0.0 之后」）。本文是这份方案：已经决定的事、现有代码能带走多少、路线、要先在真手机上验证的事，以及用户 2026-12-06 对七个问题的决定。

## 一、已经决定的事

- 安卓版要有：桌面歌词（标准悬浮窗，厂商的岛上歌词与背屏暂不做）、节奏识别、接入安卓原生通路的 Hi-Fi（2026-12-05，待复核清单第 27 条）。只有窗口按钮和在文件夹中显示是桌面专有。
- 界面层只经 `src/app/bridge.ts` 使用宿主能力，宿主能给什么写在 `electron/ipc.contract.cjs`。安卓另写一个宿主，实现同一份契约，界面层不改（`ARCHITECTURE.md`「平台边界」）。
- 整帧 GPU 合成是两个平台共用的第一项，放在 4.0.0 之后；动工前先在真手机上测一次，按实际开销排顺序（`DIRECTION.md`）。用户 2026-12-06 确认：合成层不进 4.0.0，先发布，再开始安卓的准备。
- 严格遵守平台授权与 DRM；在线来源只播账号权限内的版本，这一条在安卓上不变。

## 二、现有代码能带走多少

| 部分 | 规模 | 安卓上 |
| --- | --- | --- |
| 界面与逻辑（`src/`：React、播放协调器、节奏、歌词、导演、渲染、Session） | 主体 | 原样运行在系统 WebView 里。协调器只依赖 `Output` 接口，渲染用 WebGL2 与 Canvas2D |
| 宿主契约 | 7 个全局、119 个方法 | 安卓宿主逐项实现：`cadenzaLib` 53、`cadenzaOnline` 22、`cadenzaDesktop` 21（其中 3 个桌面专有）、`cadenzaLyricAI` 10、`cadenzaInfer` 5、`cadenzaKept` 4、`cadenzaAudio` 4 |
| 主进程（`electron/*.cjs`） | 约 14,500 行 | 大部分是纯 Node：曲库、在线来源、歌词服务、标签读写（`node-taglib-sharp` 是纯 JS）。直接用到 Electron 的只有 8 个文件，`library.cjs` 只用了对话框、图片缩放、回收站、协议处理和 `getPath` |
| 高保真输出（`native/cadenza-audio`，Rust + WASAPI） | — | 不能带走，安卓上改用 AudioTrack 与 USB 首选混音属性 |
| 本机推理（`onnxruntime-node` + DirectML） | — | 不能带走，改用 ONNX Runtime 的安卓版 |
| 节奏模型 | beat_this 191 MB、htdemucs 166 MB | 体积要重新考虑，见第五节 |
| 字体 | 136 MB | 同上 |

## 三、路线

**宿主：原生安卓外壳（Kotlin）承载系统 WebView，跑同一套界面逻辑。** 不用 React Native 或 Flutter 重写界面，那等于再做一遍 4.0.0。Capacitor 能省一些桥接样板，但我们本来就要按自己的契约写宿主，也要自己管播放服务与悬浮窗，它带来的主要是一层依赖。所以直接写外壳（用户已定）；外壳里的桥接按契约生成，和桌面的 `npm run gen:ipc` 同一个思路。

**手机排版：经典界面的手机形态（用户 2026-12-07 定）。** 用户要求排版为手机重新设计（第五节第 8 条），所以不把经典界面硬缩到竖屏。起初打算另做第三种界面，读过代码后改了：手机横屏的曲库与播放页本来就是经典版式，经典界面已经按窗口宽度和竖屏有成套的排版，转屏的「展开、合上」也只有同一套页面才演得出来。所以手机排版是经典界面（`views/`）的一种形态：安卓上界面的根节点标出手机形态和方向，竖屏一套版式，横屏沿用经典版式并补上转屏演出。功能、指令登记表、设置纲要和共用组件照旧只定义一次。版式见 `docs/design/phone.md`。

**主进程逻辑：两条路，先验证 A（用户已定）。**

- A：用 nodejs-mobile 在应用里跑一份 Node，把曲库、在线来源、歌词服务这些纯 Node 代码原样带过去，只替换那几处 Electron 调用。好处是这一万多行不必重写，两个平台的曲库与在线行为天然一致。风险：nodejs-mobile 目前能找到的最新发布跟的是 Node 18（18.20.4），Node 22 的更新还在进行中，需要确认它的维护状态；原生模块（`onnxruntime-node`）不能用，推理要另走。
- B：用 Kotlin 重写这些服务。没有额外运行时，但工作量大，而且以后每改一处要改两遍。

**播放：标准输出放在宿主里，不放在 WebView 里。** 手机上播放要在后台、锁屏、通知栏和蓝牙耳机按键下都能继续，WebView 在应用退到后台时的音频行为不可靠（这一点还要实测）。推荐用 Media3（ExoPlayer + MediaSessionService）做标准输出，页面经 `Output` 接口拿播放时钟，画面照旧跟着它走；歌与歌之间无缝由 Media3 的播放列表负责。

**Hi-Fi：AudioTrack + Android 14 的 USB 首选混音属性。** 先 `getSupportedMixerAttributes` 看这只 USB DAC 支持什么，再选 `BIT_PERFECT` 用 `setPreferredMixerAttributes` 设置。比特完美在 Android 14 上是可选的，只有 AIDL 音频 HAL 支持，而且只对 USB 设备生效；做不到时在 `AudioApi.state` 里说明，和契约约定的一样。

**节奏识别：宿主里跑 ONNX Runtime 安卓版**（加速后端按机型试），跑不动时页面的 WebGPU 核心接替，再退回信号分析。WebView 里的 WebGPU：Chrome 121 起在 Android 12 及以上、Adreno 与 Mali 显卡上默认开启，较旧的设备要靠兼容模式（列在 Chrome 146），所以不能假设每台手机都有。分离鼓轨现在只为正在用凝彩「鼓点墨迹」的那首歌做，这在手机上更重要。

**桌面歌词：标准悬浮窗**（用户授予「显示在其他应用上层」），数据就是现有的 `deskFeed`，不另起格式。

**文件：** 音乐在共享存储里。安卓 11 起，取得 `READ_MEDIA_AUDIO` 后可以用文件路径直接读媒体库里的音频，这正好让 Node 的 `fs` 能用；写回标签要经 MediaStore 请求用户同意，具体能做到哪一步要实测。导出视频写到用户选的位置（存储访问框架），契约里「导出的路径」本来就允许是宿主自己的句柄。

**在线来源：** 酷狗的身份验证窗口（现在是 `BrowserWindow`）改成一个应用内的 WebView 页面；凭据保险箱（现在是 `safeStorage`）改用 Android Keystore。

## 四、先在真手机上验证的事

动工之前，用一台真手机做下面几项，按结果再排顺序。这些都是测量，不改产品代码。

1. 能力探针页：在 WebView 里检查 WebGL2、WebGPU、WebCodecs、AudioWorklet、字体加载与内存上限。
2. 渲染：现有的帧探针在手机上跑一遍，量各风格的帧时间；这同时是整帧 GPU 合成的「先测一次」。
3. 后台播放：WebView 里的 Web Audio 退到后台、锁屏后还能不能播，作为「标准输出放宿主」的依据。
4. nodejs-mobile：在手机上跑曲库扫描，量一千首歌的扫描时间和内存。
5. 文件路径直读：取得音频权限后，Node 能不能直接读共享存储里的音乐文件。
6. 推理：beat_this 在手机上读一首 4 分钟的歌要多久，耗电和发热如何。
7. USB DAC：手头的 DAC 在这台手机上能不能拿到 `BIT_PERFECT`。

探针应用在 `android/probe`（2026-12-06 搭好，构建与用法见 `android/README.md`）：第 1、3、4、5、7 项已在里面，另外报告手机的内存页大小；第 2 项和第 6 项要把界面和模型装进来，放在探针的下一版。

### 测试机上的结果（2026-12-06）

测试机：vivo V2352A，骁龙 SM8635（Adreno 735），16 GB 内存，Android 16，系统 WebView 138.0.7204.179，内存页 4 KB。

- **第 1 项，WebView 能力**：WebGL2、WebGPU（adreno-7xx，带 `subgroups`、`timestamp-query`、`float32-filterable`）、WebCodecs（H.264 1080p 与 4K、HEVC 1080p、AAC 都支持）、AudioWorklet、模块 worker、OffscreenCanvas 都有。JS 堆上限约 1.1 GB。**WebGL2 的最大纹理只有 4096**（桌面上通常是 16384；WebGPU 那边是 16384）：凡是宽或高超过 4096 的纹理或画布在手机上要分块或降尺寸，包括 4K 导出与大字形图集，移植渲染时逐处检查。WebGPU 单个存储缓冲上限约 134 MB，跑节奏模型时注意权重的切分。
- **内存页**：4 KB，nodejs-mobile 发布包的 `libnode.so` 可以直接加载。
- **第 3 项，后台播放**：页面里的 Web Audio 在应用退到桌面 60 秒、熄屏 304 秒时都没有停：每秒的计时一次不少，音频时钟走了 59 秒与 303 秒，最长间隔 1.02 秒。没有用前台服务。所以 WebView 自己能在后台出声，至少在这台手机、这段时长内是这样；标准输出仍放在宿主里（Media3），因为锁屏与通知栏的播放控制、耳机按键、更长时间与其他厂商的后台限制都要靠媒体会话与前台服务，这一项不变，只是不再是“WebView 不能后台播放”所逼。
- **第 4、5 项，Node 与文件**：nodejs-mobile 18.20.4 在手机上启动正常，全局 `fetch`、加密、压缩、worker 线程都能用；只有音频权限时，Node 的 `fs` 能直接读共享存储里的音乐文件。用项目自己的假曲库（2000 首、212 个文件夹）实测：Node 遍历文件夹约 4.5–5.4 秒，打开并读取每首歌的开头约 10–11 毫秒一首，2000 首共约 21 秒；同一台手机上用 Java 做一样的事，遍历 9.7 秒、每首 10.8 毫秒。**慢在系统的文件层（共享存储经 FUSE），与 Node 无关**。照这个速度，一万首歌第一次读标签要近两分钟。所以曲库在安卓上先从系统媒体库（MediaStore）取歌曲清单与基本信息（一次查询几十毫秒），让音乐库马上可用；完整的标签、歌词与封面由 Node 在后台逐首补读，之后只读改过的文件。这改的是宿主怎样喂 `library.cjs` 歌曲清单，不推翻 nodejs-mobile 路线。（`adb push` 推上去的文件不会立即进媒体库，这次 MediaStore 只查到 230 行，查询本身 59 毫秒。）
- **第 7 项，USB DAC**：DAC 是 DTC 480，系统识别为 USB 耳机（类型 22），报告 48–384 kHz 七档采样率、16/24/32 位整数与浮点。`getSupportedMixerAttributes` 给出 21 种组合（16/24/32 位 × 48、88.2、96、176.4、192、352.8、384 kHz），**全部是 `default`，没有 `bit-perfect`**：这台手机的音频 HAL 不提供比特完美通路。系统的清单里也没有 44.1 kHz。所以这台手机上 Hi-Fi 能做到的是：用 `setPreferredMixerAttributes` 让混音器跑在歌曲自己的位深和采样率上，不再被统一重采样到 48 kHz，但音量和系统处理仍在路上，不算比特完美；44.1 kHz 的歌（多数 CD 音源）还要再查实际会被送成哪一档。`AudioApi.state` 照契约如实说明这一点。要在不支持的手机上也做到比特完美，只剩在应用里自己驱动 USB 音频设备（经 Android 的 USB 主机接口，绕开系统音频 HAL），工作量大，放到 Hi-Fi 阶段再请用户决定。
- **第 2 项，各主题的帧时间**（探针第二版：渲染测试页 `dist-harness` 连同应用的字体装进 APK，横屏，每个主题从 12 秒处播 3 秒稳定后量 6 秒）：WebView 只跑在 60 Hz（显示帧间隔 16.5 毫秒），没有用上手机的高刷新率，宿主要自己向窗口请求高刷新率。把画面固定在引擎的最高分辨率（2 倍 CSS 像素封顶，这台手机横屏是 1600×720；屏幕本身是 2800×1260）：九个主题里八个稳定 60 帧，页面每帧的绘制时间 3.8–6.7 毫秒；**只有 groove（哥特外观）掉帧**，约 51 帧，6 秒里 44 帧超时，最长 82.9 毫秒，而页面自己每帧只用 7 毫秒，慢在显卡，这是整帧 GPU 合成要先看的一处。用引擎默认的自动分辨率时，开头几秒的准备让它一路降到最低档（多数主题 1 倍 CSS 像素，Folia 主题 0.7 倍，也就是 800×360 与 560×252），之后要连续 12 秒以上都很快才回升，所以手机上默认看到的画面明显偏糊：自动分辨率的降档条件要排除开场的准备，或者在手机上从较高的下限开始，移植时修。
- **第 6 项，节奏模型**（ONNX Runtime Android 1.31.1，与桌面同版，4 个线程，输入照 `electron/infer.cjs` 的形状）：Beat This! 在 CPU 上每个 1500 帧窗口 1.63 秒，一首 4 分钟的歌 9 个窗口约 15 秒，可以接受；XNNPACK 反而更慢（2.29 秒一窗）；NNAPI 跑不了这张图（不支持输出大小为 0 的算子）。HTDemucs 在 CPU 上每段（7.8 秒音频）4.69 秒，一首 4 分钟的歌 41 段约 192 秒，接近实时；XNNPACK 9.2 秒一段，NNAPI 38 秒一段。全程电池从 30.8 °C 升到 34.8 °C，系统热状态一直是 0（无）。所以手机上节奏识别用 CPU；分离鼓轨只为正在用凝彩「鼓点墨迹」的那首歌做（4.0.0 已是这样），在手机上要三分钟左右才有鼓点。要快很多只能用骁龙的 NPU（ONNX Runtime 的 QNN 执行器，另一个包），或者试页面自己的 WebGPU 核心，留到实现节奏时再测。
- **意外的一次**：第一次以最高分辨率测时，探针在前台被系统结束，日志写的是 `full kill by itgsa`（用户请求、停止应用，进程占 320 MB，不是崩溃也不是内存不足）；同样的测试重跑一次没有再发生。原因没有查清，正式版要留意 vivo 系统在前台结束重负载应用的情况。



## 五、用户的决定（2026-12-06）

1. 宿主：原生外壳（Kotlin）加系统 WebView。
2. 主进程逻辑：先验证用 nodejs-mobile 原样带走；验证不过再讨论改用 Kotlin。
3. 最低版本：Android 12（API 31）。Hi-Fi 的比特完美需要 Android 14，低于 14 的机器只有标准输出。
4. 测试机：一台高于 Android 14、性能中等、带 USB DAC 的手机。第四节七项都在这台上测。
5. 节奏模型（约 360 MB）与字体（136 MB）打包在安装包里：网络环境容易受限，不靠首次下载。安装包因此会在 600 MB 上下，第四节第 4、6 项顺带量安装后的占用。
6. 目前只出 APK，不上应用商店。
7. 空间界面要做。先做一套横屏触控，移动视角照「沉浸模式」：桌面上沉浸模式锁住指针，准星固定在画面中央，鼠标一动就转视角，点击使用准星对着的东西（`space/world.ts`，`spaceImmersive`）。手机上对应为：左半屏一个虚拟摇杆走动，右半屏拖动转视角，点按使用准星对着的东西；场景里的面板照旧，按钮按触控尺寸放大。具体交互随第一版界面再定。
8. 正式宿主以正式可用的版本为目标，最终与 Windows 版功能一样完整；但界面排版要为手机重新设计，比如竖屏的排版、转成横屏时的过渡动画（2026-12-06）。

## 六、仓库与环境

- 安卓工程放在同一个仓库的 `android/` 下（Gradle），界面仍由 Vite 构建，打包时拷进 APK 的资源。
- 工具链已装好（2026-12-06，用户批准下载）：GraalVM JDK 21、Android SDK 命令行工具与 platform-tools、Android 36 平台、build-tools 36.0.0、NDK r28c、CMake 3.22.1，以及 nodejs-mobile v18.20.4 的安卓预编译包。位置与注意事项见 `MAINTENANCE.md`「Windows 本机」。构建与测试仍全部在本机，和 4.0.0 一样。
- nodejs-mobile 的现状（2026-12-06 查）：最新发布仍是 v18.20.4（2024-10），仓库仍有提交；「16 KB 页修复」的发布请求已合上但没有出新的发布包，升级到 Node 24 的请求还开着。发布包的 `libnode.so` 按 4 KB 页对齐（实测 LOAD 段对齐 0x1000），测试机若是 16 KB 页（`adb shell getconf PAGE_SIZE`）就要自己用修复后的源码编译。Node 18 已停止上游维护，这是 A 路线要在第四节第 4 项一起评估的风险。
- 契约测试（`tests/unit/ipc-contract.test.ts`）扩展到安卓宿主：每个非桌面专有的方法在安卓宿主里都要有实现。

## 七、正式宿主的进展

**第一阶段（2026-12-07 起）：外壳、契约桥接、曲库与播放的通路。** 结构：

- **应用（`android/app`，Kotlin）**：一个 `Activity` 承载系统 WebView，界面（`dist-app`）从应用自己的 https 来源（`WebViewAssetLoader`）载入，所以页面一打开就能画，不等 Node。页面脚本运行之前，先放上传输层（`assets/host/transport.js`）和由契约生成的桥接（`assets/host/bridge.js`，`npm run gen:ipc`）；页面的请求经 `addWebMessageListener` 交给应用，限定在应用自己的来源。
- **Node（`android/host`，打包成一个文件）**：`main.cjs` 用两个平台共用的 `electron/host-core.cjs` 跑曲库、设置、在线来源与 AI 翻译；`require('electron')` 指向宿主自己的替身（`electron.cjs`：`ipcMain`、路径、系统选择器等）。Node 18 下打包（rolldown，目标 node18），在电脑上用假的应用端跑通了握手、设置、加文件夹、扫描 2000 首自制的测试曲与带范围的音频请求。
- **两者之间**：应用在本机回环地址上监听，Node 带着应用给的随机密钥连上来，一行一个 JSON 帧（`channel.cjs`）。页面的帧原样转发；Node 要应用做的事（选文件夹、解码图片、打开网址）走同一条线。
- **媒体文件**：页面向同源的 `/cadenza/<kind>/…` 要封面和音频，应用拦截后转给 Node 的回环媒体服务（同样要密钥），由桌面同一个 `cadenza://` 处理程序回答，范围请求照旧；节奏模型直接从 APK 读。同源让音频图和 GPU 纹理不受跨域限制。
- **凭据**：在线来源与 AI 翻译的凭据库用一把随机密钥加密，这把密钥由 Android Keystore 里不可导出的密钥包住，启动时交给 Node。

**标准输出在应用里（Media3，2026-12-07 起）。** 歌由应用的 ExoPlayer 播放（`NativePlayer.kt`），页面经 `cadenzaPlayer`（应用直接给页面的消息通道，不经 Node）发命令：打开、在后面接上下一首（Media3 的播放列表负责无缝）、播放、暂停、跳转、停止、音量；应用回报位置（页面在屏幕上时每 50 毫秒，不在时每秒）、电平和事件（可以播放、下一首已接上、结束、出错）。页面这边是 `src/app/playback/native-out.ts`，和桌面的 Hi-Fi 输出一样接在协调器的 `Output` 接口上，队列和播放状态仍只在页面。

- **系统的媒体控制**（通知栏、锁屏、耳机与车机按键）由 `PlaybackService`（Media3 的 `MediaSessionService`）提供，播放时自动成为前台服务。这些控制不直接操作播放器，而是转成命令交给页面（`PageCommands`），页面再照常下命令，所以状态只有一份。音频焦点（来电、其他应用出声）和拔耳机由 Media3 处理，它自己暂停或恢复时也告诉页面。
- **页面属于进程，不属于屏幕**（`PageHost.kt`）。从最近任务里划掉应用、系统收回活动时，WebView 不销毁，只从屏幕上取下（上下文换成应用的），歌照常放，系统控制照常有人回应；再打开时接回同一个页面，状态原样。渲染进程崩溃时才重新载入页面，新页面会让播放器放下手里的歌（页面不知道它）。
- **时钟**：模拟器里 ExoPlayer 的位置大约每 250 毫秒才更新一次（只放音频时它的播放循环醒得少），每 50 毫秒的回报多数是重复值。照 Hi-Fi 的时钟（每次回报后最多外推 0.16 秒）走，四帧里有三帧停住。`native-clock.ts` 只把数值变了的回报当作新读数，以它到达的时刻为准，再用一条稳定的时钟去跟：小的偏差在约 300 毫秒里缓和掉，大的一步到位，从不倒退。模拟器实测前后各 1.5 秒与 3 秒、中间跳转一次：停住的帧 0、倒退 0；两首之间自动接续时下一首 6 毫秒内就是「播放中」，中间没有缓冲。
- **音量平衡**：降低走 Media3 的音量（最多到 1）；要提高的安静的歌（桌面最多提高 12 dB），超出 1 的部分交给播放器音频会话上的 `LoudnessEnhancer`（2026-12-07）。它作用在混音之后，跟着听到的歌切换，而不是跟着提前解码的下一首，所以无缝接续时也分得清歌与歌的边界；平衡本身不超出歌曲峰值的余量，增益不会削波。Hi-Fi 这条路页面不送平衡，也不挂这个效果。
- **退回页面播放**：Media3 打不开的文件（格式不支持等）改由页面原来的标准输出（Web Audio）播放。
- **拖动进度后画面来回抽动（真机，2026-12-07）不是 Web Audio 的问题，根因已修好。** 安卓的 `AudioContext.getOutputTimestamp()` 给的 `performanceTime` 常常在未来（模拟器里提前 0–140 毫秒，每 80–100 毫秒更新一次）；原来的 `heard()` 只往前数，于是听到的时间停住、到下次更新又跳一下。现在两个方向都算，再经一条不倒退的稳定时钟（`src/engine/audio.ts`，`tests/unit/audio-clock.test.ts`）。换成 Media3 是为了后台、系统控制和省电，不是为了这个问题。

**导出（2026-12-07）**：手机上没有选位置这一步，视频存到「影片」下的 `Movies/Cadenza`，工坊的项目存到「文档」下的 `Documents/Cadenza`，用页面给的名字，重名时加「 (2)」。和桌面一样，页面只能写到宿主给出的路径，整个文件写完才放到位（`electron/export-file.cjs`）；临时文件写在应用的缓存里，因为共享存储的每个文件夹只收自己那类文件（视频的文件夹不收 `.partial`），写完以排他方式复制过去，不会盖掉期间出现的同名文件。Node 自己写的文件不会进系统的媒体索引，放到位后请应用扫描一次（`MediaScannerConnection`），相册才看得到。模拟器上实测：一首 30 秒的歌导出 720p，用时约 2 分钟，H.264 加 AAC，ffprobe 读得通，媒体索引里有它；模拟器的编码器不接受默认的更高分辨率，页面照常提示改用 720p。

**悬浮窗歌词（2026-12-07）**：就是桌面歌词那一项设置，同名同键。打开时如果还没有「显示在其他应用上层」的权限，应用带用户去系统的那一页（每次打开设置只带一次）。开着、有权限、应用不在眼前时（`NativePlayer.visible` 为假），`DeskOverlay.kt` 加一个系统的悬浮窗（`TYPE_APPLICATION_OVERLAY`），里面是同一个页面的 `#desk`（`ui/DeskLyrics.tsx`），和桌面歌词窗口画的是同一份东西；回到应用就撤掉，应用自己显示歌词。行和时间仍是主页面的 `deskFeed`：主页面发 `desk:feed` 给宿主，宿主转给应用，应用再交给悬浮窗的页面（`assets/host/desk.js` 是它的最小桥，只有设置、状态和这几件事）。悬浮窗的按钮（锁定、放大、缩小、关闭）由应用代页面问宿主的 `desk:op`（`NodeHost.ask`，编号取负数，回答不送回页面），和桌面窗口的按钮一样改设置，宿主再用 `desk:sync` 告诉应用。手指没有悬停，所以没锁定时按钮一直显示，上下拖动可以挪位置（记在应用里）；锁定后触摸穿过歌词（`FLAG_NOT_TOUCHABLE`），只能回设置里解锁，设置的说明在手机上换成这一句（`.help.phone`）。模拟器上实测：离开应用后浮出、跟着歌走，放大、锁定、解锁、关闭都对，关闭后设置变为关、悬浮窗撤掉。很长的一行和桌面一样以省略号收尾，嫌挤可以缩小字号。

**返回（2026-12-07）**：返回手势和返回键先问页面（`PageHost.back` 执行 `window.cadenzaBack()`，即 `actions/boot.ts` 的 `systemBack`）。页面把它当作一次 Esc，开着的菜单和对话框在半路接住它，否则由 `stepBack` 退一步；设置在手机上的某一项登记了自己的一步（`onPageStep`）。页面答「无处可退」时应用才退到后台，不结束。面向 Android 16 的应用不再收到 `onBackPressed`，所以 API 33 起另外登记 `OnBackInvokedCallback`。模拟器上实测：菜单开着时返回只关菜单，设置的某一项退回列表，首页再返回应用退到后台。模拟器上打开播放页时 WebView 的渲染进程仍偶尔崩溃（code 11，见下面模拟器的几件事），应用重新载入页面，真机上没有见过。

**Hi-Fi（2026-12-07，未在真机上验证）**：还是同一个 ExoPlayer，只是送到 USB 音频设备（`exo.setPreferredAudioDevice`），并在每首歌的 AudioTrack 打开之前，用 Android 14 的 `setPreferredMixerAttributes` 把系统混音器设成这首歌的格式（`UsbOutput.kt`）：设备提供与歌曲同采样率、同编码的比特完美通路就用它，否则用这首歌采样率的普通混音（`DEFAULT`），两者都没有就清掉设置、交给系统。播放器打开浮点输出（`setEnableFloatOutput`）：16 位的歌照旧送 16 位，高解析的歌送 32 位浮点；ExoPlayer 写不出 24 位或 32 位整数，所以高解析的歌只有设备接受浮点时才可能比特完美。浮点输出绕过音频处理器，电平改在 `ForwardingAudioSink` 的 `handleBuffer` 里量。页面把它当作「hifi」这条路：歌曲带上设置里的设备，不做音量平衡和结尾淡出（与桌面的 Hi-Fi 一样），每首歌的流得到了什么格式由应用告诉页面（`{e:'format'}`），设置与信息弹层里的 Hi-Fi 状态照桌面显示；USB 设备插上或拔下时应用说一声（`{e:'devices'}`），页面重新读状态。宿主的 `audio:state` 转问应用（`hifi:state`）。设置里只在 Android 14 及以上并插着 USB 音频设备时出现「Hi-Fi 直通」，设备不止一个才有下拉；设备只给普通混音时加一句说明（`s.set.noBitPerfect`）。测试机（DTC 480）只有普通混音，见第四节第 7 项。还要在真机上确认：比特完美与普通混音两种设备下实际送出的格式、44.1 kHz 的歌、播放中拔掉设备（ExoPlayer 会退回扬声器，页面应停下或回到标准输出）。

**系统栏（2026-12-07）**：页面画到状态栏和导航栏下面（`SystemBars.kt`，`setDecorFitsSystemWindows(false)`，两条栏透明）。系统栏的位置按显示时算（`getInsetsIgnoringVisibility`，再与刘海取大），所以隐藏系统栏时页面不动。竖屏时上下两段交给页面，经 `cadenzaScreen` 通道告诉它（`--sa-t`、`--sa-b`，CSS 像素）：顶栏和播放页的栏往下让出状态栏，页脚的位置栏让出手势条。横屏时导航栏和刘海在屏幕边上，由应用给 WebView 留边、填页面的底色，右侧播放栏因此不压在系统按钮上。页面告诉应用何时隐藏（播放页与特效歌词）、纸面是浅是深（图标随之变深或变浅）、底色是什么（`src/app/system-bars.ts`；底色经一个隐藏的元素取浏览器算好的 `rgb()`，因为主题里可能写成 `#fff` 或 `color-mix()`）。隐藏后从屏幕边缘滑动，系统栏暂时浮出。模拟器上实测：竖屏浅色与深色的曲库、横屏浅色与深色的留边、打开播放页时系统栏隐藏。

**这一阶段还没有的**（契约里的方法都在，状态报告「不支持」或返回空）：本机推理、回收站、清空重来、酷狗的验证页面。回收站与清空重来不适用于安卓；酷狗的验证页面等到必须时再做（用户 2026-12-07）。

**节奏识别在 4.1.0 的做法（2026-12-07）**：有 WebGPU 的手机用页面的 WebGPU 核心（权重 `beat_this-wgsl.bin` 41 MB、`htdemucs-wgsl.bin` 92 MB 随安装包，未压缩，WebView 整个读取，模拟器上实测 HEAD 与读取都正常），没有的退回信号分析（模拟器没有 WebGPU 适配器，147 首都由信号分析读完）。宿主里的 ONNX Runtime 暂不接：手机 CPU 上节奏一首 4 分钟的歌约 15 秒（第四节第 6 项），但它要的 ONNX 模型是另一份（Beat This! 191 MB、HTDemucs 166 MB），随包会让安装包再大 350 MB，按需下载则要在移动网络下处理流量与续传；Chrome 121 起 Adreno 与 Mali 的手机默认有 WebGPU，这两种显卡占了绝大多数手机，所以目前 WebGPU 核心加信号分析是代价最小的做法。发布后在真机上量 WebGPU 核心读一首歌的时间和发热：明显慢于 CPU 上的 15 秒，再接 ONNX Runtime（只下 Beat This!，仅限 Wi-Fi）。

**模拟器的几件事（2026-12-07）**：WebView 是 Chrome 124，不支持 CSS 的 `round()`（Chrome 125 起），`--gutter` 因此先写一个 `clamp()` 的退路，再用 `@supports` 换成取整的版本。模拟器的 GPU 模式会让旧 WebView 崩溃：`-gpu host` 下旋转屏幕时渲染进程空指针崩溃，`swiftshader_indirect` 下横屏画播放页时整个模拟器退出，`angle_indirect` 最稳但偶尔仍崩；2026-12-07 起，`angle_indirect` 与 `swiftshader_indirect` 下打开播放页时渲染进程大多会崩（code 11；`angle_indirect` 下画面调到最低也一样），只能在模拟器上看到播放页的头一两帧，播放页的版式改在无头浏览器（`tests/phone.cjs`）里查。所以应用在渲染进程死掉时重新载入页面，不让 Android 连带结束应用（`PageHost.onRenderProcessGone`）。重启模拟器后，媒体请求有时回 409（修订号对不上），页面这时显示的「这个文件无法播放，请改用 MP3…」不对，还没改；根子在没有原生程序时歌曲的键随文件状态变，原生程序补上以后应随之消失（见下）。

**测试机上跑通（2026-12-07）。** 应用启动后界面直接画出，选文件夹（系统选择器）、扫描 146 首自制的测试曲、封面（经应用的 BitmapFactory 缩小）、播放、拖动进度都正常，品牌色跟着封面走。手机上发现并已修好的几件事，接手时要知道：

- **nodejs-mobile 的发布包没有 ICU**（以 `--with-intl=none` 配置：`process.versions.icu` 为空，也没有 `Intl`）。正则里的 `\p{…}` 因此是语法错误，整个包载入失败；`String.prototype.normalize` 什么也不做，在线匹配等依赖 NFKC 的比较会变弱。最初打包时把 `\p{…}` 展开成码位范围应急。2026-12-07 起应用改用自己编译的 nodejs-mobile（`android/node-mobile/build.sh`，在 WSL 里跑）：同一个 v18.20.4 标签，打开完整 ICU（ICU 74.2、Unicode 15.1，和桌面一样能归一化、按语言比较），应急的展开随之删掉。代价是 `libnode.so` 大了约 26 MB（ICU 的数据，APK 里压缩后约 12 MB）。编译用 nodejs-mobile 文档写明的 NDK r24：Node 18 的 V8 在 r28 较新的 clang 下有已知的编译错误。发布脚本里给 V8 trap handler 的补丁在这个标签的源码里已经改好（Android 上关闭），不再套用。Node 18 的 configure 不认 Python 3.12，WSL 里另装了 3.11。
- **Node 的任何退出都会结束整个应用进程**（它和应用在同一个进程里）。`boot.cjs` 先装好未捕获异常的处理再载入 `main.cjs`，载入失败只记录、不退出；线路断开也只记录。
- **回环地址要写明 IPv4**：Java 默认可能绑到 `::1`，Node 连 `127.0.0.1` 会被拒。数据目录要传规范路径（`/data/user/0` 是指向 `/data/data` 的链接，曲库拒绝链接目录）。写线路必须在主线程以外（单独的写线程）。
- **明文 HTTP 默认被拦**：`res/xml/network_security_config.xml` 只对 `127.0.0.1` 开放，转给媒体服务用。
- **WebView 会对拦截的响应自己套用范围**：它拿到流后会 `skip` 到请求范围的第一个字节，而 Node 已经只回了那一段，于是从 0 以外开始的范围全部读空（「Failed to fetch」）。`MediaProxy` 把范围之前的字节当作已跳过、不真的读。`Content-Type` 不能再放进响应头，否则页面读到两次。
- **这台 vivo 会节流应用的 logcat**，调试时把输出写到 `cacheDir` 下的文件，用 `adb shell run-as app.cadenza cat cache/…` 读。

**16 KB 页的设备**：Android 15 起有手机使用 16 KB 内存页，预编译的 `libnode.so` 是 4 KB 对齐，在这类设备上载入不了。自编的 `libnode.so` 以 `-z max-page-size=16384` 链接，脚本逐段检查对齐，不对就不出包；应用自己的 `libnoderunner.so`、音频程序和 `libc++_shared.so` 由 NDK r28 构建，默认就是 16 KB。APK 里四个原生库的 LOAD 段全是 0x4000。在 16 KB 页的模拟器（`Cadenza_Phone_16k`，Android 15）上实测：Node 载入并报告 ICU 74.2，宿主起来，界面正常，音频程序能运行。那个镜像自带的 WebView 124 偶尔在它自己的线程上崩溃（堆栈全在 WebView 里），重开即好；真机的 WebView 随应用商店更新，还要在真机上看。

**Rust 音频程序的安卓版（2026-12-07）。** 曲库里有几件事交给桌面的原生音频程序（`native/cadenza-audio`，子进程）：歌曲的内容指纹（`audio-identity.cjs`，节奏与响度的缓存靠它对上同一首歌）、ALAC 解码、给分析和标准输出的 PCM。它本来就能在 Windows 以外编译（WASAPI 的部分只在 Windows 上编进去），现在交叉编译成 `aarch64-linux-android`（手机）与 `x86_64-linux-android`（模拟器），链接用 NDK 的 clang（API 31）：`npm run build:native:android`（`scripts/native-android.mjs`；先 `rustup target add` 这两个目标）。Gradle 把它按 ABI 放进 APK 的原生库目录，名为 `libcadenza_audio.so`：安卓只允许从这里运行程序（应用的数据目录不能执行），所以原生库改为安装时解出（`useLegacyPackaging = true`，`libnode.so` 也一起解出，多占一些安装后的空间）。应用把路径放进 `CADENZA_AUDIO_BIN`，`electron/audio.cjs` 的 `binPath()` 先看它，桌面的几条路就原样可用。模拟器上实测：两次重新扫描后歌曲的键不变，曲库记下了 `audio-sha256-v1` 的内容指纹（`identityState: verified`）；自己用 ffmpeg 合成的 ALAC 测试曲认得出（编码 ALAC、20 秒），Media3 用系统的解码器直接播放。之前「重新扫描后键变了」「模拟器重启后媒体请求回 409」都来自没有指纹，应随之消失，在真机上还要确认。

## 资料

- [Chrome 121 起在安卓上默认开启 WebGPU](https://developer.chrome.com/blog/new-in-webgpu-121)，[WebGPU on Android 的 Intent to Ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/YFWuDlCKTP4)，[WebGPU 兼容模式的 Intent to Ship](https://groups.google.com/a/chromium.org/g/blink-dev/c/N3RlLGCOTJ4)
- [USB 设备的首选混音属性（AOSP）](https://source.android.com/docs/core/audio/preferred-mixer-attr)，[改善音频播放（Android 开发者）](https://developer.android.com/media/platform/improve-audio-playback)
- [nodejs-mobile 发布页](https://github.com/nodejs-mobile/nodejs-mobile/releases)
