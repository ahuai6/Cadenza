// Cadenza for Android: a Kotlin shell around the system WebView, which shows the same interface as the desktop
// (dist-app), with the desktop's main-process code run by nodejs-mobile (android/host, bundled). See
// docs/records/ANDROID-PLAN.md and android/README.md.
import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import java.io.File
import java.util.Properties

plugins {
    id("com.android.application")
}

// nodejs-mobile, outside the repository (docs/MAINTENANCE.md, Android toolchain): its headers and libnode.so, built
// from source with full ICU and 16 KB page alignment (android/node-mobile/build.sh; the release package has neither).
// -Pcadenza.nodeMobile=<dir> points elsewhere.
val nodeMobile: File =
    (findProperty("cadenza.nodeMobile") as String?)?.let(::File)
        ?: File(System.getenv("LOCALAPPDATA") ?: "", "Android/nodejs-mobile/v18.20.4-icu")

// the ABIs built: the phones' arm64-v8a by default; -Pcadenza.abis=arm64-v8a,x86_64 adds the x86_64 emulator's own
// (nodejs-mobile ships both; under the emulator's ARM translation Node would run translated, so it gets its own)
val abis: List<String> =
    ((findProperty("cadenza.abis") as String?) ?: "arm64-v8a").split(',').map(String::trim).filter(String::isNotEmpty)

// what the app takes from the rest of the repository, built first by its own commands (npm run build:android:
// the interface, the host bundle; node scripts/models.mjs for the rhythm models)
val repo: File = rootDir.parentFile

/** The interface, the host's Node bundle and the rhythm models for the page's WebGPU kernels, gathered as the app's
 *  generated assets: app/ (served to the WebView), node/ (boot.cjs, main.cjs), models/. */
abstract class GatherAssets : DefaultTask() {
    @get:InputDirectory
    abstract val page: DirectoryProperty

    @get:InputDirectory
    abstract val host: DirectoryProperty

    @get:InputDirectory
    abstract val models: DirectoryProperty

    @get:OutputDirectory
    abstract val out: DirectoryProperty

    @get:Inject
    abstract val fs: FileSystemOperations

    @TaskAction
    fun gather() {
        fs.sync {
            into(out)
            from(page) { into("app") }
            from(host) {
                into("node")
                include("boot.cjs", "main.cjs")
            }
            from(models) {
                into("models")
                include("*-wgsl.bin")
            }
        }
    }
}

val gatherAssets = tasks.register<GatherAssets>("gatherAssets") {
    page.set(File(repo, "dist-app"))
    host.set(File(repo, "android/host/dist"))
    models.set(File(repo, "models"))
}

// The audio program (native/cadenza-audio, built per ABI by npm run build:native:android), packed as a native library
// (lib*.so): the system unpacks those where the app may run a program, and Node starts it as on the desktop.
val rustTargets = mapOf("arm64-v8a" to "aarch64-linux-android", "x86_64" to "x86_64-linux-android")
val audioLibs = layout.buildDirectory.dir("generated/cadenza-audio")
val gatherAudio = tasks.register<Copy>("gatherAudio") {
    for (abi in abis) {
        val target = rustTargets[abi] ?: error("no Rust target for $abi")
        from(File(repo, "native/cadenza-audio/target/$target/release/cadenza-audio")) {
            into(abi)
            rename { "libcadenza_audio.so" }
        }
        // the app's own USB audio driver (native/usb-direct), loaded by UsbDirect.kt
        from(File(repo, "native/usb-direct/target/$target/release/libcadenza_usb.so")) {
            into(abi)
        }
    }
    into(audioLibs)
}
tasks.matching { it.name.startsWith("merge") && it.name.endsWith("JniLibFolders") }.configureEach { dependsOn(gatherAudio) }

extensions.getByType<ApplicationAndroidComponentsExtension>().onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(gatherAssets, GatherAssets::out)
}

// (the desktop's version: one number for both)
val appVersion: String =
    Regex("\"version\"\\s*:\\s*\"([^\"]+)\"").find(File(repo, "package.json").readText())!!.groupValues[1]
// (and the number Android orders updates by, from it: 4.1.0 is 40100 — an update must have a larger one)
// (-PcadenzaVersionCode, or ORG_GRADLE_PROJECT_cadenzaVersionCode, overrides it: a version published again under its
// own number after later ones, which a phone must still take as an update)
val appVersionCode: Int =
    (findProperty("cadenzaVersionCode") as String?)?.toInt()
        ?: Regex("""^(\d+)\.(\d+)\.(\d+)""").find(appVersion)!!.destructured.let { (a, b, c) ->
            a.toInt() * 10000 + b.toInt() * 100 + c.toInt()
        }

// The release key, outside the repository (docs/MAINTENANCE.md, Android signing): a properties file with storeFile,
// storePassword, keyAlias and keyPassword, made once by android/signing/new-key.ps1. -Pcadenza.signing=<file> points
// elsewhere. Without it a release build stops rather than make an APK that cannot update the one installed.
val signingFile: File =
    (findProperty("cadenza.signing") as String?)?.let(::File)
        ?: File(System.getProperty("user.home"), ".cadenza-signing/signing.properties")
val signing: Properties? =
    signingFile.takeIf(File::isFile)?.let { f -> Properties().apply { f.inputStream().use { load(it) } } }

android {
    namespace = "app.cadenza"
    compileSdk = 36
    ndkVersion = "28.2.13676358"

    defaultConfig {
        applicationId = "app.cadenza"
        // (Android 12: the plan's floor, user 2026-12-06)
        minSdk = 31
        targetSdk = 36
        versionCode = appVersionCode
        versionName = appVersion
        ndk { abiFilters += abis }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared", "-DNODE_MOBILE=${nodeMobile.invariantSeparatorsPath}")
            }
        }
    }
    signingConfigs {
        if (signing != null) {
            create("release") {
                storeFile = File(signingFile.parentFile, signing.getProperty("storeFile"))
                storePassword = signing.getProperty("storePassword")
                keyAlias = signing.getProperty("keyAlias")
                keyPassword = signing.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("release") {
            signingConfig = signingConfigs.findByName("release")
        }
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
    sourceSets {
        getByName("main") {
            jniLibs.directories.add(File(nodeMobile, "bin").path)
            jniLibs.directories.add(audioLibs.get().asFile.path)
        }
    }
    androidResources {
        // (the models and the fonts are served straight from the APK: stored, not compressed, so a range is a seek)
        noCompress += listOf("bin", "woff2", "ttf", "otf")
    }
    packaging {
        // (the native libraries are unpacked on install: the audio program is run as a file, which a library left in
        // the APK is not; libnode.so is unpacked with it)
        jniLibs.useLegacyPackaging = true
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

// (a release build without the key stops before anything is built, saying where the key is looked for)
gradle.taskGraph.whenReady {
    if (signing == null && allTasks.any { it.path == ":app:assembleRelease" }) {
        throw GradleException("no release key: ${signingFile.path} (android/signing/new-key.ps1, docs/MAINTENANCE.md)")
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
    // the standard output: the player, its system controls and service (NativePlayer, PlaybackService)
    implementation("androidx.media3:media3-exoplayer:1.11.1")
    implementation("androidx.media3:media3-session:1.11.1")
}
