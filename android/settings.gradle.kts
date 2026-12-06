// The Android side of Cadenza (docs/records/ANDROID-PLAN.md): the app itself (app), and the probe, a throwaway app that
// measured what a real phone gives the plan's first questions (section 4) before the host was written.
// (Maven Central by its other address: repo.maven.apache.org, the one mavenCentral() and the plugin portal use, is cut
// off at the TLS handshake from the development machine's network; repo1.maven.org serves the same repository)
pluginManagement {
    repositories {
        google()
        maven("https://repo1.maven.org/maven2/")
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        maven("https://repo1.maven.org/maven2/")
    }
}
rootProject.name = "cadenza-android"
include(":probe", ":app")
