# Cadenza

Cadenza 是一套功能完整的个人音乐库播放器：音乐库管理、高保真输出与音量平衡、节奏分析、多格式歌词（逐字、和声、翻译、读音）、随节奏运镜的特效歌词、歌词工坊与视频导出、桌面歌词、在线来源，以及可以走动的空间界面。前身是 Lyric Motion，4.0.0 从头重构。

- **音乐库**：扫描你选定的文件夹，读取标签、封面与同名 `.lrc`；歌曲、专辑、歌手、歌单与海报墙。编辑模式可以修改歌曲信息和使用本地图片覆盖封面。歌词可按需联网搜索，TTML 编辑可使用 AI 翻译辅助。「自动补全歌词与信息」（默认开启）为缺少歌词、封面或标签的歌按严格条件查一次（标签与封面查 MusicBrainz 与 Cover Art Archive，中文歌以网易云的公开搜索补充；歌词查公开歌词库），结果只存在应用资料里，不改动音乐文件。
- **在线来源**：在设置里自己开启并登录网易云音乐、QQ 音乐、酷狗音乐或波点音乐，搜索和收进歌单，与本地歌曲同样可以收藏、排进队列、绑定特效歌词。只播放账号权限内的版本，不播放试听片段。
- **播放**：支持播放列表与四种播放模式。随机播放会加权，播放次数少的歌更容易被选中。另有 Hi-Fi 输出（WASAPI 共享或独占，数字输出精度取决于实际格式与处理链）。
- **正在播放**：背景直接由引擎绘制，用的是这首歌的封面与节奏；歌词逐字浮起。
- **特效歌词**：从正在播放页无缝交接，封面和歌词会飞入画面。外观（背景、颜色、字体）与风格（排版、镜头、转场）任意搭配，每首歌各自绑定，也可以绑定 MV。除了 Cadenza 自己的六种风格，还有移植自 Folia 的商籁、凝彩与五种背景。
- **空间界面**：同一个播放器的另一种走法——可以走动的展馆，空中的歌词、收音机、聆听室的六声道。
- **歌词工坊**：独立的项目，可以导出视频（MP4，WebCodecs）。
- **网页版**：`dist-web/web.html` 是单一 HTML 文件，内含完整的歌词工坊。

本程序严格遵守各平台的授权与 DRM。流式平台加密的文件（`.ncm`、`.qmc*`、`.kgm` 等）只会列出，并标示为「受平台保护」，绝不解密、不播放。

支持无保护的 ALAC/M4A。普通播放使用按需解码，Hi-Fi 直接读取原文件。工坊和导出也可使用 ALAC 音频。 [格式与验证记录](docs/records/G4R.md#b-alac扫描与写入验证)

## 架构

首次接手请从 [开发交接](docs/HANDOVER.md) 开始，再看 [架构总览](docs/ARCHITECTURE.md) 和 [文档地图](docs/README.md)。

```
core → rhythm（节奏 SDK）→ director（规划）／folia（Folia 风格）→ render（绘制与特效插件）→ engine（时钟、Session、交接、导出）→ app（界面：经典与空间）
lyrics / text / theme / i18n 为叶子模块
```

- **播放协调**（`src/app/playback`）：队列、播放意图和输出由统一状态机管理。普通输出与 Hi-Fi 各自准备音频，歌词、节奏和视觉规划在后台接入。
- **节奏 SDK**（`src/rhythm`）：做起音侦测、速度、拍点、小节与强拍、重拍分级、反拍与抢拍、段落、Drop 与 Build。分析在 Worker 中进行，结果以 `RhythmAnalysis` 带版本缓存。查询接口是 `RhythmMap`，弹簧信号由 `Signals` 提供。
  - 拍点有两个引擎：
    - **神经网络**（Beat This! 与 HTDemucs，移植自 Folia）：桌面版用安装包自带的模型经 ONNX Runtime 在本机运行（Windows 上用 DirectML，跑不动的部分改用 CPU），没有本机模型时由页面的 WebGPU 核心执行；
    - **内置**（没有可用的 GPU 时自动使用）。
  - 两者输出同一份 `RhythmAnalysis`，详见 `docs/ARCHITECTURE.md`。
- **Director**：歌曲加载时一次规划版面、镜头路径、转场与片头。播放时只按时间求值，实时与导出复用视觉执行，按实际输入、时间和资源状态验证一致性。
- **特效**：在 `src/render/effects` 注册（id、图层、参数定义、`draw`）。界面会依参数定义自动产生控制项。
- **界面动态**：多部件的动画都由同一个弹簧进度驱动，可以随时反向，不会卡在半途。

## 开发

```powershell
npm ci
npm run typecheck
npm test
npm run build:native
npm run electron
npm run build:web
```

Windows 桌面测试、本地打包命令和隔离资料要求见 [开发交接](docs/HANDOVER.md#在-windows-开发与验证)。

各套测试的内容与 Folia 对照在 [`docs/TESTING.md`](docs/TESTING.md)；发布流程在 [`docs/MAINTENANCE.md`](docs/MAINTENANCE.md)。

Hi-Fi 输出是 `native/cadenza-audio`（Rust）。在 Linux 上可用 `x86_64-pc-windows-gnu` 交叉编译。

### 依赖与兼容性

- **升级前验证**：优先采用受维护的稳定版，按实际 Windows、Electron 和音视频工作流验证新版本。升级收益与平台兼容决定何时采用。
- **精确锁定**：版本一律写死（`package.json` 不用 `^`，`Cargo.toml` 用 `=`）。升级是一次明确的提交，并跑完上面全部测试。
- **API 变动**：需要迁移时验证受影响功能；保留有兼容依据和退役条件的适配。`@types/node` 跟随 Electron 内置的 Node 主版本。

## 授权

Cadenza 以 **GNU AGPL-3.0**（AGPL-3.0-only）发布，全文见 [`LICENSE`](LICENSE)。

- **源代码义务**：再发布本程序或其修改版，或通过网络提供服务时，都必须以同一授权公开完整源代码。
- **第三方来源**：神经网络节奏引擎移植自 [Folia](https://github.com/chthollyphile/folia-major)（AGPL-3.0）；模型权重 Beat This!（CPJKU）与 HTDemucs（Meta）皆为 MIT 授权。详见 [`NOTICE.md`](NOTICE.md)。
