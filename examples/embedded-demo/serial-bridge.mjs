// 串口/CAN 外部桥接进程演示：把 stdin/stdout 当成设备文本行协议。
// 真实项目里把这里替换成 socat、厂商 SDK 或 CAN 网关客户端即可；
// EyeGuard 只负责发帧、收帧、计时与校验，不直接打开串口。
import { createInterface } from 'node:readline';

const device = process.env.EYEGUARD_SERIAL_DEVICE ?? '';
const baud = process.env.EYEGUARD_SERIAL_BAUD ?? '';
process.stderr.write(`serial bridge ready device=${device} baud=${baud}\n`);

const rl = createInterface({ input: process.stdin });

rl.on('line', (line) => {
  const text = line.trim();
  if (text === '') return;
  let frame;
  try {
    frame = JSON.parse(text);
  } catch {
    process.stdout.write(`${JSON.stringify({ ok: false, error: 'invalid-json' })}\n`);
    return;
  }
  let payload;
  if (frame.cmd === 'ping') {
    payload = { ok: true, pong: true, device, baud: baud === '' ? null : Number(baud) };
  } else if (frame.cmd === 'read') {
    payload = { ok: true, temp: 23.5 };
  } else if (frame.cmd === 'echo') {
    payload = { ok: true, echo: frame };
  } else {
    payload = { ok: false, error: 'unknown-command' };
  }
  process.stdout.write(`${JSON.stringify(payload)}\n`);
});
