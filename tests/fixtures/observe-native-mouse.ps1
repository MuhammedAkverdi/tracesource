param([Parameter(Mandatory=$true)][string]$ImagePath,[string]$NamePrefix,[long]$NotBeforeUnixMs=0,[switch]$Initial,[switch]$Close)
$ErrorActionPreference = 'Stop'
$wantedImage = [IO.Path]::GetFullPath($ImagePath)
function Find-OwnedWindow {
  $ownedCandidates = @()
  foreach ($candidate in @(Get-Process -Name TRACE_BROWSER -ErrorAction SilentlyContinue)) {
    try { if ($candidate.MainModule.FileName -ieq $wantedImage -and $candidate.MainWindowHandle -ne [IntPtr]::Zero -and ([DateTimeOffset]$candidate.StartTime).ToUnixTimeMilliseconds() -ge $NotBeforeUnixMs) { $ownedCandidates += $candidate } } catch {}
  }
  if ($ownedCandidates.Count -gt 1) { throw 'Ambiguous owned window' }
  if ($ownedCandidates.Count -eq 1) { return $ownedCandidates[0] }
  return $null
}
if ($Close) { $owned = Find-OwnedWindow; if ($owned) { [void]$owned.CloseMainWindow() }; exit 0 }
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class TraceNativeMouse {
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
 [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx,dy; public uint mouseData,dwFlags,time; public UIntPtr extra; }
 [StructLayout(LayoutKind.Explicit)] public struct UNION { [FieldOffset(0)] public MOUSEINPUT mouse; }
 [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public UNION data; }
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
 [DllImport("user32.dll")] public static extern int GetSystemMetrics(int n);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
 [DllImport("user32.dll")] public static extern void keybd_event(byte vk,byte scan,uint flags,UIntPtr extra);
 [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int n);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h,uint flags);
 [DllImport("user32.dll",SetLastError=true)] public static extern uint SendInput(uint n,INPUT[] a,int size);
}
"@
[void][TraceNativeMouse]::SetThreadDpiAwarenessContext([IntPtr](-4))
$limit = [DateTime]::UtcNow.AddSeconds(60)
$owned = $null
while ([DateTime]::UtcNow -lt $limit -and -not $owned) { $owned = Find-OwnedWindow; if (-not $owned) { Start-Sleep -Milliseconds 200 } }
if (-not $owned) { throw 'Owned browser window not found' }
[void][TraceNativeMouse]::ShowWindow($owned.MainWindowHandle,3)
[void][TraceNativeMouse]::SetForegroundWindow($owned.MainWindowHandle)
if ($Initial) { Start-Sleep -Seconds 4 }
$root = [System.Windows.Automation.AutomationElement]::FromHandle($owned.MainWindowHandle)
$condition = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::ControlTypeProperty,[System.Windows.Automation.ControlType]::Button)
$button = $null
$limit = [DateTime]::UtcNow.AddSeconds(20)
while ([DateTime]::UtcNow -lt $limit -and -not $button) {
  $matches = @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition) | Where-Object { $_.Current.Name.StartsWith($NamePrefix,[StringComparison]::Ordinal) })
  if ($matches.Count -gt 1) { throw 'Ambiguous accessible button' }
  if ($matches.Count -eq 1) { $button = $matches[0] } else { Start-Sleep -Milliseconds 200 }
}
if (-not $button) { throw 'Accessible button not found' }
if ($button.Current.IsOffscreen) {
  $scrollItem = $null
  if ($button.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern,[ref]$scrollItem)) { $scrollItem.ScrollIntoView() } else { $button.SetFocus() }
  Start-Sleep -Milliseconds 250
}
$first = $button.Current.BoundingRectangle
Start-Sleep -Milliseconds 150
$rect = $button.Current.BoundingRectangle
if ($rect.IsEmpty -or $button.Current.IsOffscreen -or -not $button.Current.IsEnabled) { throw 'Button not visible and enabled' }
if ([Math]::Abs($rect.Left-$first.Left) -gt 0.5 -or [Math]::Abs($rect.Top-$first.Top) -gt 0.5) { throw 'Button moved before native input' }
$sx = [int][Math]::Round($rect.Left+$rect.Width/2)
$sy = [int][Math]::Round($rect.Top+$rect.Height/2)
$point = New-Object TraceNativeMouse+POINT
$point.X = $sx; $point.Y = $sy
# Use the browser self-test's bounded foreground retry; never click an obscured target.
for ($attempt = 0; $attempt -lt 6; $attempt++) {
  if ([TraceNativeMouse]::GetAncestor([TraceNativeMouse]::WindowFromPoint($point),2) -eq $owned.MainWindowHandle -and [TraceNativeMouse]::GetAncestor([TraceNativeMouse]::GetForegroundWindow(),2) -eq $owned.MainWindowHandle) { break }
  [TraceNativeMouse]::keybd_event(0x12,0,0,[UIntPtr]::Zero)
  [TraceNativeMouse]::keybd_event(0x12,0,2,[UIntPtr]::Zero)
  [void][TraceNativeMouse]::SetForegroundWindow($owned.MainWindowHandle)
  [void][TraceNativeMouse]::BringWindowToTop($owned.MainWindowHandle)
  Start-Sleep -Milliseconds 200
}
if ([TraceNativeMouse]::GetAncestor([TraceNativeMouse]::WindowFromPoint($point),2) -ne $owned.MainWindowHandle) { throw 'Owned window is obscured at target' }
if (-not [TraceNativeMouse]::SetCursorPos($sx,$sy)) { throw 'Native cursor move failed' }
Start-Sleep -Milliseconds 80
$hit = [System.Windows.Automation.AutomationElement]::FromPoint(([System.Windows.Point]::new([double]$sx,[double]$sy)))
$found = $false
for ($i=0; $i -lt 8 -and $hit; $i++) {
  if ($hit.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button -and $hit.Current.Name.StartsWith($NamePrefix,[StringComparison]::Ordinal)) { $found=$true; break }
  $hit = [System.Windows.Automation.TreeWalker]::ControlViewWalker.GetParent($hit)
}
if (-not $found) { throw 'Accessible hit target differs from requested button' }
if ([TraceNativeMouse]::GetAncestor([TraceNativeMouse]::WindowFromPoint($point),2) -ne $owned.MainWindowHandle) { throw 'Window obscured before mouse down' }
if ([TraceNativeMouse]::GetAncestor([TraceNativeMouse]::GetForegroundWindow(),2) -ne $owned.MainWindowHandle) { throw 'Owned window is not foreground' }
$down = New-Object TraceNativeMouse+INPUT
$up = New-Object TraceNativeMouse+INPUT
$downMouse = New-Object TraceNativeMouse+MOUSEINPUT; $downMouse.dwFlags=2
$upMouse = New-Object TraceNativeMouse+MOUSEINPUT; $upMouse.dwFlags=4
$downData = New-Object TraceNativeMouse+UNION; $downData.mouse=$downMouse; $down.data=$downData
$upData = New-Object TraceNativeMouse+UNION; $upData.mouse=$upMouse; $up.data=$upData
$move = New-Object TraceNativeMouse+INPUT
$moveMouse = New-Object TraceNativeMouse+MOUSEINPUT
$moveMouse.dx = [int][Math]::Round(($sx-[TraceNativeMouse]::GetSystemMetrics(76))*65535.0/([TraceNativeMouse]::GetSystemMetrics(78)-1))
$moveMouse.dy = [int][Math]::Round(($sy-[TraceNativeMouse]::GetSystemMetrics(77))*65535.0/([TraceNativeMouse]::GetSystemMetrics(79)-1))
$moveMouse.dwFlags = 0xC001
$moveData = New-Object TraceNativeMouse+UNION; $moveData.mouse=$moveMouse; $move.data=$moveData
$mouseInputs = [TraceNativeMouse+INPUT[]]@($move,$down,$up)
if ([TraceNativeMouse]::SendInput(3,$mouseInputs,[Runtime.InteropServices.Marshal]::SizeOf([type][TraceNativeMouse+INPUT])) -ne 3) { throw 'Native SendInput failed' }
Write-Output 'SEND_INPUT_OK'
