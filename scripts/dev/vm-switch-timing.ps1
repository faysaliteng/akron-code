$ProgressPreference = 'SilentlyContinue'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$log = "$env:USERPROFILE\.autobot\logs\debug.jsonl"
$before = if (Test-Path $log) { (Get-Content $log).Count } else { 0 }
$p = Get-Process 'Akron Code' | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $p) { 'no window'; exit 1 }
"version " + $p.MainModule.FileVersionInfo.ProductVersion + "  " + $p.Path
$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
function Btn($name) {
  $c = New-Object System.Windows.Automation.AndCondition(
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::NameProperty, $name)),
    (New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ControlTypeProperty, [System.Windows.Automation.ControlType]::Button)))
  $root.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $c)
}
for ($t = 0; $t -lt 20 -and -not ($agent -and $ide); $t++) { $agent = Btn 'Agent'; $ide = Btn 'IDE'; if (-not ($agent -and $ide)) { Start-Sleep -Milliseconds 500 } }
if (-not $agent -or -not $ide) { 'buttons not found'; exit 1 }
$rounds = [int]($env:ROUNDS); if (-not $rounds) { $rounds = 4 }
for ($i = 1; $i -le $rounds; $i++) {
  foreach ($pair in @(@('IDE', $ide), @('Agent', $agent))) {
    $sw = [Diagnostics.Stopwatch]::StartNew()
    $pair[1].GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
    # Wait until the window answers again (SendMessageTimeout via Responding) then a short settle.
    Start-Sleep -Milliseconds 50
    $p.Refresh(); while (-not $p.Responding) { Start-Sleep -Milliseconds 20; $p.Refresh() }
    "{0,-6} invoke+respond {1} ms" -f $pair[0], $sw.ElapsedMilliseconds
    Start-Sleep -Milliseconds 1500
  }
}
Start-Sleep -Seconds 1
if (Test-Path $log) { Get-Content $log | Select-Object -Skip $before | Where-Object { $_ -match '"perf"' } | ForEach-Object { if ($_ -match '"event":"([^"]+)".*"ms":(\d+)') { "{0} {1} ms" -f $matches[1], $matches[2] } } }
