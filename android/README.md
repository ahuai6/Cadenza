# Cadenza 安卓版

安卓版的方案与用户的决定见 [安卓版方案](../docs/records/ANDROID-PLAN.md)。现在这里只有一个模块 `probe`：一个用完即弃的探针应用，在真手机上测方案第四节的问题，测完再写真正的宿主。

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
- nodejs-mobile 的预编译包不在仓库里，默认取 `%LOCALAPPDATA%\Android\nodejs-mobile\v18.20.4`，可用 `-Pcadenza.nodeMobile=<目录>` 指定。

产物在 `probe/build/outputs/apk/debug/probe-debug.apk`，只含 arm64-v8a。

## 在手机上测

手机打开开发者选项里的 USB 调试，连上电脑：

```
adb install -r probe/build/outputs/apk/debug/probe-debug.apk
adb shell getconf PAGE_SIZE
```

`PAGE_SIZE` 是 16384 时，nodejs-mobile 发布包里的 `libnode.so`（按 4 KB 页对齐）加载不了，要自己编译它。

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
