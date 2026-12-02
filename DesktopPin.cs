using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Windows.Forms;

// Keep the dock in the normal z-order immediately above Explorer's desktop.
internal static class DesktopPin {
    private delegate void WinEvent(IntPtr hook, uint kind, IntPtr window, int obj, int child, uint thread, uint time);
    [DllImport("user32.dll")] private static extern IntPtr SetWinEventHook(uint min, uint max, IntPtr module, WinEvent callback, uint process, uint thread, uint flags);
    [DllImport("user32.dll")] private static extern bool UnhookWinEvent(IntPtr hook);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int size);
    [DllImport("user32.dll")] private static extern IntPtr GetShellWindow();
    [DllImport("user32.dll")] private static extern IntPtr GetTopWindow(IntPtr parent);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] private static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string kind, string title);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int width, int height, uint flags);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(IntPtr window, int attr, ref int flag, int size);
    private static readonly WinEvent callback = Foreground;
    private static readonly Timer settle = new Timer { Interval = 220 };
    private static IntPtr dock;
    private static string ClassName(IntPtr hwnd) {
        var name = new StringBuilder(64);
        GetClassName(hwnd, name, name.Capacity);
        return name.ToString();
    }
    private static void PositionDock() {
        IntPtr shell = GetShellWindow();
        if (shell == IntPtr.Zero) return;
        uint shellProcess;
        GetWindowThreadProcessId(shell, out shellProcess);
        IntPtr hwnd = GetForegroundWindow();
        uint process;
        GetWindowThreadProcessId(hwnd, out process);
        bool desktopActive = hwnd == shell || (process == shellProcess && ClassName(hwnd) == "WorkerW");
        if (desktopActive) Console.WriteLine("desktop");
        if (!IsWindowVisible(dock)) return;

        IntPtr after = IntPtr.Zero;
        for (var window = GetTopWindow(IntPtr.Zero); window != IntPtr.Zero; window = GetWindow(window, 2)) {
            if (window == shell || (window == hwnd && desktopActive) ||
                (ClassName(window) == "WorkerW" && FindWindowEx(window, IntPtr.Zero, "SHELLDLL_DefView", null) != IntPtr.Zero)) {
                if (after != dock) SetWindowPos(dock, after, 0, 0, 0, 0, 0x0213);
                return;
            }
            // Keep the dock in the regular band, below any topmost windows.
            if ((GetWindowLong(window, -20) & 8) == 0) after = window;
        }
    }
    private static void Foreground(IntPtr hook, uint kind, IntPtr hwnd, int obj, int child, uint thread, uint time) {
        if (kind == 0x8002 && (hwnd != dock || obj != 0 || child != 0)) return;
        PositionDock();
        settle.Stop();
        settle.Start();
    }
    [STAThread] private static void Main(string[] args) {
        if (args.Length != 2) return;
        dock = new IntPtr(long.Parse(args[0]));
        int exclude = 1;
        DwmSetWindowAttribute(dock, 12, ref exclude, sizeof(int));
        using (var parent = Process.GetProcessById(int.Parse(args[1])))
        using (var lifetime = new Control()) {
            lifetime.CreateControl();
            var handle = lifetime.Handle;
            parent.Exited += delegate { lifetime.BeginInvoke((Action)Application.ExitThread); };
            parent.EnableRaisingEvents = true;
            if (parent.HasExited) return;
            settle.Tick += delegate {
                settle.Stop();
                PositionDock();
            };
            var hook = SetWinEventHook(3, 3, IntPtr.Zero, callback, 0, 0, 2);
            var showHook = SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, callback, (uint)parent.Id, 0, 2);
            settle.Start();
            Application.Run();
            UnhookWinEvent(hook);
            UnhookWinEvent(showHook);
        }
    }
}

