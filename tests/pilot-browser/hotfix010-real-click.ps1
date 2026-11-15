# BANK HOTFIX 011: real Windows mouse click through TRACE_BROWSER.exe on a running
# ASP.NET MVC page. Driven by hotfix010-real-click.mjs; needs an interactive desktop.
# The harness locates on-screen coordinates through UI Automation (HTML id as
# AutomationId, or the button caption for the id-less inline onclick button). That
# is test driving only: TRACE itself receives nothing but the click.
param(
  [Parameter(Mandatory = $true)][string]$Browser,
  [Parameter(Mandatory = $true)][string]$Url,
  [Parameter(Mandatory = $true)][string]$TokenFile
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, System.Windows.Forms
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class TraceMouse {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  public static void Click(int x, int y) { SetCursorPos(x, y); System.Threading.Thread.Sleep(120); mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero); System.Threading.Thread.Sleep(60); mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero); }
}
'@
$A = [System.Windows.Automation.AutomationElement]
$T = [System.Windows.Automation.TreeScope]
function Find($parent, $property, $value, $timeoutSeconds = 30) {
  $condition = New-Object System.Windows.Automation.PropertyCondition($property, $value)
  $deadline = (Get-Date).AddSeconds($timeoutSeconds)
  while ((Get-Date) -lt $deadline) {
    $found = $parent.FindFirst($T::Descendants, $condition)
    if ($found) { return $found }
    Start-Sleep -Milliseconds 250
  }
  throw "UIA element not found: $value"
}
function ById($parent, $id, $timeout = 30) { Find $parent $A::AutomationIdProperty $id $timeout }
function Invoke($element) { $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke() }
function Text($element) { $element.Current.Name }
function PanelText($window) {
  # Evidence cards are WPF TextBlocks (their StackPanel has no automation peer).
  # FrameworkId = WPF keeps the web page's own text (Chromium) out of the read-back.
  $condition = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, [System.Windows.Automation.ControlType]::Text)),
    (New-Object System.Windows.Automation.PropertyCondition($A::FrameworkIdProperty, 'WPF')))
  # Multi-line card text (file:line:col + name) is flattened: the Node driver parses
  # this output line by line, and a raw newline would truncate the read-back.
  ($window.FindAll($T::Descendants, $condition) | ForEach-Object { $_.Current.Name -replace "`r?`n", ' / ' }) -join ' | '
}
function RealClick($window, $target) {
  [TraceMouse]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle) | Out-Null
  $rect = $target.Current.BoundingRectangle
  [TraceMouse]::Click([int]($rect.X + $rect.Width / 2), [int]($rect.Y + $rect.Height / 2))
}
function WaitStatus($window, $pattern, $timeout = 40) {
  $deadline = (Get-Date).AddSeconds($timeout)
  while ((Get-Date) -lt $deadline) {
    $status = Text (ById $window 'StatusLine')
    if ($status -match $pattern) { return $status }
    Start-Sleep -Milliseconds 300
  }
  return (Text (ById $window 'StatusLine'))
}

$process = Start-Process -FilePath $Browser -PassThru
try {
  $window = $null
  $deadline = (Get-Date).AddSeconds(60)
  while (-not $window -and (Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $process.Refresh()
    if ($process.MainWindowHandle -ne 0) { $window = $A::FromHandle($process.MainWindowHandle) }
  }
  if (-not $window) { throw 'TRACE Browser window did not appear' }
  # Harness only: a maximized window keeps every evidence card inside the viewport,
  # so the UI Automation read-back sees the whole chain.
  try { $window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).SetWindowVisualState([System.Windows.Automation.WindowVisualState]::Maximized) } catch { }
  $web = ById $window 'Web'
  # WebView2 takes focus when it finishes initializing; let that happen before typing.
  Start-Sleep -Seconds 4

  # Token: typed into the PasswordBox, as the operator does. Keystrokes need the
  # window in the foreground; a lost focus race is retried (harness only).
  $token = (Get-Content -LiteralPath $TokenFile -Raw).Trim()
  for ($attempt = 0; $attempt -lt 4 -and (Text (ById $window 'ServerStatus')) -ne 'READY'; $attempt++) {
    [TraceMouse]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle) | Out-Null
    Start-Sleep -Milliseconds 500
    $tokenBox = ById $window 'TokenBox'
    $tokenBox.SetFocus()
    Start-Sleep -Milliseconds 300
    # A refused attempt is not cleared by the browser: start from an empty box.
    # Prefer UI Automation; typed fallback respects the operator's Caps Lock state
    # (Shift+letter under Caps Lock yields lowercase) instead of toggling it.
    $set = $false
    try { $tokenBox.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($token); $set = $true } catch { $set = $false }
    if (-not $set) {
      [System.Windows.Forms.SendKeys]::SendWait('^a{DEL}')
      [System.Windows.Forms.SendKeys]::SendWait($(if ([Console]::CapsLock) { $token.ToUpperInvariant() } else { $token }))
    }
    Invoke (ById $window 'UnlockButton')
    $deadline = (Get-Date).AddSeconds(10)
    while ((Text (ById $window 'ServerStatus')) -ne 'READY' -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 250 }
    Write-Output "UNLOCK_ATTEMPT=$attempt STATUS=$(Text (ById $window 'StatusLine')) FG=$([TraceMouse]::SetForegroundWindow([IntPtr]$window.Current.NativeWindowHandle))"
  }
  Write-Output "SERVER=$(Text (ById $window 'ServerStatus'))"

  $address = ById $window 'AddressBar'
  $address.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern).SetValue($Url)
  Invoke (ById $window 'GoButton')
  $history = ById $web 'btnHistory' 60
  Start-Sleep -Seconds 2

  $cases = @(
    @{ Name = 'HISTORY'; Target = { ById $web 'btnHistory' } },
    @{ Name = 'STATEMENT'; Target = { ById $web 'btnStatement' } },
    @{ Name = 'LIMITS_INLINE_ONCLICK'; Target = { Find $web $A::NameProperty 'Limitler' } },
    @{ Name = 'UNBOUND'; Target = { ById $web 'btnPlain' } }
  )
  foreach ($case in $cases) {
    Invoke (ById $window 'NextInteractionButton')
    WaitStatus $window '^ARMED' 15 | Out-Null
    RealClick $window (& $case.Target)
    $status = WaitStatus $window '^(TABLE|CONFIRMED|TRACE_STOPPED|UNVERIFIED)' 40
    Write-Output "CASE=$($case.Name)"
    Write-Output "STATUS=$($status -replace "`r?`n", ' || ')"
    $meta = try { Text (ById $window 'MetaLine' 2) } catch { '' }
    Write-Output "META=$meta"
    # The WPF automation tree updates asynchronously after the cards render.
    Start-Sleep -Milliseconds 800
    Write-Output "PANEL=$(PanelText $window)"
    Start-Sleep -Seconds 1
  }
} finally {
  if (-not $process.HasExited) { Stop-Process -Id $process.Id -Force }
}
