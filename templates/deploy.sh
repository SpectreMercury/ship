#!/usr/bin/env bash
# Runs one Node.js or Rust service under systemd. ship runs this on the server
# as root, with RELEASE_SHA set. It is yours now: change what you need.
#
#   /srv/<app>/env        the service's settings and secrets (KEY=value); edit it on the server
#   /srv/<app>/releases   one folder per release, built as the user <app>
#   /srv/<app>/current    the live release
set -euo pipefail

APP=@APP@
REPO=@REPO@
BUILD=@BUILD@
START=@START@
HEALTH_URL=@HEALTH_URL@

ROOT=/srv/$APP
RELEASE=$ROOT/releases/$RELEASE_SHA
UNIT=/etc/systemd/system/$APP.service
MARK='# Written by the deploy script of ship'

if systemctl cat "$APP.service" >/dev/null 2>&1 && ! grep -qF "$MARK" "$UNIT" 2>/dev/null; then
  echo "$APP.service already exists and is not ours; choose another APP name"; exit 1
fi

id "$APP" >/dev/null 2>&1 || useradd --system --home-dir "$ROOT/home" --shell /usr/sbin/nologin "$APP"
install -d "$ROOT" "$ROOT/releases"
install -d -o "$APP" -g "$APP" -m 750 "$ROOT/home"
[ -e "$ROOT/env" ] || install -m 600 /dev/null "$ROOT/env"

# A private repository needs a read-only deploy key for root on this server.
export GIT_TERMINAL_PROMPT=0
[ -d "$ROOT/repo.git" ] || git clone --quiet --bare "$REPO" "$ROOT/repo.git"
git -C "$ROOT/repo.git" fetch --quiet "$REPO" '+refs/heads/*:refs/heads/*'

if [ ! -e "$RELEASE/.ship-built" ]; then
  rm -rf "$RELEASE"
  install -d "$RELEASE"
  git -C "$ROOT/repo.git" archive "$RELEASE_SHA" | tar -x -C "$RELEASE"
  chown -R "$APP:$APP" "$RELEASE"
  echo "building ${RELEASE_SHA:0:7}"
  # As the service's user, never as root. The live release keeps running.
  (cd "$RELEASE" && runuser -u "$APP" -- env HOME="$ROOT/home" PATH="$ROOT/home/.cargo/bin:$PATH" \
    CARGO_TARGET_DIR="$ROOT/home/target" bash -euo pipefail -c "$BUILD")
  touch "$RELEASE/.ship-built"
fi
printf '#!/usr/bin/env bash\nexec %s\n' "$START" > "$RELEASE/.ship-start"
chmod 755 "$RELEASE/.ship-start"

cat > "$UNIT" <<EOF
$MARK
[Unit]
Description=$APP
Wants=network-online.target
After=network-online.target

[Service]
User=$APP
WorkingDirectory=$ROOT/current
EnvironmentFile=$ROOT/env
ExecStart=$ROOT/current/.ship-start
Restart=always
RestartSec=2
NoNewPrivileges=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --quiet "$APP"

activate() {
  ln -sfn "$1" "$ROOT/current.new"
  mv -T "$ROOT/current.new" "$ROOT/current"
  systemctl reset-failed "$APP" 2>/dev/null || true
  systemctl restart "$APP"
}
healthy() {
  for _ in $(seq 30); do
    if systemctl is-active --quiet "$APP" && curl -fsS -o /dev/null --max-time 5 "$HEALTH_URL" 2>/dev/null; then return 0; fi
    # Crashing again and again: do not wait any longer.
    if [ "$(systemctl show -p NRestarts --value "$APP")" -ge 3 ]; then return 1; fi
    sleep 1
  done
  return 1
}

OLD=$(readlink "$ROOT/current" || true)
activate "$RELEASE"
if ! healthy; then
  echo "$HEALTH_URL did not answer; the last lines of the service:"
  journalctl -u "$APP" -n 30 --no-pager -o cat || true
  if [ -n "$OLD" ] && [ "$OLD" != "$RELEASE" ]; then
    activate "$OLD"
    if healthy; then echo "put $(basename "$OLD") back"; else echo "the previous release does not answer either"; fi
  else
    systemctl stop "$APP"
  fi
  exit 1
fi
if [ -n "$OLD" ] && [ "$OLD" != "$RELEASE" ]; then ln -sfn "$OLD" "$ROOT/previous"; fi

# Keep the newest five, and always the two that a rollback needs.
for old in $(ls -1dt "$ROOT"/releases/* | tail -n +6); do
  case "$old" in "$(readlink "$ROOT/current")" | "$(readlink "$ROOT/previous" || true)") ;; *) rm -rf "$old" ;; esac
done

echo "$RELEASE_SHA" > "$ROOT/deployed-sha"
echo "deploy complete: $RELEASE_SHA"
