#!/bin/bash
# JS-only package: build/outputs/inkloop-js.snplg. No Java or Android SDK.
# It is what Ratta's buildPlugin.sh produces when a plugin has no native code
# (bundle + assets + icon + PluginConfig.json, zipped); SuperClaude ships its
# plugin this way. Without react-native-fs this build can run Done and read
# settings, but Fetch reports that it cannot save files.
set -euo pipefail
cd "$(dirname "$0")/.."

gen=build/generated-js
out=build/outputs
rm -rf "$gen" && mkdir -p "$gen" "$out"

CI=1 npx react-native bundle --entry-file index.js --platform android --dev false \
  --bundle-output "$gen/inkloop.bundle" --assets-dest "$gen"

cp assets/icon.png "$gen/icon.png"
node -e '
  const fs = require("fs");
  const cfg = JSON.parse(fs.readFileSync("PluginConfig.json", "utf8"));
  cfg.iconPath = "/icon.png";
  fs.writeFileSync(process.argv[1], JSON.stringify(cfg, null, 2));
' "$gen/PluginConfig.json"

rm -f "$out/inkloop-js.snplg"
(cd "$gen" && zip -qr "../outputs/inkloop-js.snplg" .)
echo "$(pwd)/$out/inkloop-js.snplg"
