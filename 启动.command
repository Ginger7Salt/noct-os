#!/bin/bash
# macOS 双击启动：Finder 里双击这个文件，会开一个终端窗口跑 NOCT OS。
# 第一次双击如果提示「无法打开，因为来自身份不明的开发者」，右键 → 打开 即可。
cd "$(dirname "$0")" || exit 1

if ! command -v node >/dev/null 2>&1; then
  echo
  echo "  没找到 node。先装 Node.js 24 或更高版本：https://nodejs.org/"
  echo
  read -r -p "  按回车关闭…" _
  exit 1
fi

exec node scripts/start.mjs
