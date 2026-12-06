# Cadenza 文档地图

第一次接手从 [开发交接](HANDOVER.md) 开始。`docs/` 顶层是描述现状的文档，随代码一起维护；`docs/records/` 是各阶段的设计稿、复审和测量记录，保留当时的环境、样本和证据，不随现状改写。

## 先读

1. [开发交接](HANDOVER.md) 和 [产品](PRODUCT.md)：当前范围、源码入口、开发命令和阶段路线。
2. [架构](ARCHITECTURE.md)：实际依赖、状态所有权与时间模型。
3. [开发入口](../CLAUDE.md)、[项目 Skill](../.claude/skills/cadenza/SKILL.md) 与 [测试](TESTING.md)：日常工作约定。
4. [方向](DIRECTION.md)：要变成什么、走到哪、用户已经决定过什么。

## 动手时查

| 要做的事 | 读 |
| --- | --- |
| 改节奏分析 | [`parts/rhythm.md`](parts/rhythm.md) |
| 改歌词解析、分词、翻译与读音 | [`parts/lyrics.md`](parts/lyrics.md) |
| 改排版、镜头、转场时机、清场 | [`parts/director.md`](parts/director.md) |
| 改画法、特效、背景、转场的样子、世界图层 | [`parts/render.md`](parts/render.md) |
| 改 Session、重建、导出、交接 | [`parts/engine.md`](parts/engine.md) |
| 改界面（经典）、设置页、指令 | [`parts/app.md`](parts/app.md)、[`DESIGN.md`](DESIGN.md) |
| 改空间界面 | [`SPACE.md`](SPACE.md) |
| 搬 Folia 的东西、跟上游更新、Pixi 宿主 | [`FOLIA.md`](FOLIA.md) |
| 曲库条目、音频内容身份与缓存 | [`IDENTITY.md`](IDENTITY.md) |
| 歌词检索、AI 翻译与凭据边界 | [`SERVICES.md`](SERVICES.md) |
| 界面上的任何一个字 | [`COPY.md`](COPY.md)（词汇表；先查再用，没有就先加） |
| 跑测试、套件清单、门槛、对照与探针 | [`TESTING.md`](TESTING.md) |
| 发布、依赖、数据兼容、环境的坑、已知的债 | [`MAINTENANCE.md`](MAINTENANCE.md) |
| 每一版改了什么（写给用户） | [`RELEASE.md`](RELEASE.md) |

## 阶段记录（`records/`）

| 记录 | 内容 |
| --- | --- |
| [3.6.0 基线与 G0](records/BASELINE-3.6.0.md) | 对比基准 `4157fd8` 的隔离复跑方法与数据 |
| [G4R](records/G4R.md) | WASAPI 时钟、设备与数字精度复审，ALAC 与内嵌歌词 |
| [G5.5-R](records/G55-R.md) | 歌词来源、字段事务与后台活动 |
| [G6](records/G6.md) | 节奏分析与后台资源：输入、计算、缓存签名与清理 |
| [G7](records/G7.md) | 二维 GPU 渲染与风格世界的实现、探针与对照 |
| [G8](records/G8.md) | 音乐响应、GPU 合成与创作执行的测量 |
| [在线部分](records/ONLINE.md) | 跟随 Folia 的在线服务：授权取舍、界面、流式与缓存、账号与歌单同步、空间模式、在线歌词（调研与方案） |
| [视觉世界](records/VISUAL-WORLDS.md) | 阶段 4：视觉世界接口的设计、取舍与 4a–4d 实现 |
| [世界图层](records/WORLD-LAYERS.md) | 阶段 5：渲染路线的实测、路线 C 与 5a–5e 实现 |
| [界面整合](records/UI-INTEGRATION.md) | 阶段 6：全局界面的清单、做了什么与流畅度的实测 |
| [界面重做方案](records/UI-REDESIGN.md) | 阶段 6 第二轮：alpha.17 之后的全界面审计与新设计 |
| [4.0.0 剩余路线](records/ROADMAP-4.0.md) | alpha.28 之后重新梳理的待办：空间即时进入、在线后续批次、阶段 7（设置审计、遗留、技术债、干净安装）、发布后的安卓版 |
| [安卓版方案](records/ANDROID-PLAN.md) | 4.0.0 之后：宿主路线、能带走的代码、先在真手机上验证的事、待用户决定的几项（草案） |
| [4.0.0 文案改动](records/COPY-4.0.md) | 第 7b 节文案审计改了意思或术语的全部「原文 → 新文」 |
| [测试记录](records/TEST-HISTORY.md) | 各阶段跑了哪些测试、测到的数字 |
| [风格系统](records/STYLE-SYSTEM.md) | 2.10.0 外观、风格、微调三层的来源与后续变动 |
| [2.9.2 审查](records/AUDIT-2.9.2.md)、[2.22.1 核对](records/CHECKLIST-2.22.1.md) | 早期的审查与需求核对，只作纪录 |

## 其他

- [`design/`](design/)：方向 B「书页」的设计原型。实施规范见 `DESIGN.md`。
- `NOTICE.md`（根目录）：第三方来源与授权。

## 文档的规则

- 文档一律用简体中文与大陆惯用词（界面、设置、队列、导出、默认、视频……），发布说明 `RELEASE.md` 也一样；代码、标识符、路径照原样。界面上实际显示的字以字典 `src/i18n/dict.json` 为准，繁体界面的对应用字见 `COPY.md` 开头的对照表。
- 顶层文档写「现况」与「为什么」，不写流水帐；一个阶段的过程与数字写进 `records/` 里它自己的记录，用户看得到的变化写进 `RELEASE.md`。
- 文档与程序不一致时，以程序为准并立刻改文档；设计规则（`DESIGN.md`）例外：先改文档再改程序。
- 新增一份文档就在这里加一列。单元测试 `tests/unit/docs.test.ts` 检查所有文档里的相对链接都指向存在的文件与标题。
