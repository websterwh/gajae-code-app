$ErrorActionPreference = 'Stop'
$exe = Get-ChildItem -Path unpacked -Recurse -Filter gajae-remote-desktop.exe | Select-Object -First 1
if (!$exe) { throw 'Missing desktop executable' }
Get-AuthenticodeSignature $exe.FullName | Select-Object Status, Path
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class TrayProbe {
    [DllImport("user32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
    [DllImport("user32.dll")]
    static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    public static bool HasTray(uint target) {
        IntPtr h = IntPtr.Zero;
        while ((h = FindWindowEx(IntPtr.Zero, h, "tray_icon_app", null)) != IntPtr.Zero) {
            uint pid;
            GetWindowThreadProcessId(h, out pid);
            if (pid == target) return true;
        }
        return false;
    }
}
'@
$app = Start-Process -FilePath $exe.FullName -PassThru
try {
    for ($i=0; $i -lt 120; $i++) {
        $app.Refresh()
        if ($app.HasExited) { throw "Early exit $($app.ExitCode)" }
        if ($app.MainWindowTitle -like '*Gajae Desktop*Settings*' -and [TrayProbe]::HasTray($app.Id)) { break }
        Start-Sleep -Milliseconds 250
    }
    if ($i -eq 120) { throw 'Missing Settings or native tray window' }
    $settings = $app.MainWindowHandle
    if (!$app.CloseMainWindow()) { throw 'Failed to close Settings' }
    Start-Sleep -Seconds 2
    $app.Refresh()
    if ($app.HasExited -or [TrayProbe]::IsWindowVisible($settings) -or ![TrayProbe]::HasTray($app.Id)) {
        throw 'Expected a hidden application with a live tray window'
    }
    Write-Output 'Windows Settings closed to a live native tray window'
} finally {
    if (!$app.HasExited) { $app.Kill(); $app.WaitForExit() }
}
