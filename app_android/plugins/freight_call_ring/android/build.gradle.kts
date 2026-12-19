plugins {
    id("com.android.library")
    id("org.jetbrains.kotlin.android")
}

group = "br.com.matopibalog.freight_call_ring"
version = "1.0"

android {
    namespace = "br.com.matopibalog.freight_call_ring"
    compileSdk = flutter.compileSdkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlin {
        compilerOptions {
            jvmTarget.set(org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17)
        }
    }

    sourceSets {
        getByName("main") {
            java.srcDirs("src/main/kotlin")
        }
    }

    defaultConfig {
        minSdk = flutter.minSdkVersion
    }
}
