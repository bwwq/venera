#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS_DIR="${CNB_TOOLS_DIR:-/opt/venera-build-tools}"
FLUTTER_VERSION="3.41.4"
NDK_VERSION="28.0.13004108"

mkdir -p "$TOOLS_DIR"

echo "==> [1/5] Checking system packages & JDK 17..."
if ! command -v java >/dev/null 2>&1 || ! java -version 2>&1 | grep -q '17\.'; then
  apt-get update -y
  apt-get install -y --no-install-recommends \
    curl git unzip xz-utils zip ca-certificates build-essential pkg-config \
    openjdk-17-jdk-headless clang cmake ninja-build
fi
export JAVA_HOME="${JAVA_HOME:-/usr/lib/jvm/java-17-openjdk-amd64}"
export PATH="$JAVA_HOME/bin:$PATH"

echo "==> [2/5] Checking Rust toolchain (required by rhttp)..."
export CARGO_HOME="${CARGO_HOME:-$TOOLS_DIR/cargo}"
export RUSTUP_HOME="${RUSTUP_HOME:-$TOOLS_DIR/rustup}"
export PATH="$CARGO_HOME/bin:$PATH"
if ! command -v rustc >/dev/null 2>&1; then
  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
fi
rustup target add aarch64-linux-android armv7-linux-androideabi x86_64-linux-android

echo "==> [3/5] Checking Android SDK & NDK $NDK_VERSION..."
export ANDROID_SDK_ROOT="${ANDROID_SDK_ROOT:-$TOOLS_DIR/android-sdk}"
export ANDROID_HOME="$ANDROID_SDK_ROOT"
export PATH="$ANDROID_SDK_ROOT/cmdline-tools/latest/bin:$ANDROID_SDK_ROOT/platform-tools:$PATH"
if [ ! -x "$ANDROID_SDK_ROOT/cmdline-tools/latest/bin/sdkmanager" ]; then
  mkdir -p "$ANDROID_SDK_ROOT/cmdline-tools"
  curl -fL -o "$TOOLS_DIR/cmdline-tools.zip" \
    "https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip"
  unzip -q "$TOOLS_DIR/cmdline-tools.zip" -d "$ANDROID_SDK_ROOT/cmdline-tools"
  mv "$ANDROID_SDK_ROOT/cmdline-tools/cmdline-tools" "$ANDROID_SDK_ROOT/cmdline-tools/latest"
  rm -f "$TOOLS_DIR/cmdline-tools.zip"
fi
yes | sdkmanager --licenses >/dev/null || true
sdkmanager \
  "platform-tools" \
  "platforms;android-35" \
  "platforms;android-36" \
  "build-tools;35.0.0" \
  "ndk;$NDK_VERSION"

echo "==> [4/5] Checking Flutter $FLUTTER_VERSION..."
export FLUTTER_HOME="$TOOLS_DIR/flutter-$FLUTTER_VERSION"
export PATH="$FLUTTER_HOME/bin:$PATH"
if [ ! -x "$FLUTTER_HOME/bin/flutter" ]; then
  curl -fL -o "$TOOLS_DIR/flutter.tar.xz" \
    "https://storage.googleapis.com/flutter_infra_release/releases/stable/linux/flutter_linux_${FLUTTER_VERSION}-stable.tar.xz"
  tar -xf "$TOOLS_DIR/flutter.tar.xz" -C "$TOOLS_DIR"
  mv "$TOOLS_DIR/flutter" "$FLUTTER_HOME"
  rm -f "$TOOLS_DIR/flutter.tar.xz"
fi
git config --global --add safe.directory "$FLUTTER_HOME" || true
flutter config --android-sdk "$ANDROID_SDK_ROOT" --no-analytics

echo "==> [5/5] Preparing signing key & building Android Release APK..."
cd "$ROOT_DIR"
if [ ! -f "android/key.properties" ]; then
  echo "android/key.properties not found; generating local self-signed keystore..."
  KEYSTORE_PATH="$ROOT_DIR/android/app/venera-selfsigned.jks"
  if [ ! -f "$KEYSTORE_PATH" ]; then
    keytool -genkey -v \
      -keystore "$KEYSTORE_PATH" \
      -keyalg RSA -keysize 2048 -validity 10000 \
      -alias venera \
      -storepass venera123456 -keypass venera123456 \
      -dname "CN=Venera, OU=Dev, O=Venera, L=CN, ST=CN, C=CN"
  fi
  cat > android/key.properties <<EOF
storePassword=venera123456
keyPassword=venera123456
keyAlias=venera
storeFile=venera-selfsigned.jks
EOF
fi

flutter pub get
flutter build apk --release

mkdir -p "$ROOT_DIR/dist"
cp -f build/app/outputs/flutter-apk/*.apk "$ROOT_DIR/dist/"
echo "==> Build succeeded! Output APKs:"
ls -lh "$ROOT_DIR/dist/"*.apk
