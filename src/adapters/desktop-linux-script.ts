/**
 * Linux AT-SPI 桌面助手（OPT-L4-2 的 Linux 分支）。
 *
 * 以 Python 3 + pyatspi 枚举控件，用 xdotool 做点击/输入、scrot 做截图。
 * 输出与 Windows PowerShell 助手保持同一 JSON 契约，供 src/adapters/desktop.ts 复用。
 * 仅覆盖 X11/AT-SPI；Wayland 原生、macOS AXUIElement 与 Windows WGC 不在本脚本范围。
 */
export const DESKTOP_LINUX_HELPER_SCRIPT = `#!/usr/bin/env python3
"""EyeGuard Linux AT-SPI desktop helper.

This helper only claims X11 + AT-SPI. Wayland-native, macOS AXUIElement and
Windows Graphics Capture are out of scope.
"""
import argparse
import json
import os
import subprocess
import sys
import time


def emit(payload):
    with open(ARGS.out, 'w', encoding='utf-8') as handle:
        json.dump(payload, handle, ensure_ascii=False, indent=2)
    sys.exit(0 if payload.get('ok') else 1)


def fail(code, message):
    emit({'ok': False, 'code': code, 'error': message})


def sleep_ms(ms):
    if ms > 0:
        time.sleep(ms / 1000.0)


def read_text(path):
    try:
        with open(path, 'r', encoding='utf-8', errors='replace') as handle:
            return handle.read().strip()
    except Exception:
        return ''


def proc_comm(pid):
    return read_text('/proc/' + str(pid) + '/comm') if pid else ''


def proc_alive(pid):
    return bool(pid) and os.path.isdir('/proc/' + str(pid))


def control_attr(node, key):
    try:
        attrs = node.getAttributes()
        if attrs is None:
            return ''
        if hasattr(attrs, 'get'):
            return str(attrs.get(key, '') or '')
        for item in attrs:
            if item[0] == key:
                return str(item[1])
    except Exception:
        pass
    return ''


def extents(node):
    try:
        component = node.queryComponent()
        box = component.getExtents(PYATSPI.DESKTOP_COORDS)
        return {'x': int(box.x), 'y': int(box.y), 'width': int(box.width), 'height': int(box.height)}
    except Exception:
        return {'x': 0, 'y': 0, 'width': 0, 'height': 0}


def state_flags(node):
    try:
        state = node.getState()
        enabled = state.contains(PYATSPI.STATE_ENABLED)
        showing = state.contains(PYATSPI.STATE_SHOWING)
        return enabled, not showing
    except Exception:
        return True, False


def value_of(node):
    try:
        return str(node.queryValue().currentValue)
    except Exception:
        return ''


def patterns_of(node):
    patterns = []
    for name, query in (
        ('invoke', 'queryAction'),
        ('value', 'queryEditableText'),
        ('range', 'queryValue'),
        ('bounds', 'queryComponent'),
    ):
        try:
            getattr(node, query)()
            patterns.append(name)
        except Exception:
            pass
    return patterns


def children(node):
    result = []
    try:
        count = int(node.childCount)
    except Exception:
        return result
    for index in range(count):
        try:
            child = node.getChildAtIndex(index)
        except Exception:
            child = None
        if child is not None:
            result.append(child)
    return result


def walk(node, depth=0):
    yield node
    if depth >= 30:
        return
    for child in children(node):
        yield from walk(child, depth + 1)


def get_apps():
    desktop = PYATSPI.Registry.getDesktop(0)
    apps = []
    try:
        count = int(desktop.childCount)
    except Exception:
        return apps
    for index in range(count):
        try:
            app = desktop.getChildAtIndex(index)
        except Exception:
            app = None
        if app is not None:
            app_pid = 0
            try:
                app_pid = int(app.get_process_id())
            except Exception:
                app_pid = 0
            apps.append((app, app_pid))
    return apps


def app_matches(app, pid):
    wanted = (ARGS.process_name or '').strip().lower()
    if not wanted:
        return True
    candidates = [str(getattr(app, 'name', '') or ''), proc_comm(pid)]
    for candidate in candidates:
        if wanted in candidate.lower():
            return True
    return False


def find_window(apps):
    wanted = (ARGS.window_title or '').strip().lower()
    fallback = None
    for app, pid in apps:
        if not app_matches(app, pid):
            continue
        for node in walk(app):
            role = ''
            try:
                role = node.getRoleName()
            except Exception:
                role = ''
            if role not in ('frame', 'dialog', 'window', 'alert'):
                continue
            title = str(getattr(node, 'name', '') or '')
            if not wanted or wanted in title.lower():
                return app, pid, node
            if fallback is None:
                fallback = (app, pid, node)
    return fallback


def find_control(window, name):
    exact = None
    fuzzy = None
    for node in walk(window):
        try:
            current = str(getattr(node, 'name', '') or '')
        except Exception:
            current = ''
        if current == name:
            exact = node
            break
        if fuzzy is None and current and name and name.lower() in current.lower():
            fuzzy = node
    return exact or fuzzy


def snapshot(app, pid, window):
    enabled, offscreen = state_flags(window)
    controls = []
    for node in walk(window):
        name = ''
        try:
            name = str(getattr(node, 'name', '') or '')
        except Exception:
            name = ''
        try:
            role = str(node.getRoleName() or '')
        except Exception:
            role = ''
        if not name and role in ('unknown', 'redundant object'):
            continue
        node_enabled, node_offscreen = state_flags(node)
        controls.append({
            'name': name,
            'type': role,
            'automation_id': control_attr(node, 'id') or None,
            'class_name': control_attr(node, 'class') or None,
            'bounds': extents(node),
            'enabled': node_enabled,
            'offscreen': node_offscreen,
            'patterns': patterns_of(node),
            'value': value_of(node) or None,
        })
        if len(controls) >= 500:
            break
    return {
        'ok': True,
        'window': {
            'title': str(getattr(window, 'name', '') or ''),
            'class_name': control_attr(window, 'class') or None,
            'process_id': pid or None,
            'bounds': extents(window),
            'enabled': enabled,
            'offscreen': offscreen,
        },
        'process': {
            'name': proc_comm(pid) or str(getattr(app, 'name', '') or ''),
            'pid': pid,
            'responding': proc_alive(pid),
            'alive': proc_alive(pid),
            'main_window_title': str(getattr(window, 'name', '') or '') or None,
        },
        'controls': controls,
        'method': 'atspi',
    }


def xdotool(args):
    subprocess.run(['xdotool'] + args, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)


def click_control(control):
    box = extents(control)
    x = int(box['x'] + box['width'] / 2)
    y = int(box['y'] + box['height'] / 2)
    if box['width'] <= 0 or box['height'] <= 0:
        raise RuntimeError('控件没有可点击区域')
    xdotool(['mousemove', '--sync', str(x), str(y), 'click', '1'])


def focus_control(control):
    try:
        action = control.queryAction()
        if int(action.nActions) > 0:
            action.doAction(0)
            return 'atspi-action'
    except Exception:
        pass
    click_control(control)
    return 'xdotool-click'


def fill_control(control, value):
    try:
        control.queryEditableText().setTextContents(value)
        return 'atspi-editable-text'
    except Exception:
        pass
    click_control(control)
    xdotool(['key', '--clearmodifiers', 'ctrl+a'])
    xdotool(['type', '--clearmodifiers', '--delay', '10', value])
    return 'xdotool-type'


KEY_ALIASES = {
    'enter': 'Return', 'return': 'Return', 'tab': 'Tab', 'esc': 'Escape',
    'escape': 'Escape', 'space': 'space', 'up': 'Up', 'down': 'Down',
    'left': 'Left', 'right': 'Right', 'backspace': 'BackSpace',
    'delete': 'Delete', 'home': 'Home', 'end': 'End',
}


def normalize_keys(keys):
    parts = [part.strip() for part in keys.replace('+', ' ').split() if part.strip()]
    return '+'.join(KEY_ALIASES.get(part.lower(), part) for part in parts)


def take_screenshot(path):
    if not path:
        return
    result = subprocess.run(
        ['scrot', '--overwrite', path],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
    )
    if result.returncode != 0:
        raise RuntimeError('scrot 截图失败：' + result.stderr.decode('utf-8', 'replace').strip())


def wait_for(description, callback, timeout_ms):
    deadline = time.time() + max(timeout_ms, 0) / 1000.0
    while True:
        value = callback()
        if value is not None:
            return value
        if time.time() >= deadline:
            raise LookupError(description)
        sleep_ms(100)


def main():
    apps = get_apps()
    if not apps:
        fail('window_not_found', 'AT-SPI 没有发现任何应用；请确认 dbus 与 at-spi-bus-launcher 已启动')

    window_info = wait_for('未找到窗口', lambda: find_window(apps), ARGS.timeout_ms)
    app, pid, window = window_info

    method = 'atspi'
    if ARGS.action == 'click':
        control = wait_for('找不到控件：' + ARGS.control_name, lambda: find_control(window, ARGS.control_name), ARGS.control_timeout_ms)
        method = focus_control(control)
        sleep_ms(ARGS.settle_ms)
    elif ARGS.action == 'fill':
        control = wait_for('找不到控件：' + ARGS.control_name, lambda: find_control(window, ARGS.control_name), ARGS.control_timeout_ms)
        method = fill_control(control, ARGS.value or '')
        sleep_ms(ARGS.settle_ms)
    elif ARGS.action == 'keys':
        if ARGS.control_name:
            control = wait_for('找不到控件：' + ARGS.control_name, lambda: find_control(window, ARGS.control_name), ARGS.control_timeout_ms)
            focus_control(control)
        keys = normalize_keys(ARGS.keys or '')
        if not keys:
            fail('unknown_action', 'keys 动作需要 --keys')
        xdotool(['key', '--clearmodifiers', keys])
        method = 'xdotool-key'
        sleep_ms(ARGS.settle_ms)
    elif ARGS.action not in ('snapshot', 'screenshot'):
        fail('unknown_action', '不支持的桌面动作：' + str(ARGS.action))

    take_screenshot(ARGS.screenshot_out)
    payload = snapshot(app, pid, window)
    payload['method'] = method
    emit(payload)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='EyeGuard Linux AT-SPI desktop helper')
    parser.add_argument('--action', required=True)
    parser.add_argument('--out', required=True)
    parser.add_argument('--window-title', default='')
    parser.add_argument('--process-name', default='')
    parser.add_argument('--control-name', default='')
    parser.add_argument('--value', default='')
    parser.add_argument('--keys', default='')
    parser.add_argument('--screenshot-out', default='')
    parser.add_argument('--settle-ms', type=int, default=0)
    parser.add_argument('--timeout-ms', type=int, default=5000)
    parser.add_argument('--control-timeout-ms', type=int, default=5000)
    ARGS = parser.parse_args()

    if sys.platform != 'linux':
        fail('helper_start_failed', 'Linux AT-SPI 助手只能在 Linux 运行')

    try:
        import pyatspi
        PYATSPI = pyatspi
    except Exception as error:
        fail('helper_start_failed', 'pyatspi 不可用：' + str(error))

    try:
        main()
    except LookupError as error:
        code = 'window_not_found' if '窗口' in str(error) else 'control_not_found'
        fail(code, str(error))
    except subprocess.CalledProcessError as error:
        fail('action_failed', '外部命令失败：' + ' '.join(error.cmd) + '（退出码 ' + str(error.returncode) + '）')
    except Exception as error:
        fail('action_failed', str(error))
`;
