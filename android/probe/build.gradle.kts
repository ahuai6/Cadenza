// The probe: a WebView page that reports what the phone's WebView can do, native checks (page size, USB mixer
// attributes), Node started from nodejs-mobile scanning the music folder, Web Audio left playing in the background; and
// (second version) the render harness with the app's fonts for each theme's frame times, and the rhythm networks under
// ONNX Runtime. Its report goes to logcat (tag CadenzaProbe) and to files/report.json under the app's external files
// directory.
import com.android.build.api.variant.ApplicationAndroidComponentsExtension
import java.io.File

plugins {
    id("com.android.application")
}

// nodejs-mobile's prebuilt package, outside the repository (docs/MAINTENANCE.md, Android toolchain): its headers and
// libnode.so. -Pcadenza.nodeMobile=<dir> points elsewhere.
val nodeMobile: File =
    (findProperty("cadenza.nodeMobile") as String?)?.let(::File)
        ?: File(System.getenv("LOCALAPPDATA") ?: "", "Android/nodejs-mobile/v18.20.4")

// what the second version takes from the rest of the repository, built first by the desktop's own commands
// (npm run build:harness, npm run build:app for the fonts, node scripts/models.mjs for the networks)
val repo: File = rootDir.parentFile

/** The harness page (with the app's local fonts named, as the desktop page does: vite.config.ts), the fonts, and the two
 *  rhythm networks, gathered as the probe's generated assets. */
abstract class GatherAssets : DefaultTask() {
    @get:InputDirectory
    abstract val harness: DirectoryProperty

    @get:InputDirectory
    abstract val fonts: DirectoryProperty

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
            from(harness) {
                into("harness")
                filesMatching("harness.html") {
                    filter { it.replace("<head>", "<head><script>window.CADENZA_FONTS='fonts/';</script>") }
                }
            }
            from(fonts) { into("harness/fonts") }
            from(models) {
                into("models")
                include("beat_this.onnx", "htdemucs.onnx")
            }
        }
    }
}

val gatherAssets = tasks.register<GatherAssets>("gatherAssets") {
    harness.set(File(repo, "dist-harness"))
    fonts.set(File(repo, "dist-app/fonts"))
    models.set(File(repo, "models/native"))
}

extensions.getByType<ApplicationAndroidComponentsExtension>().onVariants { variant ->
    variant.sources.assets?.addGeneratedSourceDirectory(gatherAssets, GatherAssets::out)
}

android {
    namespace = "app.cadenza.probe"
    compileSdk = 36
    ndkVersion = "28.2.13676358"

    defaultConfig {
        applicationId = "app.cadenza.probe"
        // (Android 12: the plan's floor, user 2026-12-06)
        minSdk = 31
        targetSdk = 36
        versionCode = 1
        versionName = "0.1"
        ndk { abiFilters += "arm64-v8a" }
        externalNativeBuild {
            cmake {
                arguments += listOf("-DANDROID_STL=c++_shared", "-DNODE_MOBILE=${nodeMobile.invariantSeparatorsPath}")
            }
        }
    }
    externalNativeBuild {
        cmake {
            path = file("src/main/cpp/CMakeLists.txt")
            version = "3.22.1"
        }
    }
    sourceSets {
        getByName("main") { jniLibs.directories.add(File(nodeMobile, "bin").path) }
    }
    androidResources {
        // (the networks opened in place from the APK's own file: stored, not compressed — ModelTiming.unpack)
        noCompress += "onnx"
    }
    packaging {
        // (libnode.so is loaded from the APK as it stands: stored, not compressed)
        jniLibs.useLegacyPackaging = false
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
    // (the desktop's version: electron/infer.cjs runs the same files on onnxruntime-node 1.31.1)
    implementation("com.microsoft.onnxruntime:onnxruntime-android:1.31.1")
}
