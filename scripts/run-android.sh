#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
bash "$ROOT_DIR/scripts/build-android.sh"
adb install -r "$ROOT_DIR/dist/PuzzleRoom-android.apk"
adb shell am start -n fun.puzzleroom.app/.MainActivity
