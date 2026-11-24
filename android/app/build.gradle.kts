import java.util.Properties

plugins {
    id("com.android.application")
}

// The release key lives outside the project (~/.youtube-android-keystore/keystore.properties, or the file named by
// YOUTUBE_ANDROID_KEYSTORE_PROPERTIES) and is never committed. Without it, a release build is unsigned.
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
        versionCode = 1
        versionName = "0.1.0"
    }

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
            signingConfigs.findByName("release")?.let { signingConfig = it }
        }
    }
}

dependencies {
    implementation("androidx.webkit:webkit:1.12.1")
}
