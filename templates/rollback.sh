#!/usr/bin/env bash
# Puts the previous release back without building it again. ship runs this on
# the server as root; with --dry-run it only says what it would do.
# Data and database changes are not rolled back.
set -euo pipefail

APP=@APP@
HEALTH_URL=@HEALTH_URL@

ROOT=/srv/$APP
NOW=$(readlink "$ROOT/current" || true)
BACK=$(readlink "$ROOT/previous" || true)
if [ -z "$BACK" ] || [ ! -e "$BACK/.ship-built" ]; then echo 'there is no previous release'; exit 1; fi
echo "$(basename "$NOW") -> $(basename "$BACK")"
if [ "${1:-}" = --dry-run ]; then exit 0; fi

ln -sfn "$BACK" "$ROOT/current.new"
mv -T "$ROOT/current.new" "$ROOT/current"
ln -sfn "$NOW" "$ROOT/previous"
basename "$BACK" > "$ROOT/deployed-sha"
systemctl reset-failed "$APP" 2>/dev/null || true
systemctl restart "$APP"
for _ in $(seq 30); do
  if systemctl is-active --quiet "$APP" && curl -fsS -o /dev/null --max-time 5 "$HEALTH_URL" 2>/dev/null; then
    echo "$(basename "$BACK") is live"; exit 0
  fi
  sleep 1
done
echo "$HEALTH_URL does not answer"
journalctl -u "$APP" -n 30 --no-pager -o cat || true
exit 1
