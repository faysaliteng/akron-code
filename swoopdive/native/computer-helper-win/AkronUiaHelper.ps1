# SwoopDive: starts the Windows helper (AkronWinHelper.cs, next to this file). Windows brings the compiler for it
# along, so nothing is installed and no program file is needed. Windows PowerShell 5.1, no admin rights.
# Arguments: none (answers requests on stdin), --monitor, --record, --badge, --ask, --version. See AkronWinHelper.cs.
$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes, WindowsBase, System.Drawing, System.Windows.Forms, System.Web.Extensions
  $cp = New-Object System.CodeDom.Compiler.CompilerParameters
  $cp.GenerateInMemory = $true
  $cp.CompilerOptions = '/unsafe /optimize+'
  $names = 'System', 'System.Core', 'System.Drawing', 'System.Windows.Forms', 'System.Web.Extensions', 'UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'
  foreach ($a in [AppDomain]::CurrentDomain.GetAssemblies()) { if ($names -contains $a.GetName().Name) { [void]$cp.ReferencedAssemblies.Add($a.Location) } }
  Add-Type -Path (Join-Path $PSScriptRoot 'AkronWinHelper.cs') -CompilerParameters $cp
} catch {
  $why = ([string]$_.Exception.Message) -replace '[\\"\x00-\x1f]', ' '
  [Console]::Out.WriteLine('{"evt":"error","code":"no_start","error":"the Windows helper did not start: ' + $why + '"}')
  exit 3
}
exit [AkronSwoopDive.Helper]::Run([string[]]$args)
