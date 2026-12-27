#!/bin/bash
# Publish the local server on the public internet through a Cloudflare quick tunnel.
# usage: tools/tunnel.sh [port]        (default port 8787)
set -u
PORT="${1:-8787}"
LOG=/tmp/backroom-tunnel.log
pkill -f "cloudflared tunnel --url" 2>/dev/null
sleep 1
# campus networks often block QUIC/UDP 7844 -> force http2 over tcp/443
env -u http_proxy -u https_proxy -u ALL_PROXY \
  nohup cloudflared tunnel --url "http://127.0.0.1:$PORT" --protocol http2 --no-autoupdate > "$LOG" 2>&1 &
for i in $(seq 1 30); do
  URL=$(grep -o "https://[a-z0-9-]*\.trycloudflare\.com" "$LOG" 2>/dev/null | head -1)
  [ -n "${URL:-}" ] && break
  sleep 1
done
if [ -z "${URL:-}" ]; then echo "tunnel failed, see $LOG"; tail -5 "$LOG" | sed 's/\x1b\[[0-9;]*m//g'; exit 1; fi
echo "public: $URL"
echo "local : http://127.0.0.1:$PORT"
echo "log   : $LOG"
