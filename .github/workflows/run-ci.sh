#!/usr/bin/env bash
set -euo pipefail

log_dir="${ANDROID_LOG_DIR:-$PWD/.tmp/android-logs}"
appium_port="${APPIUM_PORT:-4723}"
export APPIUM_URL="http://127.0.0.1:$appium_port/"
mkdir -p "$log_dir"
vmstat -w 5 > "$log_dir/resources.log" &
resource_pid=$!
node_modules/.bin/journey-executor-appium appium serve \
  --address 127.0.0.1 --port "$appium_port" --log "$log_dir/appium.log" &
appium_pid=$!
adb -s "$ANDROID_UDID" logcat > "$log_dir/logcat.log" 2>&1 &
logcat_pid=$!
cleanup() {
  kill "$appium_pid" "$logcat_pid" "$resource_pid" 2>/dev/null || true
  wait "$appium_pid" "$logcat_pid" "$resource_pid" 2>/dev/null || true
  free -h > "$log_dir/memory-after.txt" 2>&1 || true
  sudo -n dmesg --level=err,warn > "$log_dir/kernel.log" 2>&1 || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

ready=0
for attempt in $(seq 1 60); do
  if curl --fail --silent --connect-timeout 2 --max-time 5 "$APPIUM_URL"status > "$log_dir/appium-status.json"; then
    ready=1
    break
  fi
  if ! kill -0 "$appium_pid" 2>/dev/null; then
    cat "$log_dir/appium.log"
    exit 1
  fi
  sleep 1
done
if [ "$ready" != 1 ]; then
  echo 'Appium startup timed out' >&2
  exit 1
fi
adb -s "$ANDROID_UDID" shell getprop > "$log_dir/device-properties.txt"
# A fresh Google APIs image can leave a launcher ANR dialog above the app.
# Clear that launcher before the journey, keeping Nextcloud errors visible.
adb -s "$ANDROID_UDID" shell am force-stop com.google.android.apps.nexuslauncher
pnpm --filter @journey-mesh/example-nextcloud-filesharing android:check
select_args=()
if [ -n "${JOURNEY_MESH_TEST-native-recipient-sharing}" ]; then
  select_args=(--test "${JOURNEY_MESH_TEST-native-recipient-sharing}")
fi
if ! pnpm --filter @journey-mesh/example-nextcloud-filesharing exec journey-mesh validate mesh.yaml "${select_args[@]}" >/dev/null 2>&1; then
  pnpm --filter @journey-mesh/example-nextcloud-filesharing exec journey-mesh materialise mesh.yaml "${select_args[@]}"
fi
pnpm --filter @journey-mesh/example-nextcloud-filesharing exec journey-mesh test mesh.yaml "${select_args[@]}"
