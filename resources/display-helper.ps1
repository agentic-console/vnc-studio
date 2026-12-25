# VNC Studio display helper (Windows).
# Reports the display layout and moves the active VS Code window to another
# display. Commands arrive on stdin, one per line; each gets one line of JSON.
#   list                               displays plus the active window
#   move <handle> <x> <y> <w> <h>      move that window (physical pixels)
#   exit
# A full screen window ignores moves, so the caller leaves full screen first.
param([Parameter(Mandatory = $true)][int]$OwnerPid)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public static class VncStudioDisplay
{
    [StructLayout(LayoutKind.Sequential)]
    private struct RECT { public int Left; public int Top; public int Right; public int Bottom; }

    [StructLayout(LayoutKind.Sequential)]
    private struct MONITORINFO { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; }

    private delegate bool MonitorEnumProc(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data);

    [DllImport("user32.dll")] private static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorEnumProc proc, IntPtr data);
    [DllImport("user32.dll")] private static extern bool GetMonitorInfo(IntPtr monitor, ref MONITORINFO info);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out RECT rect);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")] private static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int cx, int cy, uint flags);
    [DllImport("user32.dll")] private static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);

    // Per-monitor awareness, so coordinates are physical pixels on every display.
    private static void UsePhysicalPixels()
    {
        try { SetThreadDpiAwarenessContext(new IntPtr(-4)); } catch (EntryPointNotFoundException) { }
    }

    // Flat list: x, y, width, height for each display.
    public static int[] Displays()
    {
        UsePhysicalPixels();
        var values = new List<int>();
        EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate(IntPtr monitor, IntPtr hdc, ref RECT rect, IntPtr data)
        {
            var info = new MONITORINFO();
            info.cbSize = Marshal.SizeOf(typeof(MONITORINFO));
            if (GetMonitorInfo(monitor, ref info))
            {
                values.Add(info.rcMonitor.Left);
                values.Add(info.rcMonitor.Top);
                values.Add(info.rcMonitor.Right - info.rcMonitor.Left);
                values.Add(info.rcMonitor.Bottom - info.rcMonitor.Top);
            }
            return true;
        }, IntPtr.Zero);
        return values.ToArray();
    }

    public static long Foreground()
    {
        return GetForegroundWindow().ToInt64();
    }

    public static int ProcessId(long window)
    {
        uint processId;
        GetWindowThreadProcessId(new IntPtr(window), out processId);
        return (int)processId;
    }

    // x, y, width, height, or empty when the window is gone.
    public static int[] WindowRect(long window)
    {
        UsePhysicalPixels();
        RECT rect;
        if (!GetWindowRect(new IntPtr(window), out rect)) { return new int[0]; }
        return new int[] { rect.Left, rect.Top, rect.Right - rect.Left, rect.Bottom - rect.Top };
    }

    public static bool Move(long window, int x, int y, int width, int height)
    {
        UsePhysicalPixels();
        // SWP_NOZORDER | SWP_NOACTIVATE
        return SetWindowPos(new IntPtr(window), IntPtr.Zero, x, y, width, height, 0x0004 | 0x0010);
    }
}
'@

$invariant = [Globalization.CultureInfo]::InvariantCulture

function Reply([string]$json) {
    [Console]::Out.WriteLine($json)
    [Console]::Out.Flush()
}

function Fail([string]$message) {
    Reply ('{"ok":false,"error":"' + ($message -replace '[^\w .,:-]', '') + '"}')
}

function RectJson([int[]]$r) {
    '"x":' + $r[0].ToString($invariant) + ',"y":' + $r[1].ToString($invariant) +
        ',"width":' + $r[2].ToString($invariant) + ',"height":' + $r[3].ToString($invariant)
}

Reply '{"ok":true,"ready":true}'

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    $parts = $line.Trim() -split '\s+'
    try {
        switch ($parts[0]) {
            'list' {
                $flat = [VncStudioDisplay]::Displays()
                $displays = for ($i = 0; $i -lt $flat.Length; $i += 4) { '{' + (RectJson $flat[$i..($i + 3)]) + '}' }
                $handle = [VncStudioDisplay]::Foreground()
                $rect = [VncStudioDisplay]::WindowRect($handle)
                if ($rect.Length -ne 4) { Fail 'no active window'; break }
                Reply ('{"ok":true,"displays":[' + (@($displays) -join ',') + '],"window":{"handle":' +
                    $handle.ToString($invariant) + ',"ownerPid":' +
                    [VncStudioDisplay]::ProcessId($handle).ToString($invariant) + ',' + (RectJson $rect) + '}}')
            }
            'move' {
                if ($parts.Length -ne 6) { Fail 'move needs five numbers'; break }
                $handle = [long]::Parse($parts[1], $invariant)
                $target = [int[]]@(1..4 | ForEach-Object { [int]::Parse($parts[$_ + 1], $invariant) })
                # Only ever move the window the user is looking at, and only one of this VS Code's.
                if ($handle -ne [VncStudioDisplay]::Foreground() -or [VncStudioDisplay]::ProcessId($handle) -ne $OwnerPid) {
                    Fail 'the VS Code window is no longer active'; break
                }
                $rect = @()
                # The window can still be settling out of full screen, so retry briefly.
                foreach ($attempt in 1..4) {
                    [void][VncStudioDisplay]::Move($handle, $target[0], $target[1], $target[2], $target[3])
                    Start-Sleep -Milliseconds 60
                    $rect = [VncStudioDisplay]::WindowRect($handle)
                    if (($rect -join ',') -eq ($target -join ',')) { break }
                }
                if ($rect.Length -ne 4) { Fail 'the window closed during the move'; break }
                Reply ('{"ok":true,' + (RectJson $rect) + '}')
            }
            'exit' { exit 0 }
            default { Fail 'unknown command' }
        }
    } catch {
        Fail $_.Exception.Message
    }
}
