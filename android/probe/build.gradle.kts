// The probe: a WebView page that reports what the phone's WebView can do, native checks (page size, USB mixer
// attributes), Node started from nodejs-mobile scanning the music folder, and Web Audio left playing in the background.
// Its report goes to logcat (tag CadenzaProbe) and to files/report.json under the app's external files directory.
import java.io.File

plugins {
    id("com.android.application")
}

// nodejs-mobile's prebuilt package, outside the repository (docs/MAINTENANCE.md, Android toolchain): its headers and
// libnode.so. -Pcadenza.nodeMobile=<dir> points elsewhere.
val nodeMobile: File =
    (findProperty("cadenza.nodeMobile") as String?)?.let(::File)
        ?: File(System.getenv("LOCALAPPDATA") ?: "", "Android/nodejs-mobile/v18.20.4")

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
}
