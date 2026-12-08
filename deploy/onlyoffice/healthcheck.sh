#!/usr/bin/env bash
# The pinned 10.0.0.1 entrypoint starts HTTP before generating fonts, themes
# and JavaScript caches, then restarts the document workers. Its final log-tail
# stage starts only after those tasks finish. A healthy HTTP response alone
# would admit an editing session just before that restart.
# Revalidate this startup-stage check when changing the pinned image.
set -u

entrypoint_ready=false
for cmdline in /proc/[0-9]*/cmdline; do
  process_args=()
  mapfile -d '' -t process_args < "$cmdline" 2>/dev/null || continue
  process_command="${process_args[0]:-}"
  if [[ "${process_command##*/}" == tail && "${process_args[1]:-}" == -F \
    && "${process_args[2]:-}" == /var/log/onlyoffice/* ]]; then
    entrypoint_ready=true
    break
  fi
done
[[ "$entrypoint_ready" == true ]] || exit 1
[[ "$(curl --max-time 4 --fail --silent http://127.0.0.1/healthcheck)" == true ]]
