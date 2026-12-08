#!/usr/bin/env python3
"""Linux AT-SPI 验收用 GTK3 演示窗口（OPT-L4-2）。

只用于证明 AT-SPI 控件采集、EditableText 填写与点击真实生效；
不参与产品运行时。需要在 X11 + AT-SPI 会话中运行。
"""
import sys

import gi

gi.require_version('Gtk', '3.0')
from gi.repository import Gtk


class DemoWindow(Gtk.Window):
    def __init__(self):
        super().__init__(title='EyeGuard Linux Demo')
        self.set_default_size(480, 320)

        box = Gtk.Box(orientation=Gtk.Orientation.VERTICAL, spacing=8)
        box.set_margin_top(16)
        box.set_margin_bottom(16)
        box.set_margin_start(16)
        box.set_margin_end(16)
        self.add(box)

        self.entry = Gtk.Entry()
        self.entry.get_accessible().set_name('note-entry')
        box.pack_start(self.entry, False, False, 0)

        self.button = Gtk.Button(label='Submit')
        self.button.get_accessible().set_name('submit-button')
        self.button.connect('clicked', self.on_submit)
        box.pack_start(self.button, False, False, 0)

        self.label = Gtk.Label(label='idle')
        self.label.get_accessible().set_name('result-label')
        box.pack_start(self.label, False, False, 0)

        self.connect('destroy', Gtk.main_quit)

    def on_submit(self, _button):
        value = self.entry.get_text()
        self.label.set_text('clicked:' + value)
        self.set_title('EyeGuard Linux Demo - clicked:' + value)


def main():
    Gtk.init(sys.argv)
    window = DemoWindow()
    window.show_all()
    Gtk.main()


if __name__ == '__main__':
    main()
