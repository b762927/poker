#!/usr/bin/env bash
# Existing Ubuntu installation. Fetch origin/main before running.
set -euo pipefail
cd /opt/poker
if (( $# != 0 )) && [[ $# != 3 || ${1:-} != --governor ]]; then
  echo '用法：sudo bash upgrade.sh [--governor 登录账号 当前昵称]'
  exit 1
fi
if [[ $EUID != 0 ]]; then echo '请用 sudo bash 运行'; exit 1; fi
systemctl is-active --quiet poker
pid=$(systemctl show -p MainPID --value poker)
[[ "$(readlink -f "/proc/$pid/cwd")" == "$PWD" ]] || { echo '服务目录不匹配，停止升级'; exit 1; }
# Read only the running service's data location and port, never print its environment.
setting() {
  node -e 'const a=require("fs").readFileSync("/proc/"+process.argv[1]+"/environ","utf8").split("\0");const k=process.argv[2]+"=";console.log((a.find(s=>s.startsWith(k))||"").slice(k.length))' "$pid" "$1"
}
data=$(setting POKER_DATA_DIR)
data=$(realpath -e "${data:-$PWD}")
port=$(setting PORT)
port=${port:-80}
[[ "$port" =~ ^[0-9]+$ ]]
health() { curl -fsS --max-time 3 "http://127.0.0.1:$port/healthz" | grep -qx ok; }
health || { echo '当前服务健康检查失败，尚未修改'; exit 1; }
[[ $(git branch --show-current) == main && -z $(git status --porcelain --untracked-files=no) ]] || { echo '请先检查服务器分支或本地改动'; exit 1; }
target=$(git rev-parse --verify origin/main)
git merge-base --is-ancestor HEAD "$target" || { echo '分支已分叉，停止升级'; exit 1; }
if git ls-tree -r --name-only "$target" | grep -Ex '(users|sessions|announcement)\.json'; then
  echo '目标版本含运行数据文件，停止升级'; exit 1
fi
node -e 'require("ws");if(+process.versions.node.split(".")[0]<16)process.exit(1)'
git diff --quiet HEAD "$target" -- package-lock.json || { echo '依赖发生变化，需另行更新依赖'; exit 1; }
[[ -s "$data/users.json" ]] || { echo '未找到旧账号数据，停止升级'; exit 1; }
backup=$(mktemp -d /var/backups/poker-XXXXXXXX)
echo "备份位置 $backup"
git rev-parse HEAD > "$backup/revision"
trap 'systemctl start poker' EXIT
systemctl stop poker
for name in users.json sessions.json announcement.json; do
  if [[ -f "$data/$name" ]]; then
    cp -p "$data/$name" "$backup/$name"
    cmp "$data/$name" "$backup/$name"
  fi
done
node -e 'const users=require(process.argv[1]).users;if(!Array.isArray(users)||!users.length)throw Error("未找到旧玩家");console.log("已备份玩家数",users.length)' "$backup/users.json"
git merge --ff-only --no-overwrite-ignore "$target"
node --check server.js
if [[ ${1:-} == --governor ]]; then
  node grant-governor.js "$data/users.json" "$2" "$3"
fi
systemctl start poker
trap - EXIT
for attempt in {1..10}; do
  sleep 1
  if health; then
    node -e 'const [a,b]=process.argv.slice(1).map(p=>require(p).users);const ids=new Set(b.map(u=>u.id));if(!a.every(u=>ids.has(u.id))) throw Error("玩家核对未通过");console.log("原玩家 ID 核对通过，当前玩家数",b.length)' "$backup/users.json" "$data/users.json"
    echo '升级完成'
    exit 0
  fi
done
echo "启动异常，请检查 sudo journalctl -u poker -n 50。数据备份位于 $backup"
exit 1
