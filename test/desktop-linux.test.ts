import test from 'node:test';
import assert from 'node:assert/strict';

import { DESKTOP_LINUX_HELPER_SCRIPT } from '../src/adapters/desktop-linux-script.js';
import { getAdapter } from '../src/adapters/registry.js';

test('Linux AT-SPI 助手包含 pyatspi、EditableText、xdotool 与 scrot', () => {
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /import pyatspi/);
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /queryEditableText/);
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /xdotool/);
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /scrot/);
});

test('Linux AT-SPI 助手明确声明 X11 范围，不冒充 Wayland/macOS/WGC', () => {
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /Wayland/);
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /macOS/);
  assert.match(DESKTOP_LINUX_HELPER_SCRIPT, /Windows Graphics Capture/);
});

test('桌面适配器声明包含 Linux AT-SPI，并明确 WGC 与 macOS 边界', () => {
  const desktop = getAdapter('desktop');
  assert.match(desktop.summary, /AT-SPI/);
  assert.match(desktop.input, /Linux/);
  assert.equal(desktop.capabilities.some((item) => item.includes('AT-SPI')), true);
  assert.equal(desktop.limitations.some((item) => item.includes('Graphics Capture')), true);
  assert.equal(desktop.limitations.some((item) => item.includes('macOS')), true);
  assert.equal(desktop.limitations.some((item) => item.includes('Wayland')), true);
});
