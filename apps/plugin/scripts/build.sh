#!/bin/bash
# Full package with react-native-fs: build/outputs/inkloop.snplg.
# Runs Ratta's unmodified buildPlugin.sh (from @supernote-plugin/sn-plugin-template
# 1.0.13), which bundles the JS, sees native code in node_modules, runs the
# Gradle task buildCustomApkDebug, adds the APK as app.npk and lists the
# React packages in the generated PluginConfig.json.
# Uses the toolchain from setup-toolchain.sh when present, else your own
# JAVA_HOME / ANDROID_HOME. Structure follows supernote-send-to-mac's build-plugin.sh.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

T="${TOOLCHAIN_DIR:-$HOME/.cache/inkloop-plugin-toolchain}"
if [[ -d "$T/jdk" ]]; then
  export JAVA_HOME="$T/jdk/Contents/Home"
  export ANDROID_HOME="$T/android-sdk"
  export GRADLE_USER_HOME="$T/gradle"
  export PATH="$JAVA_HOME/bin:$PATH"
fi
if [[ -z "${JAVA_HOME:-}" || -z "${ANDROID_HOME:-}" ]]; then
  echo "Need JAVA_HOME and ANDROID_HOME. Run: npm run setup-toolchain" >&2
  exit 1
fi
# Java sometimes hangs on IPv6 to download hosts where curl does not (send-to-mac).
export JAVA_TOOL_OPTIONS="${JAVA_TOOL_OPTIONS:-} -Djava.net.preferIPv4Stack=true"

cd "$ROOT"
[[ -d node_modules ]] || npm ci
npx tsc --noEmit
npx vitest run
rm -rf build/generated build/outputs/inkloop.zip build/outputs/inkloop.snplg
./buildPlugin.sh
rm -f android_project_react_packages.txt

# buildPlugin.sh still writes a package when Gradle fails, just without the
# native module; that package cannot Fetch. Refuse to hand one over.
PKG=build/outputs/inkloop.snplg
PKG_FILES="$(unzip -l "$PKG")"
PKG_CONFIG="$(unzip -p "$PKG" PluginConfig.json)"
if [[ "$PKG_FILES" != *" app.npk"* || "$PKG_CONFIG" != *"com.rnfs.RNFSPackage"* ]]; then
  echo "ERROR: $PKG lacks app.npk or com.rnfs.RNFSPackage (the Gradle step failed; see above)." >&2
  exit 1
fi
echo "Plugin package: $ROOT/$PKG"
