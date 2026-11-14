@echo off
setlocal
set "ROOT=%~dp0"
set "PATH=%ROOT%.tools\node;%PATH%"
call "%ROOT%.tools\node\npm.cmd" run build
