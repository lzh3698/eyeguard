@echo off
setlocal
set "ROOT=%~dp0"
set "PATH=%ROOT%.tools\node;%PATH%"
"%ROOT%.tools\node\node.exe" "%ROOT%dist\cli\index.js" %*
