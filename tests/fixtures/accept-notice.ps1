# Close the official release's first-start notice (electron/start.cjs) of the given Cadenza.exe by its one button, and
# print its text. The notice is a task dialog whose button UI Automation does not expose, so the button is pressed with
# the task dialog's own message (TDM_CLICK_BUTTON; Electron numbers a message box's buttons from 100). Only windows of
# processes started from that exact path are touched. Exit code 1 when no notice appeared within the time given.
param([Parameter(Mandatory = $true)][string]$Exe, [int]$Seconds = 40)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -Namespace CadenzaTest -Name User32 -MemberDefinition @'
[DllImport("user32.dll")] public static extern System.IntPtr SendMessage(System.IntPtr hWnd, uint msg, System.IntPtr wParam, System.IntPtr lParam);
'@
$TDM_CLICK_BUTTON = 0x466
$FIRST_BUTTON = 100
$A = [Windows.Automation.AutomationElement]
$Scope = [Windows.Automation.TreeScope]
$isText = New-Object Windows.Automation.PropertyCondition($A::ControlTypeProperty, [Windows.Automation.ControlType]::Text)
$Exe = [IO.Path]::GetFullPath($Exe)
$deadline = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $deadline) {
  $ids = @(Get-Process Cadenza -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $Exe } | ForEach-Object { $_.Id })
  foreach ($w in $A::RootElement.FindAll($Scope::Children, [Windows.Automation.Condition]::TrueCondition)) {
    if ($ids -notcontains $w.Current.ProcessId -or $w.Current.ClassName -ne '#32770') { continue }
    $text = ($w.FindAll($Scope::Descendants, $isText) | ForEach-Object { $_.Current.Name }) -join "`n"
    # (its text is there once the dialog is laid out; pressed before that, the message can be lost)
    if (-not $text) { continue }
    [CadenzaTest.User32]::SendMessage([IntPtr]$w.Current.NativeWindowHandle, $TDM_CLICK_BUTTON, [IntPtr]$FIRST_BUTTON, [IntPtr]::Zero) | Out-Null
    [Console]::OutputEncoding = [Text.Encoding]::UTF8
    Write-Output $text
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
exit 1
