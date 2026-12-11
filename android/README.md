# Cadenza 安卓版

安卓版的方案、用户的决定与宿主的进展见 [安卓版方案](../docs/records/ANDROID-PLAN.md)，手机排版的草案见 [docs/design/phone.md](../docs/design/phone.md)。这里有两个模块：

- `app`：应用本身。Kotlin 外壳承载系统 WebView，显示和桌面同一份界面（`dist-app`）；桌面主进程的代码由 nodejs-mobile 运行（`android/host`，打包成一个文件）。
- `probe`：用完即弃的探针，在测试机上量过方案第四节的问题，结果已记进方案。

`android/host` 是宿主的 Node 一侧：`boot.cjs`（Node 实际运行的启动脚本，先装好异常处理再载入 `main.cjs`）、`main.cjs`（入口，用两个平台共用的 `electron/host-core.cjs`）、`electron.cjs`（`require('electron')` 的替身）、`channel.cjs`（与应用之间的线路）、`media-server.cjs`（曲库文件）、`build.mjs`（打包，目标 Node 18）。

## 构建

工具链的位置见 `docs/MAINTENANCE.md`「Windows 本机」。在 `android/` 下：

```
export JAVA_HOME="C:/Program Files/Java/graalvm-jdk-21.0.12+7.1"
export GRADLE_OPTS="-Djdk.tls.namedGroups=x25519,secp256r1,secp384r1"
echo 'sdk.dir=C:/Users/33318/AppData/Local/Android/Sdk' > local.properties
./gradlew assembleDebug
```

- `GRADLE_OPTS` 给 wrapper 自己下载 Gradle 时用；构建本身从 `gradle.properties` 读同样的设置。这台机器的网络在 Java 提供较新的 TLS 密钥交换组时会切断握手，只提供常见的几组就能通过。
- Maven Central 写成 `repo1.maven.org`：`repo.maven.apache.org`（`mavenCentral()` 和插件门户用的地址）在这里握手失败。
- 下载偶尔仍会被切断，重跑一次即可，已下载的部分 Gradle 会保留。
- nodejs-mobile 不在仓库里，默认取 `%LOCALAPPDATA%\Android\nodejs-mobile\v18.20.4-icu`，可用 `-Pcadenza.nodeMobile=<目录>` 指定。它是自己从源码编译的：发布包没有 ICU（不能归一化文字、读不了 Unicode 属性），`libnode.so` 也只按 4 KB 页对齐。在 WSL 里运行 `android/node-mobile/build.sh`（要 Python 3.11，见 `docs/MAINTENANCE.md`），它下载 v18.20.4 的源码、NDK r24 和 Node 指定的 ICU 源码并逐个核对校验和，打开完整 ICU、按 16 KB 页链接，编出 arm64-v8a 与 x86_64 两份（八个并行时一份约半小时），产物在 WSL 的 `~/nm/out/v18.20.4-icu`，复制到上面的目录即可。

应用要先在仓库根目录构建界面和宿主的 Node 包（`npm run build:android`）和音频程序与 USB 驱动（`npm run build:native:android`，`native/cadenza-audio` 与 `native/usb-direct`，要先 `rustup target add aarch64-linux-android x86_64-linux-android`），节奏模型（`node scripts/models.mjs`）也要在 `models/` 下，然后 `./gradlew :app:assembleDebug`；产物在 `app/build/outputs/apk/debug/app-debug.apk`，约 330 MB。探针是 `./gradlew :probe:assembleDebug`。两者都只含 arm64-v8a。

应用的调试版开着 WebView 调试：电脑上的 Chrome 打开 `chrome://inspect` 可以看页面；Node 的输出在 logcat 的 `CadenzaNode`，应用一侧在 `CadenzaHost`。

## 模拟器

日常开发可以用 Android 模拟器代替真机：SDK 里装了模拟器和 Android 15 的 x86_64 系统镜像（`system-images/android-35/google_apis/x86_64`），虚拟设备叫 `Cadenza_Phone`（Pixel 7 的 1080×2400，20:9，内存 4 GB）。模拟器用 Windows 的虚拟机监控程序平台（WHPX）加速。

```
"$LOCALAPPDATA/Android/Sdk/emulator/emulator.exe" -avd Cadenza_Phone -gpu angle_indirect
./gradlew :app:assembleDebug -Pcadenza.abis=arm64-v8a,x86_64
adb -s emulator-5554 install -r -g app/build/outputs/apk/debug/app-debug.apk
```

- 默认只构建手机的 arm64-v8a。`-Pcadenza.abis` 加上 x86_64 后，Node 在模拟器里原生运行，不经过 ARM 转译。
- Git Bash 里给 `adb push`、`adb shell` 传手机上的路径时，先 `export MSYS_NO_PATHCONV=1`，否则 `/sdcard/…` 会被改写成 Windows 路径。
- 模拟器的 WebView 没有 WebGPU（「Failed to create WebGPU Context Provider」），依赖 WebGPU 的节奏分析和特效在这里测不了；帧时间、音频输出、后台与省电策略也不代表真机。这些和最终验收仍在真机上做。
- GPU 模式用 `-gpu angle_indirect`：`host` 下旋转屏幕时 WebView（Chrome 124）的渲染进程会崩溃，`swiftshader_indirect` 下横屏画播放页时模拟器会整个退出。两种模式下打开播放页时渲染进程现在都常崩，应用会重新载入页面；播放页的版式在 `tests/phone.cjs` 里查。
- 只改了界面时不必重装：调试版在 `files/dev-app/index.html` 存在时从那里载入页面。`npx vite build --mode app` 之后把 `dist-app` 推到 `/data/local/tmp/dev-app`，用 `run-as app.cadenza` 复制到 `files/dev-app`，再重启应用。装新的 APK 后记得删掉 `files/dev-app`，否则看到的还是旧页面。
- 系统的媒体控制可以用 `adb shell cmd media_session dispatch pause|play|next|previous` 测（等于耳机按键），`adb shell dumpsys media_session` 看会话的状态与位置。
- 测 16 KB 内存页的兼容性用虚拟设备 `Cadenza_Phone_16k`（同样的屏幕，系统镜像是 `system-images/android-35/google_apis_ps16k/x86_64`，`adb shell getconf PAGE_SIZE` 为 16384）。这个镜像自带的 WebView（124）偶尔在自己的 MemoryInfra 线程上崩溃（SIGTRAP，堆栈全在 `libmonochrome_64.so` 里），应用随之退出，重开即可，和应用的原生库无关。

## 探针：在手机上测

手机打开开发者选项里的 USB 调试，连上电脑：

```
adb install -r probe/build/outputs/apk/debug/probe-debug.apk
adb shell getconf PAGE_SIZE
```

`PAGE_SIZE` 是 16384 时，nodejs-mobile 发布包里的 `libnode.so`（按 4 KB 页对齐）加载不了；应用用的是自己编译、按 16 KB 页对齐的版本（`android/node-mobile/build.sh`）。

打开「Cadenza Probe」：

| 测什么 | 怎么测 | 报告里的位置 |
| --- | --- | --- |
| 手机与 WebView（方案第 1 项） | 打开即测：WebGL2、WebGPU、WebCodecs、AudioWorklet、模块 worker、内存 | `device`、`webview` |
| 后台播放（第 3 项） | 点「后台音频：开始」，回到桌面或锁屏，一分钟后回来 | `backgroundAudio` |
| Node 扫描曲库与直读文件（第 4、5 项） | 点「扫描音乐（Node）」，授予音频权限；扫描「音乐」和「下载」文件夹，读每首歌开头 256 KB；随后用 Java 和系统媒体库各做一遍对照 | `musicScan`、`musicScanJava` |
| USB DAC 与比特完美（第 7 项） | 插上 DAC 后点「USB DAC」 | `usbAudio` |

Node 每次启动应用只能运行一次，要重扫就重开应用。报告取回：

```
adb pull /sdcard/Android/data/app.cadenza.probe/files/report.json
adb logcat -s CadenzaProbe CadenzaNode
```

WebView 开着调试，电脑上的 Chrome 打开 `chrome://inspect` 可以看探针页。

第二版加了两项，都要先在仓库根目录构建好要装进来的东西（`npm run build:harness`、`npm run build:app`（字体）、`node scripts/models.mjs`（两个模型）），Gradle 的 `gatherAssets` 再把它们收进 APK，安装包约 570 MB：

- 节奏模型（第 6 项）：页面里调用 `Probe.models()`，Beat This! 与 HTDemucs 各在 CPU、XNNPACK、NNAPI 上跑，结果在 `models`。
- 各主题的帧时间（第 2 项）：页面跳到 `https://appassets.androidplatform.net/assets/harness/harness.html`（渲染测试页，`window.H`），再由电脑经 `chrome://inspect` 的同一个调试端口运行测量脚本，结果用 `Probe.put('frames', …)` 写进报告。`H.pairings` 给出面板上的全部主题。
