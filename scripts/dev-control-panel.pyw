from __future__ import annotations

import socket
import subprocess
import threading
from pathlib import Path
import tkinter as tk
from tkinter import ttk

ROOT = Path(r'F:\bishe')
SCRIPTS = ROOT / 'scripts'
STATE_DIR = ROOT / '.dev'
LOG_DIR = STATE_DIR / 'logs'
START_SCRIPT = SCRIPTS / 'start-dev.ps1'
STOP_SCRIPT = SCRIPTS / 'stop-dev.ps1'
FRONTEND_URL = 'http://127.0.0.1:5173'
BACKEND_URL = 'http://127.0.0.1:8000/api/health'
FRONTEND_PID = STATE_DIR / 'frontend.pid'
BACKEND_PID = STATE_DIR / 'backend.pid'
FRONTEND_OUT = LOG_DIR / 'frontend.out.log'
FRONTEND_ERR = LOG_DIR / 'frontend.err.log'
BACKEND_OUT = LOG_DIR / 'backend.out.log'
BACKEND_ERR = LOG_DIR / 'backend.err.log'
REFRESH_INTERVAL_MS = 2500
LOG_TAIL_BYTES = 16384


class ControlPanel:
    def __init__(self) -> None:
        self.root = tk.Tk()
        self.root.title('机器人演示控制面板')
        self.root.geometry('660x360')
        self.root.minsize(620, 320)
        self.root.configure(bg='#efe8db')

        self.busy = False
        self.refresh_inflight = False
        self.log_window: tk.Toplevel | None = None
        self.log_text: tk.Text | None = None
        self.status_var = tk.StringVar(value='待机')
        self.frontend_var = tk.StringVar(value='前端: 检查中')
        self.backend_var = tk.StringVar(value='后端: 检查中')
        self.pid_var = tk.StringVar(value='PID: 前端 -, 后端 -')
        self.url_var = tk.StringVar(value='地址: 前端 127.0.0.1:5173 | 后端 127.0.0.1:8000')

        self._build_ui()
        self.root.after(120, self._tick_refresh)
        self.root.protocol('WM_DELETE_WINDOW', self._on_close)

    def _build_ui(self) -> None:
        wrapper = ttk.Frame(self.root, padding=18)
        wrapper.pack(fill='both', expand=True)

        style = ttk.Style()
        style.theme_use('clam')
        style.configure('Title.TLabel', font=('Microsoft YaHei UI', 18, 'bold'))
        style.configure('Status.TLabel', font=('Microsoft YaHei UI', 10))
        style.configure('Panel.TLabelframe', padding=12)
        style.configure('Panel.TLabelframe.Label', font=('Microsoft YaHei UI', 11, 'bold'))
        style.configure('Action.TButton', font=('Microsoft YaHei UI', 11, 'bold'), padding=(16, 8))

        ttk.Label(wrapper, text='机器人演示控制面板', style='Title.TLabel').pack(anchor='w')
        ttk.Label(wrapper, textvariable=self.status_var, style='Status.TLabel', wraplength=600).pack(anchor='w', pady=(6, 14))

        button_row = ttk.Frame(wrapper)
        button_row.pack(fill='x', pady=(0, 14))
        self.start_button = ttk.Button(button_row, text='开启', style='Action.TButton', command=self.start_services)
        self.start_button.pack(side='left')
        self.stop_button = ttk.Button(button_row, text='关闭', style='Action.TButton', command=self.stop_services)
        self.stop_button.pack(side='left', padx=(10, 0))
        self.refresh_button = ttk.Button(button_row, text='刷新状态', style='Action.TButton', command=lambda: self._tick_refresh(force=True))
        self.refresh_button.pack(side='left', padx=(10, 0))
        self.log_button = ttk.Button(button_row, text='查看日志', style='Action.TButton', command=self.open_log_window)
        self.log_button.pack(side='left', padx=(10, 0))

        status_frame = ttk.LabelFrame(wrapper, text='核心状态', style='Panel.TLabelframe')
        status_frame.pack(fill='both', expand=True)

        indicator_row = ttk.Frame(status_frame)
        indicator_row.pack(anchor='w', fill='x')
        self.frontend_indicator = tk.Label(indicator_row, text='●', fg='#9ca3af', bg='#efe8db', font=('Segoe UI Symbol', 18))
        self.frontend_indicator.pack(side='left')
        ttk.Label(indicator_row, textvariable=self.frontend_var).pack(side='left', padx=(6, 0))

        indicator_row_2 = ttk.Frame(status_frame)
        indicator_row_2.pack(anchor='w', fill='x', pady=(8, 0))
        self.backend_indicator = tk.Label(indicator_row_2, text='●', fg='#9ca3af', bg='#efe8db', font=('Segoe UI Symbol', 18))
        self.backend_indicator.pack(side='left')
        ttk.Label(indicator_row_2, textvariable=self.backend_var).pack(side='left', padx=(6, 0))

        ttk.Label(status_frame, textvariable=self.pid_var).pack(anchor='w', pady=(10, 0))
        ttk.Label(status_frame, textvariable=self.url_var, wraplength=580).pack(anchor='w', pady=(8, 0))

    def start_services(self) -> None:
        self._run_script('正在启动前后端...', START_SCRIPT)

    def stop_services(self) -> None:
        self._run_script('正在关闭前后端...', STOP_SCRIPT)

    def _run_script(self, message: str, script_path: Path) -> None:
        if self.busy:
            return
        self.busy = True
        self._sync_button_state()
        self.status_var.set(message)

        def worker() -> None:
            try:
                completed = subprocess.run(
                    [
                        'powershell.exe',
                        '-NoProfile',
                        '-ExecutionPolicy',
                        'Bypass',
                        '-File',
                        str(script_path),
                    ],
                    cwd=str(ROOT),
                    capture_output=True,
                    text=True,
                    encoding='utf-8',
                    errors='replace',
                )
                output = '\n'.join(part for part in [completed.stdout.strip(), completed.stderr.strip()] if part)
                if completed.returncode == 0:
                    self.root.after(0, lambda: self.status_var.set(output or '命令执行完成。'))
                else:
                    self.root.after(0, lambda: self.status_var.set(output or f'命令执行失败，退出码 {completed.returncode}。'))
            except Exception as exc:  # noqa: BLE001
                self.root.after(0, lambda: self.status_var.set(f'脚本执行失败: {exc}'))
            finally:
                self.root.after(0, self._finish_action)

        threading.Thread(target=worker, daemon=True).start()

    def _finish_action(self) -> None:
        self.busy = False
        self._sync_button_state()
        self._tick_refresh(force=True)

    def _sync_button_state(self) -> None:
        state = 'disabled' if self.busy else 'normal'
        self.start_button.configure(state=state)
        self.stop_button.configure(state=state)
        self.refresh_button.configure(state=state)
        self.log_button.configure(state='normal')

    def _tick_refresh(self, force: bool = False) -> None:
        if not self.root.winfo_exists():
            return
        if self.refresh_inflight and not force:
            self.root.after(REFRESH_INTERVAL_MS, self._tick_refresh)
            return

        self.refresh_inflight = True
        self.status_var.set('正在刷新状态...') if force and not self.busy else None

        def worker() -> None:
            snapshot = self._collect_status()
            self.root.after(0, lambda: self._apply_status(snapshot, force))

        threading.Thread(target=worker, daemon=True).start()

    def _collect_status(self) -> dict:
        return {
            'frontend_online': self._port_open('127.0.0.1', 5173),
            'backend_online': self._port_open('127.0.0.1', 8000),
            'frontend_pid': self._read_pid(FRONTEND_PID),
            'backend_pid': self._read_pid(BACKEND_PID),
        }

    def _apply_status(self, snapshot: dict, force: bool) -> None:
        self.refresh_inflight = False
        if not self.root.winfo_exists():
            return

        self.frontend_var.set(f"前端: {'在线' if snapshot['frontend_online'] else '离线'}")
        self.backend_var.set(f"后端: {'在线' if snapshot['backend_online'] else '离线'}")
        self.frontend_indicator.configure(fg='#16a34a' if snapshot['frontend_online'] else '#dc2626')
        self.backend_indicator.configure(fg='#16a34a' if snapshot['backend_online'] else '#dc2626')
        self.pid_var.set(f"PID: 前端 {snapshot['frontend_pid'] or '-'}，后端 {snapshot['backend_pid'] or '-'}")
        if force and not self.busy:
            self.status_var.set('状态已刷新。')
        self.root.after(REFRESH_INTERVAL_MS, self._tick_refresh)

    def open_log_window(self) -> None:
        if self.log_window and self.log_window.winfo_exists():
            self.log_window.lift()
            self.load_logs_into_window()
            return

        self.log_window = tk.Toplevel(self.root)
        self.log_window.title('机器人演示日志')
        self.log_window.geometry('780x560')
        self.log_window.minsize(720, 480)

        wrapper = ttk.Frame(self.log_window, padding=14)
        wrapper.pack(fill='both', expand=True)

        toolbar = ttk.Frame(wrapper)
        toolbar.pack(fill='x', pady=(0, 10))
        ttk.Button(toolbar, text='刷新日志', command=self.load_logs_into_window).pack(side='left')

        self.log_text = tk.Text(wrapper, wrap='word', font=('Consolas', 10), bg='#fffdf8', fg='#1f2937')
        self.log_text.pack(fill='both', expand=True)
        self.log_text.configure(state='disabled')
        self.log_window.protocol('WM_DELETE_WINDOW', self._close_log_window)
        self.load_logs_into_window()

    def load_logs_into_window(self) -> None:
        if not self.log_window or not self.log_window.winfo_exists() or self.log_text is None:
            return
        content = '\n'.join([
            '== 后端错误日志 ==',
            self._tail(BACKEND_ERR),
            '',
            '== 后端输出日志 ==',
            self._tail(BACKEND_OUT),
            '',
            '== 前端错误日志 ==',
            self._tail(FRONTEND_ERR),
            '',
            '== 前端输出日志 ==',
            self._tail(FRONTEND_OUT),
        ]).strip() or '暂无日志。'
        self.log_text.configure(state='normal')
        self.log_text.delete('1.0', tk.END)
        self.log_text.insert('1.0', content)
        self.log_text.configure(state='disabled')

    def _close_log_window(self) -> None:
        if self.log_window and self.log_window.winfo_exists():
            self.log_window.destroy()
        self.log_window = None
        self.log_text = None

    @staticmethod
    def _read_pid(path: Path) -> str | None:
        try:
            value = path.read_text(encoding='ascii').strip()
            return value or None
        except FileNotFoundError:
            return None

    @staticmethod
    def _tail(path: Path, lines: int = 12) -> str:
        try:
            with path.open('rb') as handle:
                handle.seek(0, 2)
                size = handle.tell()
                handle.seek(max(size - LOG_TAIL_BYTES, 0))
                content = handle.read().decode('utf-8', errors='replace').splitlines()
            return '\n'.join(content[-lines:]) or '暂无内容。'
        except FileNotFoundError:
            return '日志文件不存在。'

    @staticmethod
    def _port_open(host: str, port: int) -> bool:
        try:
            with socket.create_connection((host, port), timeout=0.2):
                return True
        except OSError:
            return False

    def _on_close(self) -> None:
        self._close_log_window()
        self.root.destroy()

    def run(self) -> None:
        self.root.mainloop()


if __name__ == '__main__':
    ControlPanel().run()

