# 维护

发布、跟上游、依赖、数据与缓存、开发环境的坑。写给接手维护的人（或 Agent）。歌词与 AI 上游按需核对单个协议，并用隔离的合成响应验证，不设构建前公网探测（[在线服务](SERVICES.md)）。

## 本机开发与验收

### 按需调用的开发工具

工具只装在开发机用户目录，Cadenza 构建、运行和测试仍使用仓库自己的入口。安装前检查 Codex 的技能清单和 `codex mcp list`。复审用新启动的 Codex 服务扫描用户级技能、发现 MCP 并实际调用。已有会话若保留旧工具清单，重新载入会话。浏览器只打开隔离测试页和合成资料。本次复审的桌面运行时为 Electron 45.1.0、Chromium 156.0.8078.49、Node 24.22.1。

| 任务 | 已接入与验证 | 用法与边界 |
| --- | --- | --- |
| React 状态与开销 | `vercel-react-best-practices` 1.0.0 | 查阅订阅粒度、派生状态、热路径规则。Electron 不采用 Next.js 服务端策略。[上游](https://github.com/vercel-labs/agent-skills/tree/main/skills/react-best-practices) |
| React UI 组合 | `vercel-composition-patterns` 1.0.0 | 检查组件职责与可替换性。GPU 视觉组合沿用项目自己的配置、能力与渲染协议。[上游](https://github.com/vercel-labs/agent-skills/tree/main/skills/composition-patterns) |
| 焦点、键盘与无障碍 | `web-design-guidelines` 1.1.0 | 按页面抽查交互。方向 B「书页」继续作为设计基准。[上游](https://github.com/vercel-labs/agent-skills/tree/main/skills/web-design-guidelines) |
| Web API 与兼容性 | Modern Web Guidance CLI 1.0.1 与 `modern-web-guidance` | 已验证 `search "CSS animations and transitions"` 和 `retrieve motion`。按主题检索，新 API 先查项目锁定的 Electron/Chromium 行为。未来 Android WebView 单独核对。[官方入门](https://developer.chrome.com/docs/modern-web-guidance/get-started?hl=zh-cn) |
| 浏览器性能、网络与内存 | `chrome-devtools` Skill 和 Chrome DevTools MCP 1.13.0 | 已通过 Codex 打开隔离页、读结构、执行页面查询并采集 trace。使用 `--isolated --headless --no-usage-statistics --no-performance-crux --memory-debugging` 启动，按需使用内存工具。[官方仓库](https://github.com/ChromeDevTools/chrome-devtools-mcp) |
| 浏览器交互探索 | Playwright CLI 0.1.25 与 `playwright-cli` | 用户级 CLI 与 `install --skills=agents --global`。已验证隔离浏览器的快照、Tab 焦点和 Enter 激活。Electron 回归仍用项目的 Playwright 脚本。[上游](https://github.com/microsoft/playwright-cli) |
| G7 WebGL2 绘制诊断 | Spector.js MCP，工具版本 1.1.0，Spector.js 0.9.33，上游提交 `755e6a7` | 已在隔离 WebGL2 页面捕获绘制命令并读取 draw call。后续优先用它检查合成、绘制、纹理与 GL 状态。真实 GPU 执行时间、驱动、显存及 Folia 保真另验。[构建与工具文档](https://github.com/BabylonJS/Spector.js/blob/master/mcp/README.md) |

Vercel 的实际标识用 `npx skills add vercel-labs/agent-skills --list` 查询，再以 `--agent codex --global --skill` 安装指定项。Chrome DevTools Skill 来自同名官方仓库的 `skills/chrome-devtools`。Windows 的 MCP 可经 `cmd.exe /d /s /c npx.cmd --yes` 启动固定版本的包。Spector.js 在独立检出下安装并构建 `mcp/`，用上游锁定的 Playwright 安装 Chromium，使用根目录构建的 Spector bundle 或 MCP 文档所述 npm 回退，再用 `codex mcp add spector -- node <mcp/dist/index.js>` 注册。浏览器与调试器的安装留在用户目录。

### 官方技术资料索引

| 阶段 | 资料与用途 |
| --- | --- |
| G2–G3 播放与时钟 | [getOutputTimestamp](https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp) 与 [Web Audio 规范](https://www.w3.org/TR/webaudio/#dom-audiocontext-getoutputtimestamp) 解释输出时间采样与外推。[MediaElementAudioSourceNode](https://developer.mozilla.org/en-US/docs/Web/API/MediaElementAudioSourceNode) 用于比较普通输出后端。[Electron protocol](https://www.electronjs.org/docs/latest/api/protocol) 用于核对自定义协议、流和范围请求。[Mediabunny](https://mediabunny.dev/guide/introduction) 用于评估解复用与流式媒体。 |
| G4 Windows 音频设备 | 流位置通过频率换算，设备位置和流延迟用于诊断。比较轮询、事件驱动与共享周期时，记录具体驱动、下溢和 CPU，并保留 USB DAC 锁定验证。[流时钟](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclock-getposition) · [设备时钟](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclock2-getdeviceposition) · [流延迟](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nf-audioclient-iaudioclient-getstreamlatency) · [独占流](https://learn.microsoft.com/en-us/windows/win32/coreaudio/exclusive-mode-streams) · [共享周期](https://learn.microsoft.com/en-us/windows/win32/api/audioclient/nn-audioclient-iaudioclient3) · [无效设备恢复](https://learn.microsoft.com/en-us/windows/win32/coreaudio/recovering-from-an-invalid-device-error) |
| G5–G6 文件、身份和缓存 | [Symphonia](https://github.com/pdeljanov/Symphonia) 用于核对容器和音频载荷。[Node crypto](https://nodejs.org/api/crypto.html) 用于增量 SHA-256。[Electron app](https://www.electronjs.org/docs/latest/api/app) 用于资料路径、单实例和启动生命周期。[Windows 重解析点](https://learn.microsoft.com/en-us/windows/win32/fileio/reparse-points) 用于路径安全检查。 |
| G7 WebGL2、PixiJS 与 Folia | PixiJS 8 [渲染器](https://pixijs.com/8.x/guides/components/renderers)、[滤镜](https://pixijs.com/8.x/guides/components/filters)、[性能](https://pixijs.com/8.x/guides/concepts/performance-tips) 和 [WebGL 工程实践](https://developer.mozilla.org/en-US/docs/Web/API/WebGL_API/WebGL_best_practices)。先核对 Folia 锁定 API 与 Chromium 实测能力，再评估迁移。 |
| G8–G9 工坊、导出和界面 | [Mediabunny 写入媒体](https://mediabunny.dev/guide/writing-media-files)、[Playwright ElectronApplication](https://playwright.dev/docs/api/class-electronapplication)、[React 状态结构](https://react.dev/learn/choosing-the-state-structure) 与 [Electron 性能](https://www.electronjs.org/docs/latest/tutorial/performance)。用于帧输出、状态所有权、桌面端到端与性能诊断。 |

### 4.0.0 重构期间

- 从保留完整历史的 G0 提交开始，G1–G9 在 `refactor/4.0.0` 上按独立授权开发。每个 Goal 在 Windows 本机构建、启动并完成对应测试后提交，只推送 `origin/refactor/4.0.0`。报告提交 SHA、GitHub 链接、实际验证和剩余问题，随后停在该阶段验收。
- G4 和 G4R 使用 `4.0.0-alpha.4`，数据代次与结构版本仍为 1。`alpha.3` 应用资料会在首次运行 `alpha.4` 时按 G1 规则清理一次。G4R 只递增曲库内部标签扫描版本，保留应用资料。Electron 和原生程序一起构建，主进程在握手时检查原生时钟协议，ALAC 媒体源也需要更新后的原生程序。运行开发验证使用独立资料目录。 [G4R 复审记录](records/G4R.md)
- G8 之后的阶段按 [开发交接](HANDOVER.md) 的流程推进，每个阶段在本机打包一个 alpha 版本供用户试用。`alpha.5` 改为跨版本保留开发资料，数据代次仍为 1。`alpha.7` 新增的曲库日志与 `library/kept/` 是旧构建可以忽略的新增存储，数据代次仍为 1。
- G5 保持同一程序版本及资料代次，单独迁移曲库索引到 v2。旧索引备份位于应用资料的 `library/db.v1.json`。身份索引和节奏缓存需要配套的原生程序。遇到损坏的索引时保留文件并显示错误，先核对备份及错误位置。 [内容身份与修订](IDENTITY.md)
- 阶段构建、运行和测试全部在本机。每次阶段开始核对仓库工作流的触发条件。当前 `release` 的自动触发只监听 `main`，另有手动入口，`preview` 与 `release-notes` 仅手动触发。保持工作流原样，重构期间不推送远端 `main` 或标签，不触发 Actions、预览或发布。
- G0–G9 全部完成、4.0.0 正式版本机通过验收且用户明确批准发布后，才合入并推送 `main`。阶段推送属当前 Goal 的收尾动作，下一 Goal 与正式发布各自独立授权。

### 常规维护

日常开发直接在本地 `main` 上进行。只有影响较大、需要独立测试的改动才临时开分支，验收通过后再合回 `main`。

先在用户的 Windows 本机构建并启动改好的版本，验证受影响的操作，再把本机可打开的版本交给用户体验。常规桌面开发首次检出或依赖变更后运行 `npm ci`，然后用 `npm run electron` 构建并启动。涉及原生音频或安装流程时，提供能覆盖对应功能的本机构建。用户确认本地版本后，再推送或手动触发 GitHub 构建。

需要 GitHub 预览包时，在本机验收后推送临时分支，在 Actions 中打开 `preview`，手动选择该分支运行。安装包在该次执行的 Artifacts 中下载。

## 发布

4.0.0 先满足上面的重构发布条件，再执行以下正式发布步骤。

1. 版本号改 `package.json` 与 `package-lock.json`（两处的 `version`）。
2. `docs/RELEASE.md` 最上面加一段 `## Cadenza x.y.z`：写给用户看，改了什么、为什么，不写实现细节。发布页的说明就是这一段（工作流只取这个版本自己的那一段）。
3. `npm run check -- --full` 全部通过，再按 `docs/TESTING.md` 跑涉及硬件的手动套件，完成本机验收。
4. 提交并推送 `main`（`git push origin main`）。`release` 工作流在 Windows 上跑类型检查和单元测试，构建桌面端、下载模型、编译 Rust 播放核心并打包，然后创建 `vX.Y.Z` 发布（安装包与 blockmap；4.0.0 起不再发布便携版）。同一个版本已有发布时会跳过构建与发布。
5. 等工作流完成，再在本机构建安卓版并加到同一个发布里：`npm run dist:android -- --upload`（`scripts/android-release.mjs`：界面与宿主包、手机用的音频程序、节奏模型，然后用正式密钥签名的 APK，复制为 `release/Cadenza-x.y.z.apk` 并上传）。安卓版不在 GitHub 上构建：它要的 nodejs-mobile 是在 WSL 里自己编的，签名密钥也只在本机。
6. 把发布页链接汇报给用户。

查状态（这个环境的 GitHub GraphQL 被挡，一律用 REST）：

```
gh api repos/ahuai6/Cadenza/actions/runs --jq '.workflow_runs[] | select(.name=="release") | [.id,.status,.conclusion] | @tsv' | head -3
gh api repos/ahuai6/Cadenza/releases/latest --jq '.tag_name+" "+(.assets|map(.name)|join(","))'
```

推送遇到网络错误时以指数退避重试，最多四次。提交消息写清实际改动与目的，提交消息与代码里不写模型名称。`release-notes` 工作流只在要重写旧版本的说明时手动执行。

### 安卓签名

正式版的 APK 用一把固定的密钥签名，之后每次更新都必须用同一把，否则装好的应用无法覆盖更新，只能卸载重装（2026-12-07 起）。

- 位置：`%USERPROFILE%\.cadenza-signing\`，仓库之外。里面是 `cadenza-release.jks`（PKCS12，别名 `cadenza`，RSA 4096，有效期 100 年）和 Gradle 读取的 `signing.properties`（密钥文件名、别名和密码）。
- 第一次由开发者运行 `powershell -ExecutionPolicy Bypass -File android\signing\new-key.ps1` 生成，密码由开发者自己输入，只写进那个 properties 文件。已经有密钥时脚本什么也不做。
- 这个文件夹要另外备份（例如加密的移动硬盘或密码管理器的附件）。密钥丢失后无法再给已安装的副本发更新。
- 构建读取的路径可以用 `-Pcadenza.signing=<properties 文件>` 改。没有密钥时 `assembleRelease` 直接报错并说明到哪里找，不会产出未签名的包。
- `versionCode` 由版本号推出（`4.1.0` → `40100`），版本名就是 `package.json` 的版本（`android/app/build.gradle.kts`）。

### 设备同步与防火墙

「我的设备」（`electron/device-sync.cjs`）在同一个网络里收发：每台设备在一个随机的 TCP 端口上应答，用 UDP 47231 端口广播「我在」。Windows 第一次在这台电脑上添加或加入设备时，Windows 防火墙会问是否允许 Cadenza 在专用网络上通信，需要允许；拒绝后这台电脑仍能主动连到别的设备，但别的设备找不到它。公司或学校网络常常隔离设备之间的通信，这时只能在家里的网络里同步。手动排查时，设备列表里每台设备后面会写「不在同一个网络」或「同步没有成功」。

## 跟上 Folia 上游

全部步骤在 `docs/FOLIA.md`。要点：

- 只改 `src/folia/upstream.json`（commit、要搬的文件、要抽出的声明、shim、修补），跑 `node scripts/folia-sync.mjs <checkout>`；`src/folia/vendor/` 是产生的，**不手改**。
- 同步脚本遇到未对应的 import、找不到的声明、不再吻合的修补会失败并列出来。
- 更新后在指定上游 checkout 运行 `node scripts/folia-sync.mjs <checkout> --check`、Folia 单测及上游画面对照。若触及舞台、图集或滤镜，再运行 [G7 的 Windows Electron 探针](records/G7.md)。对照记录保留上游 commit、设备、逻辑画布尺寸、时间和测量口径。

## 依赖

- 采用通过验证的稳定版本，精确锁定（`package.json` 不用 `^`，`Cargo.toml` 用 `=`）。升级单独提交并检查行为、兼容性及性能。能保护已支持设备和格式的适配代码需说明原因、验证方法和退役条件。`@types/node` 跟 Electron 内置的 Node 主版本。
- 神经网络模型不进 git：`scripts/models.mjs` 依 `src/rhythm/neural/models.json` 的 SHA-256 下载并校验到 `models/`，再依 `electron/native-models.json` 把本机加速的两个 ONNX 模型（约 356 MB）下载并校验到 `models/native`。两者都随安装包附带（`package.json` 的 `extraResources`），所以 4.0.0 起安装包比之前大约 356 MB；`dist:win` 与发布工作流在打包前都会运行这个脚本。
- G8 的设置诊断分别展示 Beat This! 和 HTDemucs 的完整性及推理错误。升级仍使用同一内容缓存。GPU 帧捕获、曲库吞吐与导出问题使用隔离资料复核，记录应用构建、设备、实际后端和素材授权。 [G8 验证记录](records/G8.md)
- 字体全部 SIL OFL 1.1，`npm run build:app` 时由 `scripts/fonts.mjs` 复制进 `dist-app/fonts`；收录表用 `npm run fonts:coverage` 重烤，菜单预览图用 `npm run fonts:previews`。
- 设置纲要改了要跑 `npm run gen:settings`（单元测试会检查默认值档是否过期）。
- 桌面能力契约（`electron/ipc.contract.cjs`）改了要跑 `npm run gen:ipc`（单元测试会检查 `preload.cjs` 是否过期）。

## 数据、缓存与兼容

### 4.0.0 启动与数据断代

- `electron/profile-build.json` 记录发行阶段、数据代次和持久化结构版本。自 `4.0.0-alpha.5` 起，4.0.0 开发版只在数据代次变化时清空已知受管数据，程序版本变化保留资料，试用者可以带着曲库换装下一个本地构建。持久化内容一旦变化就必须递增数据代次（结构版本变化而代次不变会直接报错）。曲库索引等内部格式另有各自的迁移，旧构建遇到未知的索引版本会报错并保留原件。旧构建能原样读取、只是不认识的新增存储也按内部迁移处理，不递增代次：`alpha.7` 起曲库索引在 `db.json` 之外多了 `db.journal`（正常关闭时合并回 `db.json`），创作数据从页面的 localStorage 搬到 `library/kept/`（旧副本保留）。退回更早的构建时，曲库完整可用，但在 `alpha.7` 之后改过的外观、我的风格、工坊项目、收听选择和队列不会出现在旧构建里。`alpha.4` 及更早的开发版仍按旧规则在版本变化时清空。正式版将阶段从 `development` 改为 `stable`，即使显示版本号与候选版相同，也会执行一次正式断代。
- 中断事务恢复也检查外部模型目录的配置路径与实际路径。若与待清理的原位置或事务隔离目录重叠，保留事务和文件，报告冲突并等待修正配置。
- 安装版与本地构建都使用同一个 Cadenza 应用数据根和旧版使用的单实例锁。先取得锁，再处理 `.cadenza-data/pending.json`。重置把已知受管项移入同卷的暂存目录，清理完成后才发布当前代次并打开应用服务。占用、链接、Windows 重解析点或中断时显示错误并停止，解决问题后重新启动会继续未完成的事务。
- 清理范围为已知的设置、曲库、应用内曲目资料、在线歌曲缓存（`online-cache`）、模型缓存和 Chromium 存储等。启动不会访问曲库索引指向的音乐目录来执行清理。根目录中未认领的项目、外部音乐、歌词、MV 和导出保留。发现冲突的外部模型目录或受管目录内的媒体文件时先停止；应用自己的歌曲与歌词（`online-cache`、`library/online-lyrics`、`library/auto-lyrics`）不算，与其他受管数据一起清除。旧 Lyric Motion 自动导入已关闭。
- 正式断代（4.0.0 正式版第一次启动，用户 2026-12-04 决定从头开始）：`electron/start.cjs` 先判断这次会不会清除（`profile.cjs` 的 `clearingAhead`）。有旧资料或前代应用目录时，先单独显示一次说明（六种语言，按旧设置的语言，没有就按系统语言），关掉后才清除，然后重新启动。除应用数据根之外，同时清除安装程序的更新缓存 `%LOCALAPPDATA%\cadenza-updater` 和前代应用 Lyric Motion 的目录 `%APPDATA%\Lyric Motion`（`clearOutside`：整个目录先检查一遍，有链接、重解析点或媒体文件就原样保留并记一条警告，不阻止启动）。根目录外的清除排在资料清除之前，中途中断时下次启动仍处于断代之前，会重做。测试用的隔离资料（`CADENZA_USER_DATA`）不碰根目录外的东西。
- 4.0.1 起，从已完成正式断代的资料继续升级。程序版本变化保留设置、库和有效缓存。变更数据结构时登记明确且可重试的逐级迁移。存在旧资料且从未完成正式断代的用户必须先运行 4.0.0 正式版。全新安装可直接初始化。已初始化的正式资料拒绝被旧 4.0.0 开发版覆盖。
- `CADENZA_USER_DATA` 仅用于系统临时目录内的隔离测试资料，仍执行相同版本策略，并跳过开机启动和全局快捷键等系统集成。手动「清除所有数据」继续通过 `--reset-data` 走同一个安全流程。

### 当前曲库格式

- 节奏分析使用验证后的音频内容身份、`RHYTHM_VERSION`、影响结果的分析参数和兼容签名。更新输入时基、算法、权重或输出契约时分别核对 G6 的签名与版本。 [节奏缓存与清理](records/G6.md)曲库条目及其用户记录另有独立 ID。G5.5-A 的后台重试耗尽后，可通过重新扫描或重启再次验证同一文件。 [内容身份](IDENTITY.md)
- 每首歌的风格与外观存在用户数据里；`theme/style.ts` 的规范化会把旧格式转成新格式（例如 3.5.0 起镜头 id 是字符串、新增 `transFx`）。**新增字段一律可省略、有默认值**，不要让旧数据读不进来。
- 「我的风格」（`app/motions.ts`）存的是 `motionPart` 的字段；新增属于动态的字段时，也要加进 `motionPart` 与 `withSavedMotion`。
- 用户可在设置里「清除临时数据」与「清除所有数据」；两者的说明不写「缓存」（见 `COPY.md`）。

## 开发环境的坑

### Windows 本机

- **PATH 的顺序**：原生构建把 `C:\msys64\ucrt64\bin` 放在 PATH **末尾**（只借它的 `dlltool` 与 `as`，见开发交接）；生成桌面测试素材和跑桌面套件时放在**最前面**（Windows 自带的 `python3` 是应用商店的占位程序）。`npm run check` 按后一种方式设好，并把 `~/.cargo/bin` 加进 PATH。
- **Playwright 不在项目依赖里**：装在单独的工具目录，`CADENZA_NODE_TOOLS` 指向它（`npm run check` 会把它的 `node_modules` 加进 `NODE_PATH`）。
- **桌面测试的窗口真实显示在屏幕上**：测试期间移动鼠标、切换窗口会干扰“静止后隐藏指针”这类检查。`npm run check` 对失败的桌面套件自动重跑一次并标出来，重跑才通过的要当成偶发问题看待。
- **打包时下载卡住**：`electron-builder` 偶尔在下载阶段超时（10 分钟），缓存在 `%LOCALAPPDATA%\electron-builder\Cache`；前面的构建已经完成时，只重跑 `npx electron-builder --win --x64`。
- **安装程序的进度条**（2026-12-11）：`native/install-bar` 是一个不依赖任何库的小程序，安装时由 `build/installer.nsh` 放进临时目录并启动，平稳推动页面上的进度条，读到「done」后填满并退出。`npm run build:native` 会一起构建它（GNU 目标），CI 用普通 `cargo build --release` 构建后复制到同一路径；打包前它必须存在。
- **安卓工具链**（2026-12-06 装好，`ANDROID-PLAN.md` 第六节）：JDK 用 `C:\Program Files\Java\graalvm-jdk-21.0.12+7.1`（设 `JAVA_HOME`）；Android SDK 在 `%LOCALAPPDATA%\Android\Sdk`（命令行工具、platform-tools、`platforms;android-36`、`build-tools;36.0.0`、NDK r28c `28.2.13676358`、CMake 3.22.1）。`sdkmanager.bat` 会把参数里的分号当成命令分隔，包名一律写进文件用 `--package_file=` 传。Rust 加装了 `aarch64-linux-android` 与 `x86_64-linux-android` 两个目标（2026-12-07，音频程序的安卓版，`npm run build:native:android` 用 NDK 的 clang 链接）。nodejs-mobile 预编译包在 `%LOCALAPPDATA%\Android\nodejs-mobile\v18.20.4`（SHA-256 `bd7321ea…c2af`），它的 `libnode.so` 按 4 KB 页对齐、没有 ICU，现在只作对照；应用用的是 `v18.20.4-icu`，在 WSL 里由 `android/node-mobile/build.sh` 编出（2026-12-07）。
- **安卓模拟器与 WSL**（2026-12-07 装好）：模拟器（`emulator`）和 Android 15 x86_64 系统镜像，虚拟设备 `Cadenza_Phone`，用法见 `android/README.md`「模拟器」。新版命令行工具里 `sdkmanager` 改由 Android CLI 代替，包名要写成斜线形式（`system-images/android-35/google_apis/x86_64`），分号形式会报「Package not found」。为此打开了 Windows 功能「虚拟机平台」和「Windows 虚拟机监控程序平台」（WHPX，模拟器的加速也用它）。WSL 里是 Ubuntu 24.04（默认以 root 运行），装了 build-essential、python3、git、curl、unzip、ninja-build、pkg-config，以及 deadsnakes 源的 python3.11（Node 18 的 configure 不认系统的 3.12），编译 nodejs-mobile 用；源码、Linux 版 NDK r24 和 ICU 源码都在 WSL 的 `~/nm` 下（2026-12-07）。另装了 16 KB 页的系统镜像 `system-images/android-35/google_apis_ps16k/x86_64` 和虚拟设备 `Cadenza_Phone_16k`。WSL 默认只分到本机 16 GB 内存的一半（实测约 7 GB 可用），编 Node 时并行数不要开满 20。
- **GPU 测量的波动**：本机状态（电源模式、刷新率、温度）让 GPU 时间在两次启动之间相差到 2 倍。比较改动前后用帧时探针在同一次启动里交替测（`node tests/frame-probe.cjs --modes …`）。

### 云端容器

- **没有显卡**：浏览器用 SwiftShader 软件绘图。性能只能比相对变化；显卡情境偶尔遗失（对照脚本会重画）。
- **端到端测试要 X**：`Xvfb :99 -screen 0 1920x1080x24 &`，再以 `DISPLAY=:99` 执行。
- **磁盘配额**：写满时浏览器会直接崩溃、建置失败；`df` 的数字不可信。删掉不需要的大档（旧的 `release/`、对照截图、npm 缓存）就能恢复。
- **Folia checkout** 的 `node_modules` 不能在里面 `npm install`（git 依赖会失败并清空既有的套件）；照它的 lockfile 版本另外装好再放进去。
- 长时间的测试放背景跑并把输出写到文件；工作进程重启会中断它们，重跑即可。
- 只能在 Windows 实机确认的：Hi-Fi 独占输出、DirectML 推理、窗口与托盘行为、声音。汇报时明说没有验证。

## 已知的债

用户 2026-12-04 列进 4.0.0 的三笔（`world.ts` 补类型并拆分、主进程能力由一份契约产生、播放控制进指令登记表）已在阶段 7 处理完。还留着的：

- `src/app/space/world.ts` 已有完整类型，但仍约 3200 行：各房间的建造、输入和每帧循环共用一组状态，代码审计时决定不按房间拆（安卓的空间界面另做设计时再看）。改它之前先看 `SKILL.md` 第 3 节的结构，照将来的边界写。
- `electron/library.cjs` 约 3100 行，代码审计时决定不拆（理由见 [剩余路线](records/ROADMAP-4.0.md) 待复核清单）；某一段要单独演进时再按那一段的接口拆。
- 主进程能力写在 `electron/ipc.contract.cjs`，`preload.cjs` 由它生成（`npm run gen:ipc`）；处理者和 `bridge.ts` 的类型仍要手写，单元测试核对三方一致。
- 公共背景与屏幕特效仍用 Canvas2D 画，本机 1080p 每帧在 GPU 进程上约 1–1.7 毫秒；4.0.0 之后改成整帧 GPU 合成（[方向](DIRECTION.md)）。
- 界面性能审计留下的两处：打开工坊时预先烘焙歌曲开头的画面有 130–300 毫秒的长任务（`runBake`，已有预算与空闲调度）；滚动长列表在 240 Hz 下掉帧约两成，60 Hz 下 p95 仍在一帧以内（[剩余路线](records/ROADMAP-4.0.md) 第 7 节）。
- 旧的审查与核对（`docs/records/` 里的 2.9.2 审查与 2.22.1 核对）只作纪录，不代表现况。
