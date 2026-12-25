# Prototype only: list the visible windows of one process and optionally move
# the one whose rectangle is not -Skip. The shipped helper
# (resources/display-helper.ps1) only ever moves the foreground window.
param([int]$OwnerPid, [string]$Skip = '', [int]$X = 0, [int]$Y = 0, [int]$W = 0, [int]$H = 0)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class SpikeWin
{
    [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
    private delegate bool EnumProc(IntPtr window, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumWindows(EnumProc proc, IntPtr data);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    public static List<IntPtr> Visible(int owner)
    {
        var found = new List<IntPtr>();
        EnumWindows(delegate(IntPtr window, IntPtr data)
        {
            uint pid;
            GetWindowThreadProcessId(window, out pid);
            if (pid == (uint)owner && IsWindowVisible(window)) { found.Add(window); }
            return true;
        }, IntPtr.Zero);
        return found;
    }
}
'@
[void][SpikeWin]::SetThreadDpiAwarenessContext([IntPtr](-4))
function RectOf($h) { $r = New-Object SpikeWin+RECT; [void][SpikeWin]::GetWindowRect($h, [ref]$r); "$($r.Left),$($r.Top),$($r.Right - $r.Left),$($r.Bottom - $r.Top)" }
$windows = [SpikeWin]::Visible($OwnerPid)
"windows=" + (($windows | ForEach-Object { RectOf $_ }) -join ' | ')
if ($W -gt 0) {
    $target = $windows | Where-Object { (RectOf $_) -ne $Skip } | Select-Object -First 1
    "before=" + (RectOf $target)
    "set=" + [SpikeWin]::SetWindowPos($target, [IntPtr]::Zero, $X, $Y, $W, $H, 0x0004 -bor 0x0010)
    Start-Sleep -Milliseconds 300
    "after=" + (RectOf $target)
}
