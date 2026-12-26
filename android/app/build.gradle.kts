import java.util.Properties

plugins {
    id("com.android.application")
}

// The release key lives outside the project (~/.youtube-android-keystore/keystore.properties, or the file named by
// YOUTUBE_ANDROID_KEYSTORE_PROPERTIES) and is never committed. Without it, a release build is signed with the debug key.
val keystoreProps = Properties().apply {
    val file = System.getenv("YOUTUBE_ANDROID_KEYSTORE_PROPERTIES")?.let { File(it) }
        ?: File(System.getProperty("user.home"), ".youtube-android-keystore/keystore.properties")
    if (file.exists()) file.inputStream().use { load(it) }
}

android {
    namespace = "app.youtube.android"
    compileSdk = 35

    defaultConfig {
        applicationId = "app.youtube.android"
        minSdk = 26
        targetSdk = 35
        versionCode = 30
        versionName = "0.8.4"
        // The video engine (Python and yt-dlp) is a native library per processor type; phones and tablets from the last years are arm64.
        ndk { abiFilters += listOf("arm64-v8a") }
    }

    // yt-dlp's Python is unpacked from the native libraries at run time, so they must be stored in the package unpacked.
    packaging { jniLibs { useLegacyPackaging = true } }

    // The app's pages and scripts live in ../../www and are copied into the package as assets.
    sourceSets["main"].assets.srcDir("../../www")

    signingConfigs {
        if (keystoreProps.containsKey("storeFile")) {
            create("release") {
                storeFile = File(keystoreProps.getProperty("storeFile"))
                storePassword = keystoreProps.getProperty("storePassword")
                keyAlias = keystoreProps.getProperty("keyAlias")
                keyPassword = keystoreProps.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = false
            // Releases are built this way, not as debug builds, so the app cannot be inspected over USB. Without a release key they are
            // signed with the debug key, as earlier versions were, so each one still installs over the last.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.18.0")
    // yt-dlp on the phone: it finds the video and sound addresses, as it does in the desktop app.
    implementation("io.github.junkfood02.youtubedl-android:library:0.18.1")
}
