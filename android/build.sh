#!/usr/bin/env bash
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)
sdk=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
: "${ANDROID_PLATFORM_JAR:=$sdk/platforms/android-35/android.jar}"
: "${ANDROID_BUILD_TOOLS:=$sdk/build-tools/35.0.0}"
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
[[ -f "$ANDROID_PLATFORM_JAR" && -x "$ANDROID_BUILD_TOOLS/aapt2" ]] || {
    echo 'Android SDK Platform 35 e Build Tools 35.0.0 richiesti.' >&2
    exit 2
}
version=$(sed -n 's/.*android:versionName="\([^"]*\)".*/\1/p' "$repo/android/AndroidManifest.xml")
output=${1:-"$repo/artifacts/trading-brain-$version-debug.apk"}
mkdir -p "$(dirname -- "$output")" "$build/classes" "$build/dex" "$build/java" "$build/assets/web"
cp -R "$repo/src" "$repo/icons" "$build/assets/web/"
cp "$repo/index.html" "$repo/mobile.css" "$repo/manifest.webmanifest" "$repo/pwa-assets.js" "$build/assets/web/"
"$ANDROID_BUILD_TOOLS/aapt2" compile --dir "$repo/android/res" -o "$build/resources.zip"
"$ANDROID_BUILD_TOOLS/aapt2" link -I "$ANDROID_PLATFORM_JAR" --manifest "$repo/android/AndroidManifest.xml" \
    -A "$build/assets" --java "$build/java" -o "$build/resources.apk" "$build/resources.zip"
mapfile -d '' -t sources < <(find "$repo/android/src" "$build/java" -name '*.java' -print0)
javac --release 11 -classpath "$ANDROID_PLATFORM_JAR" -d "$build/classes" "${sources[@]}"
jar cf "$build/classes.jar" -C "$build/classes" .
"$ANDROID_BUILD_TOOLS/d8" --min-api 26 --lib "$ANDROID_PLATFORM_JAR" --output "$build/dex" "$build/classes.jar"
(cd "$build/dex" && zip -q "$build/resources.apk" ./*.dex)
"$ANDROID_BUILD_TOOLS/zipalign" -f -p 4 "$build/resources.apk" "$build/aligned.apk"
if [[ ${ANDROID_UNSIGNED:-0} == 1 ]]; then
    cp "$build/aligned.apk" "$output"
else
    : "${ANDROID_DEBUG_KEYSTORE:?Impostare un percorso privato Android per la chiave debug}"
    if [[ ! -f "$ANDROID_DEBUG_KEYSTORE" ]]; then
        mkdir -p "$(dirname -- "$ANDROID_DEBUG_KEYSTORE")"
        (umask 077; keytool -genkeypair -keystore "$ANDROID_DEBUG_KEYSTORE" -storepass android -keypass android \
            -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 3650 -dname 'CN=Trading Brain Debug')
    fi
    "$ANDROID_BUILD_TOOLS/apksigner" sign --ks "$ANDROID_DEBUG_KEYSTORE" --ks-key-alias androiddebugkey \
        --ks-pass pass:android --key-pass pass:android --out "$output" "$build/aligned.apk"
    "$ANDROID_BUILD_TOOLS/apksigner" verify --verbose "$output"
    rm -f "$output.idsig"
fi
(cd "$(dirname -- "$output")" && sha256sum "$(basename -- "$output")" > "$(basename -- "$output").sha256")
