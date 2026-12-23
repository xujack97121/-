#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
builder="$PWD/node_modules/.bin/electron-builder"
if [[ -n "${CI:-}" ]]; then
  if [[ -n "${CSC_LINK:-}" ]]; then
    : "${CSC_NAME:?配置签名证书的名称或指纹}"
    "$builder" --mac dmg zip --arm64 --publish never -c.mac.identity="$CSC_NAME" -c.forceCodeSigning=true
  else
    unset CSC_LINK CSC_KEY_PASSWORD CSC_NAME
    "$builder" --mac dmg --arm64 --publish never
  fi
  exit 0
fi
stage=$(mktemp -d "${TMPDIR:-/tmp}/xhs-package.XXXXXX")
trap 'rm -rf "$stage"' EXIT
"$builder" --mac dir --arm64 --publish never -c.electronDist="$PWD/node_modules/electron/dist" -c.directories.output="$stage"
bash scripts/open-mac-preview.sh "$stage/mac-arm64/小红书多账号采集工作台.app"
