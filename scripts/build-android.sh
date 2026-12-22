#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ANDROID_DIR="$ROOT_DIR/android"
MAIN_DIR="$ANDROID_DIR/app/src/main"
BUILD_DIR="$ANDROID_DIR/build"
DIST_DIR="$ROOT_DIR/dist"
OUT_APK="${OUT_APK:-$DIST_DIR/PuzzleRoom-android.apk}"

SDK_ROOT="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}"
if [[ -z "$SDK_ROOT" || ! -d "$SDK_ROOT" ]]; then
  echo "ERROR: ANDROID_HOME / ANDROID_SDK_ROOT is not set. Run inside: nix develop path:.#android" >&2
  exit 1
fi

BUILD_TOOLS_DIR="$(find -L "$SDK_ROOT/build-tools" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
PLATFORM_DIR="$(find -L "$SDK_ROOT/platforms" -mindepth 1 -maxdepth 1 -type d | sort -V | tail -n 1)"
ANDROID_JAR="$PLATFORM_DIR/android.jar"

AAPT2="$BUILD_TOOLS_DIR/aapt2"
D8="$BUILD_TOOLS_DIR/d8"
ZIPALIGN="$BUILD_TOOLS_DIR/zipalign"
APKSIGNER="$BUILD_TOOLS_DIR/apksigner"

run_host_tool() {
  local bin="$1"
  shift
  if [[ -n "${PR_X86_LD:-}" && "$(uname -m)" == "aarch64" ]]; then
    qemu-x86_64 "$PR_X86_LD" --library-path "${PR_X86_LIB}:${BUILD_TOOLS_DIR}/lib64" "$bin" "$@"
  else
    "$bin" "$@"
  fi
}

echo "==> SDK: $SDK_ROOT"
echo "==> Build-tools: $(basename "$BUILD_TOOLS_DIR") | Platform: $(basename "$PLATFORM_DIR")"

rm -rf "$BUILD_DIR"
mkdir -p "$BUILD_DIR/res_flat" "$BUILD_DIR/gen" "$BUILD_DIR/classes" "$BUILD_DIR/dex" "$BUILD_DIR/assets/www" "$DIST_DIR"

# 1. Stage web assets & app icon
cp -r "$ROOT_DIR/src/renderer" "$BUILD_DIR/assets/www/renderer"
cp -r "$ROOT_DIR/src/shared" "$BUILD_DIR/assets/www/shared"
mkdir -p "$MAIN_DIR/res/mipmap-xxxhdpi"
cp "$ROOT_DIR/build/icon.png" "$MAIN_DIR/res/mipmap-xxxhdpi/ic_launcher.png"

# 2. Compile & link Android resources + assets
echo "==> Compiling resources with aapt2..."
run_host_tool "$AAPT2" compile --dir "$MAIN_DIR/res" -o "$BUILD_DIR/res.zip"
run_host_tool "$AAPT2" link \
  -I "$ANDROID_JAR" \
  --manifest "$MAIN_DIR/AndroidManifest.xml" \
  --min-sdk-version 28 \
  --target-sdk-version 35 \
  --java "$BUILD_DIR/gen" \
  -A "$BUILD_DIR/assets" \
  -o "$BUILD_DIR/unaligned.apk" \
  "$BUILD_DIR/res.zip"

# 3. Compile Java sources
echo "==> Compiling Java..."
JAVA_FILES=()
while IFS= read -r f; do JAVA_FILES+=("$f"); done < <(find "$MAIN_DIR/java" "$BUILD_DIR/gen" -name "*.java")
javac --release 11 -cp "$ANDROID_JAR" -d "$BUILD_DIR/classes" "${JAVA_FILES[@]}"

# 4. Dex with d8
echo "==> Converting bytecode to DEX with d8..."
CLASS_FILES=()
while IFS= read -r f; do CLASS_FILES+=("$f"); done < <(find "$BUILD_DIR/classes" -name "*.class")
"$D8" --min-api 28 --lib "$ANDROID_JAR" --output "$BUILD_DIR/dex" "${CLASS_FILES[@]}"

# 5. Add classes.dex to APK
echo "==> Packaging classes.dex into APK..."
(cd "$BUILD_DIR/dex" && zip -q -u "$BUILD_DIR/unaligned.apk" classes.dex)

# 6. Align APK
echo "==> Running zipalign..."
run_host_tool "$ZIPALIGN" -f 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

# 7. Sign APK (supports CI release keystore via env vars, or persistent local debug keystore)
KEYSTORE_DIR="${HOME}/.android"
KEYSTORE="${ANDROID_KEYSTORE_PATH:-$KEYSTORE_DIR/puzzleroom-debug.keystore}"
KS_PASS="${ANDROID_KEYSTORE_PASS:-puzzleroom}"
KEY_ALIAS="${ANDROID_KEY_ALIAS:-puzzleroom}"
KEY_PASS="${ANDROID_KEY_PASS:-$KS_PASS}"
mkdir -p "$(dirname "$KEYSTORE")"
if [[ ! -f "$KEYSTORE" ]]; then
  echo "==> Generating persistent signing keystore at $KEYSTORE..."
  keytool -genkeypair -v \
    -keystore "$KEYSTORE" \
    -storepass "$KS_PASS" \
    -keypass "$KEY_PASS" \
    -alias "$KEY_ALIAS" \
    -keyalg RSA \
    -keysize 2048 \
    -validity 10000 \
    -dname "CN=Puzzle Room, OU=App, O=PuzzleRoom, L=Local, S=Local, C=US"
fi

echo "==> Signing APK with apksigner..."
"$APKSIGNER" sign \
  --ks "$KEYSTORE" \
  --ks-key-alias "$KEY_ALIAS" \
  --ks-pass "pass:$KS_PASS" \
  --key-pass "pass:$KEY_PASS" \
  --out "$OUT_APK" \
  "$BUILD_DIR/aligned.apk"

"$APKSIGNER" verify --verbose "$OUT_APK"
ls -lh "$OUT_APK"
echo "==> Built: $OUT_APK"
