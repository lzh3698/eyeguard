import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cases = [];
const checks = [];
let currentCase = '';

class BlockedError extends Error {}

function expect(condition, label, detail = '') {
  const record = { case: currentCase, label, ok: Boolean(condition), detail };
  checks.push(record);
  if (!condition) throw new Error(`${label}${detail ? `：${detail}` : ''}`);
}

async function testCase(name, run) {
  currentCase = name;
  const offset = checks.length;
  const start = Date.now();
  try {
    const detail = await run();
    cases.push({
      name,
      status: 'passed',
      duration_ms: Date.now() - start,
      detail,
      assertions: checks.slice(offset),
    });
    console.log(`通过 ${name}${detail ? `：${detail}` : ''}`);
  } catch (error) {
    const blocked = error instanceof BlockedError;
    cases.push({
      name,
      status: blocked ? 'blocked' : 'failed',
      duration_ms: Date.now() - start,
      error: error instanceof Error ? error.message : String(error),
      assertions: checks.slice(offset),
    });
    console.error(`${blocked ? '阻塞' : '失败'} ${name}：${error instanceof Error ? error.message : String(error)}`);
  }
}

const powershellScript = [
  "$ErrorActionPreference='Stop'",
  '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false',
  '$serial=@(Get-CimInstance Win32_SerialPort | Select-Object DeviceID,Name,PNPDeviceID)',
  '$pnp=@(Get-PnpDevice -PresentOnly | Select-Object Class,FriendlyName,InstanceId,Status)',
  '$usb=@($pnp | Where-Object { $_.Class -eq "USB" -or $_.InstanceId -like "USB\\*" })',
  '[pscustomobject]@{serial=$serial;usb=$usb;pnp=$pnp} | ConvertTo-Json -Depth 4 -Compress',
].join(';');

let inventory;
let realSerial;
let logicalSerial;
let canDevices;
let hilDevices;
let debugDevices;

function matches(value, expression) {
  return expression.test(String(value ?? ''));
}

function deviceText(device) {
  return [device.Name, device.FriendlyName, device.PNPDeviceID, device.InstanceId, device.DeviceID]
    .filter(Boolean)
    .join(' ');
}

await mkdir(path.join(root, '.tmp'), { recursive: true });
const workDir = await mkdtemp(path.join(root, '.tmp', 'hardware-real-acceptance-'));
const startedAt = new Date().toISOString();

await testCase('枚举本机当前真实串行、USB 与 PnP 设备', async () => {
  const result = await execFileAsync('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-Command',
    powershellScript,
  ], {
    cwd: root,
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 20 * 1024 * 1024,
  });
  expect(typeof result.stdout === 'string' && !result.killed, 'PowerShell 设备枚举正常完成', result.stderr);
  const jsonLine = result.stdout.split(/\r?\n/).reverse().find((line) => line.trim().startsWith('{')) ?? '';
  expect(Boolean(jsonLine), '设备枚举返回 JSON', result.stdout.slice(-2000));
  inventory = JSON.parse(jsonLine);
  inventory.serial = Array.isArray(inventory.serial) ? inventory.serial : inventory.serial ? [inventory.serial] : [];
  inventory.usb = Array.isArray(inventory.usb) ? inventory.usb : inventory.usb ? [inventory.usb] : [];
  inventory.pnp = Array.isArray(inventory.pnp) ? inventory.pnp : inventory.pnp ? [inventory.pnp] : [];
  expect(inventory.serial.length >= 1, '系统枚举到串行端口', String(inventory.serial.length));
  return `串行端口 ${inventory.serial.length}；USB 设备 ${inventory.usb.length}；PnP 设备 ${inventory.pnp.length}`;
});

if (inventory) {
  await testCase('真实串口设备识别与长稳资格', async () => {
    const physicalPattern = /USB\\|FTDIBUS|WCH|CH340|CH341|CP210|SILABS|PROLIFIC|VID_[0-9A-F]{4}/i;
    realSerial = inventory.serial.filter((device) => matches(device, physicalPattern));
    logicalSerial = inventory.serial.filter((device) => !matches(device, physicalPattern));
    expect(realSerial.length === 0 || realSerial.every((device) => device.DeviceID), '真实串口设备均具有 COM 标识');
    if (realSerial.length === 0) {
      throw new BlockedError(`未发现真实 USB/FTDI/CH340/CP210 串口；仅发现 ${logicalSerial.map((item) => `${item.DeviceID ?? '未知端口'} ${item.Name ?? ''}`.trim()).join('；') || '无串口'}，逻辑 COM 口不能用于串口硬件长稳`);
    }
    return realSerial.map((device) => `${device.DeviceID} ${device.Name ?? ''}`.trim()).join('；');
  });

  await testCase('真实 CAN 适配器识别与长稳资格', async () => {
    const pattern = /KVASER|PEAK|VECTOR|USBCAN|CANABLE|CANDLELIGHT|CANINOPRO|IXXAT|ESD.?CAN|SOCKETCAN|Kvaser|PCAN/i;
    canDevices = [...inventory.usb, ...inventory.pnp]
      .filter((device) => matches(device, pattern))
      .map((device) => ({ Name: device.Name ?? device.FriendlyName, PNPDeviceID: device.PNPDeviceID ?? device.InstanceId }));
    if (canDevices.length === 0) {
      throw new BlockedError('未发现 Kvaser、PEAK、Vector、USBCAN、Canable、candleLight、IXXAT 或 ESD CAN 等真实 CAN 适配器');
    }
    return canDevices.map((device) => `${device.Name} ${device.PNPDeviceID ?? ''}`.trim()).join('；');
  });

  await testCase('真实调试探针与 HIL 台架识别', async () => {
    const debugPattern = /ST[-_ ]?LINK|JLINK|J[-_ ]?LINK|CMSIS[-_ ]?DAP|ESP32|ARDUINO|TEENSY|DAAPLINK|BLACK MAGIC|BLACKMAGIC/i;
    const hilPattern = /\bHIL\b|DSPACE|SPEEDGOAT|NATIONAL INSTRUMENTS|\bNI[-_ ]|ETAS.*LAB|VECTOR.*HIL|OPAL[-_ ]?RT|SIMULIA/i;
    debugDevices = [...inventory.usb, ...inventory.pnp]
      .filter((device) => matches(device, debugPattern))
      .map((device) => ({ Name: device.Name ?? device.FriendlyName, PNPDeviceID: device.PNPDeviceID ?? device.InstanceId }));
    hilDevices = [...inventory.usb, ...inventory.pnp]
      .filter((device) => matches(device, hilPattern))
      .map((device) => ({ Name: device.Name ?? device.FriendlyName, PNPDeviceID: device.PNPDeviceID ?? device.InstanceId }));
    if (debugDevices.length === 0 && hilDevices.length === 0) {
      throw new BlockedError('未发现 ST-Link、J-Link、CMSIS-DAP、ESP32、Arduino 等真实调试目标，也未发现 dSPACE、Speedgoat、NI、ETAS、OPAL-RT 等 HIL 台架');
    }
    return [...debugDevices, ...hilDevices].map((device) => `${device.Name} ${device.PNPDeviceID ?? ''}`.trim()).join('；');
  });
}

const blocked = cases.some((item) => item.status === 'blocked');
const failed = cases.some((item) => item.status === 'failed');
const evidence = {
  schema_version: 'eyeguard.hardware-real-acceptance/1',
  started_at: startedAt,
  finished_at: new Date().toISOString(),
  work_dir: workDir,
  inventory,
  classification: {
    real_serial_devices: realSerial ?? [],
    logical_serial_ports: logicalSerial ?? [],
    can_devices: canDevices ?? [],
    debug_devices: debugDevices ?? [],
    hil_devices: hilDevices ?? [],
  },
  long_stability: {
    serial: 'not_run',
    can: 'not_run',
    hil: 'not_run',
    reason: blocked ? '缺少真实硬件或目标夹具，未执行长稳；mock、fixture、仿真器与隔离配置不计入真实硬件验证' : '检测到候选设备，仍需明确目标、控制接口与安全停止条件后才能运行',
  },
  cases,
  summary: {
    unique_cases: cases.length,
    passed_cases: cases.filter((item) => item.status === 'passed').length,
    failed_cases: cases.filter((item) => item.status === 'failed').length,
    blocked_cases: cases.filter((item) => item.status === 'blocked').length,
    assertions: checks.length,
    passed_assertions: checks.filter((item) => item.ok).length,
    failed_assertions: checks.filter((item) => !item.ok).length,
  },
  overall_status: failed ? 'failed' : blocked ? 'blocked_missing_real_hardware' : 'hardware_detected_not_soaked',
};
const evidencePath = path.join(workDir, 'verification.json');
await writeFile(evidencePath, `${JSON.stringify(evidence, null, 2)}\n`, 'utf8');
console.log(`不重复用例 ${evidence.summary.passed_cases}/${evidence.summary.unique_cases} 通过，${evidence.summary.blocked_cases} 阻塞；断言 ${evidence.summary.passed_assertions}/${evidence.summary.assertions}`);
console.log(`总状态：${evidence.overall_status}`);
console.log(`证据：${evidencePath}`);
if (failed) process.exitCode = 1;
if (blocked) process.exitCode = 2;
