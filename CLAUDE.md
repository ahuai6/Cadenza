# Cadenza

Windows 本地音乐播放器（Electron + React + TypeScript）。首次接手先读 [开发交接](docs/HANDOVER.md)，再按任务查阅项目 Skill 和模块文档。音频播放具有最高资源优先级，音乐分析和 GPU 视觉优先于工坊及导出。

| 部分 | 做什么 | 主要位置 |
| --- | --- | --- |
| 音乐库与播放 | 扫描文件夹、标签与封面、歌单与收藏、播放队列；一般输出与高保真输出（Rust 音频程序）、音量平衡 | `electron/`、`native/cadenza-audio`、`src/app/playback` |
| 节奏 | 分析并缓存拍点、重音、段落等事件。播放时钟决定当前时间，节奏事件决定此刻有哪些响应 | `src/rhythm`、`electron/infer*.cjs` |
| 歌词 | 各种格式解析（LRC、逐字、TTML、和声、翻译、读音）、分词、在线取得与写回文件 | `src/lyrics`、`src/text` |
| 特效歌词 | 导演依节奏排版、运镜、转场，渲染器与特效插件画出来；Folia 的风格与背景（商籁、凝彩、五种背景）也接在这里；可导出视频 | `src/director`、`src/render`、`src/folia`、`src/engine` |
| 正在播放页 | 封面、逐字上浮的歌词清单、等待的三点；与特效歌词无缝切换 | `src/app/views/NowPlaying.tsx`、`src/app/ui/NpLyrics.tsx` |
| 歌词工坊 | 校时、分词、风格调整，制作与修改特效歌词 | `src/app/views/workshop`、`src/app/workshop` |
| 两种界面 | 经典界面（`src/app/views`）与空间界面（`src/app/space`：可走动的展馆、空中歌词、收音机、聆听室六声道），共用同一套逻辑、指令登记表与设置纲要 | `src/app` |

G2 的桌面播放协调器负责输出、队列、播放意图与代次。音频可播放时即获起播授权，实际输出的结束事件驱动队列。视觉 Session、歌词、字体和节奏各自异步准备。经典界面、空间界面、媒体键和任务栏共用播放命令与状态。时间与职责边界见 [架构](docs/ARCHITECTURE.md)。

**动手之前先读 `.claude/skills/cadenza/SKILL.md`**，并对照 [架构现状](docs/ARCHITECTURE.md) 和 [项目方向](docs/DIRECTION.md)。用户已确定的产品要求和当次授权决定范围。经过源码和测试验证后，可以在获授权的阶段更新开发范式、依赖规则与对应文档。

历史文档、兼容规则与架构测试也是审查对象。区分安全约束、现行实现、历史决定与后续目标。遇到冲突先验证调用链和回归，再同步修订规则。旧风格的数量、菜单分类和上游移植策略记录在设计文档中，后续实现按当期授权和质量标准调整。

设计语言见 `docs/DESIGN.md`。经典界面和空间界面都使用方向 B「书页」。经典界面的播放栏向左展开成为歌词页，空间保留展馆和马赛克背景。专辑网格保留可切换的节拍线。

文档地图在 `docs/README.md`（接手时照它的顺序读）；目前的方向、接下来的工作与用户已决定的事在 `docs/DIRECTION.md`。

最常用的指令：

```
npm run check           # 格式、类型、单元测试；--changed 加上改动涉及的套件，--full 跑全部（docs/TESTING.md）
npm run build:native    # Windows GNU 目标的 Rust 音频程序
npm run electron        # 构建桌面界面并启动 Electron
```

不可违反的几件事：

- 严格遵守平台授权与 DRM，不使用破解或规避会员限制的方式。
- 不提交任何商业歌词、音乐档或用户数据；测试用自己写的假数据。
- 界面上的每个字都经过 `docs/COPY.md` 的词汇表，不直接使用需求描述里的临时名称。
- 汇报给用户优先用简体中文；文档（`docs/`、`README.md`、这份文件、开发范式、发布说明）一律用简体中文与大陆惯用词；代码注释用英文。
- 提交消息与代码里不写模型名称。

本地曲库负责播放、元数据和视觉。在线歌词与 AI 翻译仅在用户请求时启动。新增服务遵循 [独立接口、凭据和验证边界](docs/SERVICES.md)。
