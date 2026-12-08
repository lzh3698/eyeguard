// 故意不回帧的桥接进程：用于验收「串口无响应 → 超时阻断，不静默通过」。
process.stdin.resume();
process.stderr.write('silent bridge: no response by design\n');
