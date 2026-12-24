#!/bin/bash
# 德州扑克联机版一键启动：游戏服务器 + Cloudflare 公网临时隧道
# 用法: bash start-online.sh   （生成一个临时公网网址，发给朋友即可）
set -e
cd "$(dirname "$0")"

# 1. 启动游戏服务器（如已运行则跳过）
if ! curl -s -m 2 http://localhost:8090/healthz >/dev/null 2>&1; then
  nohup node server.js 8090 > /tmp/poker_server.log 2>&1 &
  sleep 1
  echo "✅ 游戏服务器已启动 (端口 8090)"
else
  echo "ℹ️  游戏服务器已在运行"
fi

# 2. 准备 cloudflared（未安装则自动下载）
CF="$(command -v cloudflared 2>/dev/null || true)"
if [ -z "$CF" ]; then
  CF="./cloudflared"
  if [ ! -x "$CF" ]; then
    ARCH=$(uname -m)
    case "$ARCH" in
      x86_64)  CF_ARCH="amd64" ;;
      aarch64|arm64) CF_ARCH="arm64" ;;
      *) echo "⚠️ 不支持的架构: $ARCH"; exit 1 ;;
    esac
    echo "⏳ 首次运行，下载 cloudflared ($CF_ARCH)…"
    curl -sL -o "$CF" "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$CF_ARCH"
    chmod +x "$CF"
  fi
fi

# 3. 停掉旧隧道（如有）
pkill -f "cloudflared tunnel" 2>/dev/null || true
sleep 1

# 4. 启动公网隧道（http2 协议对受限网络兼容性更好）
nohup "$CF" tunnel --url http://localhost:8090 --protocol http2 > /tmp/poker_tunnel.log 2>&1 &
echo "⏳ 正在建立公网隧道…"
for i in $(seq 1 20); do
  sleep 1
  URL=$(grep -oE "https://[a-z0-9-]+\.trycloudflare\.com" /tmp/poker_tunnel.log | head -1)
  if [ -n "$URL" ]; then
    echo ""
    echo "=========================================="
    echo "  把这个网址发给朋友，手机浏览器直接打开："
    echo "  $URL"
    echo "=========================================="
    echo ""
    echo "开服后点「创建房间」，把 4 位房间码发给朋友加入即可。"
    echo "注意：此网址在隧道重启后会变化；电脑/服务器需保持开机。"
    exit 0
  fi
done
echo "⚠️ 隧道建立失败，请查看 /tmp/poker_tunnel.log"
exit 1
