#!/bin/sh
# EyeGuard Linux AT-SPI 桌面验收环境（OPT-L4-2）。
#
# 目标：Alpine WSL2（EyeGuard-Container）。在发行版内执行：
#   wsl -d EyeGuard-Container sh /mnt/f/<repo>/scripts/setup-desktop-linux-wsl.sh
#
# 只安装验收所需依赖，不改产品代码或判定口径。使用清华 Alpine 镜像；
# 如镜像不可达，可删掉 /etc/apk/repositories 的自定义行回退官方源。
set -e

if ! command -v apk >/dev/null 2>&1; then
  echo "本脚本只支持 Alpine（apk）。当前发行版不是 Alpine，请手动安装等价依赖。" >&2
  exit 2
fi

cat > /etc/apk/repositories <<'EOF'
https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.24/main
https://mirrors.tuna.tsinghua.edu.cn/alpine/v3.24/community
EOF

apk update
apk add --no-cache \
  nodejs \
  xvfb \
  at-spi2-core \
  py3-atspi \
  py3-gobject3 \
  gtk+3.0 \
  dbus \
  xdotool \
  scrot \
  xauth \
  xwininfo \
  font-dejavu

echo "--- installed ---"
node --version
python3 --version
python3 -c "import gi; gi.require_version('Gtk', '3.0'); from gi.repository import Gtk; print('gi+gtk ok')"
python3 -c "import pyatspi; print('pyatspi ok')"
