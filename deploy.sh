#!/bin/bash
# 德州扑克一键部署脚本（阿里云/腾讯云等 Ubuntu 服务器通用）
# 用法：在服务器终端里执行
#   curl -sL https://raw.githubusercontent.com/b762927/poker/main/deploy.sh | bash
set -e

echo "==> 1/5 安装 Node.js 20（约 1~2 分钟）"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y -qq
apt-get install -y -qq curl git ca-certificates >/dev/null
if ! command -v node >/dev/null 2>&1 || [ "$(node -v | cut -dv -f2 | cut -d. -f1)" -lt 18 ]; then
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash - >/dev/null
  apt-get install -y -qq nodejs >/dev/null
fi
echo "    Node $(node -v)"

echo "==> 2/5 拉取游戏代码"
cd /opt
if [ -d poker/.git ]; then
  git -C poker pull --ff-only
else
  git clone -q https://github.com/b762927/poker.git
fi
cd poker

echo "==> 3/5 安装依赖"
npm install --omit=dev >/dev/null

echo "==> 4/5 配置开机自启服务"
cat > /etc/systemd/system/poker.service <<'EOF'
[Unit]
Description=Texas Holdem Online Poker
After=network.target

[Service]
WorkingDirectory=/opt/poker
Environment=PORT=80
ExecStart=/usr/bin/node server.js
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable -q poker
systemctl restart poker
sleep 2

echo "==> 5/5 验证"
IP=$(curl -s --max-time 5 ifconfig.me || echo "服务器IP")
if curl -s --max-time 5 http://127.0.0.1:80/healthz | grep -q ok; then
  echo ""
  echo "✅ 部署成功！游戏已在 80 端口运行（开机自启）"
  echo "   把这个网址发给朋友：http://$IP"
  echo ""
else
  echo "⚠️ 服务未就绪，查看日志：journalctl -u poker -n 20"
  exit 1
fi
