# Test support only: bring one process's largest visible window to the front, or
# put a previously active window back. Prints the window that was active before.
param([int]$OwnerPid = 0, [long]$Restore = 0)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class E2eForeground
{
    [StructLayout(LayoutKind.Sequential)] private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    private delegate bool EnumProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr data);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")] private static extern bool AttachThreadInput(uint from, uint to, bool attach);
    [DllImport("kernel32.dll")] private static extern uint GetCurrentThreadId();

    public static long Active() { return GetForegroundWindow().ToInt64(); }

    public static long Largest(int owner)
    {
        IntPtr best = IntPtr.Zero;
        long bestArea = 0;
        EnumWindows(delegate(IntPtr window, IntPtr data)
        {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            RECT r;
            if (pid == (uint)owner && IsWindowVisible(window) && GetWindowRect(window, out r))
            {
                long area = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
                if (area > bestArea) { bestArea = area; best = window; }
            }
            return true;
        }, IntPtr.Zero);
        return best.ToInt64();
    }

    // Windows only lets the thread that owns the active window hand activation on,
    // so borrow that thread's input state for the call.
    public static bool Activate(long handle)
    {
        IntPtr target = new IntPtr(handle);
        if (!IsWindow(target)) { return false; }
        uint ignored;
        uint activeThread = GetWindowThreadProcessId(GetForegroundWindow(), out ignored);
        uint self = GetCurrentThreadId();
        AttachThreadInput(self, activeThread, true);
        BringWindowToTop(target);
        SetForegroundWindow(target);
        AttachThreadInput(self, activeThread, false);
        return GetForegroundWindow() == target;
    }
}
'@
$previous = [E2eForeground]::Active()
$target = if ($Restore -ne 0) { $Restore } else { [E2eForeground]::Largest($OwnerPid) }
"previous=$previous"
"activated=" + [E2eForeground]::Activate($target)
