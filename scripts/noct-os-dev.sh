#!/usr/bin/env bash
# NOCT OS 开发服务启停脚本（launchd 托管的 server / web 两个服务）
# 用法: noct-os-dev <start|stop|restart|status> [server|web|all]
#   全局命令（~/.local/bin 软链，按名字隐含目标）:
#     noct-server <start|stop|restart|status>  # 只操作后端 :8787
#     noct-web    <start|stop|restart|status>   # 只操作前端 :5173
#   项目内: npm run dev:start / dev:stop / dev:restart / dev:status -- [server|web]
# 目标省略时默认 all（noct-os-dev）或由命令名决定（noct-server / noct-web）。
set -uo pipefail

DOMAIN="gui/$(id -u)"
LABELS=(com.noct-os.dev-server com.noct-os.dev-web)
PLISTS=(
  "$HOME/Library/LaunchAgents/com.noct-os.dev-server.plist"
  "$HOME/Library/LaunchAgents/com.noct-os.dev-web.plist"
)

action="${1:-}"
# 按调用名隐含默认目标：noct-server -> server，noct-web -> web
case "$(basename "$0")" in
  noct-server) DEFAULT_TARGET=server ;;
  noct-web)    DEFAULT_TARGET=web ;;
  *)             DEFAULT_TARGET=all ;;
esac
target="${2:-$DEFAULT_TARGET}"

case "$target" in
  server) IDX=(0) ;;
  web)    IDX=(1) ;;
  all)    IDX=(0 1) ;;
  *) echo "未知目标: $target（可选 server | web | all）" >&2; exit 1 ;;
esac

is_loaded() { launchctl print "$DOMAIN/${LABELS[$1]}" >/dev/null 2>&1; }

do_start() {
  if is_loaded "$1"; then
    launchctl kickstart -k "$DOMAIN/${LABELS[$1]}" && echo "${LABELS[$1]}: 已重启（原本就在托管中）"
  else
    launchctl bootstrap "$DOMAIN" "${PLISTS[$1]}" && echo "${LABELS[$1]}: 已启动"
  fi
}

case "$action" in
  start)
    for i in "${IDX[@]}"; do do_start "$i"; done
    ;;
  stop)
    for i in "${IDX[@]}"; do
      if is_loaded "$i"; then
        launchctl bootout "$DOMAIN/${LABELS[$i]}" && echo "${LABELS[$i]}: 已停止并卸载（start 可恢复）"
      else
        echo "${LABELS[$i]}: 本来就没在跑"
      fi
    done
    ;;
  restart)
    for i in "${IDX[@]}"; do
      if is_loaded "$i"; then
        launchctl kickstart -k "$DOMAIN/${LABELS[$i]}" && echo "${LABELS[$i]}: 已重启"
      else
        echo "${LABELS[$i]}: 未托管，改用 start 拉起"
        do_start "$i"
      fi
    done
    ;;
  status)
    for i in "${IDX[@]}"; do
      label="${LABELS[$i]}"
      port=$([ "$i" = 0 ] && echo 8787 || echo 5173)
      line=$(launchctl list | awk -v n="$label" '$3==n {print $1" "$2}')
      if [ -n "$line" ]; then
        echo "$label: 运行中 (PID $(echo "$line" | cut -d' ' -f1), 上次退出码 $(echo "$line" | cut -d' ' -f2), 端口 :$port)"
      else
        echo "$label: 未托管"
      fi
    done
    ;;
  *)
    echo "用法: $0 <start|stop|restart|status> [server|web|all]" >&2
    exit 1
    ;;
esac