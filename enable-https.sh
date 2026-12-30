#!/usr/bin/env bash
# For a dedicated Ubuntu poker.service on TCP 80. No game or player files are replaced.
# sudo bash enable-https.sh PUBLIC_IPV4 [--admin]
# Running this requests a publicly logged certificate and accepts the Let's Encrypt subscriber agreement.
set -Eeuo pipefail
trap 'echo "第 $LINENO 行失败，请查看上方错误" >&2' ERR
fail(){ echo "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || fail '请使用 sudo 运行'
ip=${1:-}
[[ $# -le 2 && ( -z ${2:-} || $2 == --admin ) ]] || fail '参数错误'
node -e 'if(!require("net").isIPv4(process.argv[1]))process.exit(1)' "$ip" || fail '请提供本机公网 IPv4 地址'
cd /opt/poker
systemctl is-active --quiet poker || fail 'poker.service 未运行'
pid=$(systemctl show -p MainPID --value poker)
[[ $(readlink -f "/proc/$pid/cwd") == "$PWD" ]] || fail 'poker.service 工作目录不是 /opt/poker'
grep -q 'process.env.POKER_HOST' server.js || fail '请先升级游戏服务'
conf=/etc/nginx/conf.d/poker-https.conf
drop=/etc/systemd/system/poker.service.d/zzzz-poker-https.conf
admin=/etc/poker/admin.env
root=/var/www/poker-acme
name="poker-$ip"
live="/etc/letsencrypt/live/$name"
hook=/etc/letsencrypt/renewal-hooks/deploy/poker-nginx
check_tls(){ curl --noproxy '*' -fsS --connect-to "$ip:443:127.0.0.1:443" --max-time 5 "https://$ip/healthz" | grep -qx ok; }
if [[ -f $drop && -f $conf ]] && check_tls; then
  echo "HTTPS 已启用 https://$ip/，无需重复安装"
  exit 0
fi
[[ ! -e $conf && ! -e $drop && ! -e $hook ]] || fail '已存在 HTTPS 配置，请检查现有配置，未覆盖'
command -v ss >/dev/null
[[ -z $(ss -Hlt 'sport = :443 or sport = :8090') ]] || fail '443 或 8090 已被使用，未改动服务'
ss -Hltnp 'sport = :80' | grep -q "pid=$pid," || fail '80 端口未由 poker.service 直接监听'
systemctl is-active --quiet nginx && fail '检测到现有 Nginx，请勿使用单站点安装脚本'
if systemctl is-enabled --quiet nginx 2>/dev/null; then fail '检测到其他 Nginx 自启配置，未改动'; fi
if [[ -d /etc/nginx ]]; then
  [[ -z $(find /etc/nginx/conf.d /etc/nginx/sites-enabled -mindepth 1 ! -name default -print 2>/dev/null) ]] || fail '已有其他站点，请手动合并配置'
fi
curl --noproxy '*' -fsS --max-time 4 http://127.0.0.1/healthz | grep -qx ok || fail '游戏健康检查未通过'
export DEBIAN_FRONTEND=noninteractive
echo '准备 Certbot 和 Nginx 软件包'
apt-get update -qq
if ! command -v snap >/dev/null; then apt-get install -y snapd; fi
cb=/snap/bin/certbot
if [[ ! -x $cb ]]; then
  if command -v certbot >/dev/null; then
    cb=$(command -v certbot)
  else
    snap install --classic certbot
  fi
fi
version=$("$cb" --version | awk '{print $2}')
dpkg --compare-versions "$version" ge 5.4.0 || fail '公网 IP 的 webroot 验证要求 Certbot 5.4 或以上'
apt-get install --download-only -y nginx
install -d -m 755 "$root/.well-known/acme-challenge" /etc/systemd/system/poker.service.d
use_admin=false
if [[ ${2:-} == --admin ]]; then
  status=$(curl --noproxy '*' -sS -o /dev/null -w '%{http_code}' http://127.0.0.1/api/admin)
  if [[ $status == 503 ]]; then
    install -d -m 700 /etc/poker
    if [[ ! -e $admin ]]; then
      (umask 077; set -C; printf 'POKER_ADMIN_KEY=%s\n' "$(openssl rand -hex 24)" > "$admin")
    fi
    grep -Eq '^POKER_ADMIN_KEY=[[:alnum:]]{24,}$' "$admin" || fail '现有管理密钥文件格式异常，未覆盖'
    use_admin=true
  elif [[ $status != 401 ]]; then fail '管理接口状态异常'; fi
fi
backup=$(mktemp -d /var/backups/poker-https-XXXXXXXX)
echo "本次备份目录 $backup"
systemctl cat poker > "$backup/poker-unit.txt"
rollback(){
  local rc=$?
  trap - EXIT
  set +e
  echo '配置未通过，尝试恢复原来的 80 端口服务' >&2
  systemctl stop nginx
  systemctl disable nginx
  for f in "$conf" "$drop" "$hook"; do
    if [[ -f $f ]]; then mv "$f" "$backup/"; fi
  done
  systemctl daemon-reload
  systemctl restart poker
  for attempt in {1..10}; do
    sleep 1
    if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1/healthz 2>/dev/null | grep -qx ok; then
      echo '原 HTTP 服务健康检查通过' >&2
      exit "$rc"
    fi
  done
  echo '未能确认 HTTP 恢复，请检查 systemctl status poker' >&2
  exit "$rc"
}
trap rollback EXIT
{
  echo '[Service]'
  echo 'Environment="PORT=8090" "POKER_HOST=127.0.0.1"'
  if $use_admin; then echo "EnvironmentFile=$admin"; fi
} > "$drop"
systemctl daemon-reload
systemctl restart poker
for i in {1..12}; do
  if curl --noproxy '*' -fsS --max-time 2 http://127.0.0.1:8090/healthz 2>/dev/null | grep -qx ok; then break; fi
  sleep 1
done
ss -Hltn 'sport = :8090' | grep -q '127.0.0.1:8090' || fail '游戏没有绑定到本机 8090'
curl --noproxy '*' -fsS http://127.0.0.1:8090/healthz | grep -qx ok
apt-get install -y nginx
write_site(){
  cat <<EOF
server {
    listen 80;
    server_name $ip;
    location ^~ /.well-known/acme-challenge/ {
        root $root;
        try_files \$uri =404;
    }
    location / { return 301 https://$ip\$request_uri; }
}
EOF
  if [[ $1 == tls ]]; then
    cat <<EOF
server {
    listen 443 ssl;
    server_name $ip;
    ssl_certificate $live/fullchain.pem;
    ssl_certificate_key $live/privkey.pem;
    ssl_protocols TLSv1.2 TLSv1.3;
    location / {
        proxy_pass http://127.0.0.1:8090;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 24h;
    }
}
EOF
  fi
}
write_site http > "$conf"
nginx -t
systemctl enable --now nginx
systemctl reload nginx
echo '使用 HTTP-01 验证公网 IP 并申请证书'
"$cb" certonly --non-interactive --agree-tos --preferred-profile shortlived \
  --cert-name "$name" --webroot -w "$root" --ip-address "$ip" --keep-until-expiring
write_site tls > "$conf"
nginx -t
systemctl reload nginx
install -d -m 755 "$(dirname "$hook")"
cat > "$hook" <<EOF
#!/bin/sh
if [ "\$RENEWED_LINEAGE" = "$live" ]; then
  /usr/sbin/nginx -t && /usr/bin/systemctl reload nginx
fi
EOF
chmod 755 "$hook"
for i in {1..6}; do if check_tls; then break; fi; sleep 1; done
check_tls || fail '本机 HTTPS 验证失败'
if [[ ${2:-} == --admin ]]; then
  code=$(curl --noproxy '*' -sS --connect-to "$ip:443:127.0.0.1:443" -o /dev/null -w '%{http_code}' "https://$ip/api/admin")
  [[ $code == 401 ]] || fail '管理接口没有启用密钥验证'
fi
if [[ $cb == /snap/bin/certbot ]]; then
  systemctl is-active --quiet snap.certbot.renew.timer || systemctl start snap.certbot.renew.timer
  systemctl is-active --quiet snap.certbot.renew.timer
else
  systemctl enable --now certbot.timer
fi
trap - EXIT
echo "本机证书和游戏检查通过，请用手机访问 https://$ip/ 确认公网 443 可达"
if $use_admin; then echo "密钥仅保存在服务器 $admin，请勿分享"; fi
echo "可验证续期：sudo $cb renew --cert-name $name --dry-run"
