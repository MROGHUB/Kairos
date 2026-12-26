#!/bin/sh
# Drops root to PUID:PGID after making /appdata writable by that user.
set -eu
APPDATA_DIR="${APPDATA_DIR:-/appdata}"
if [ "$(id -u)" = "0" ]; then
  PUID="${PUID:-1000}"
  PGID="${PGID:-1000}"
  case "$PUID$PGID" in *[!0-9]*) echo "PUID and PGID must be numeric" >&2; exit 1 ;; esac
  if [ "$PUID" = "0" ]; then echo "PUID=0 is not allowed; the app never runs as root" >&2; exit 1; fi
  mkdir -p "$APPDATA_DIR"
  if [ "$(stat -c '%u:%g' "$APPDATA_DIR")" != "$PUID:$PGID" ]; then
    chown -R "$PUID:$PGID" "$APPDATA_DIR" || echo "warning: could not chown $APPDATA_DIR (NFS/ACL share?)" >&2
  fi
  exec su-exec "$PUID:$PGID" "$@"
fi
exec "$@"
