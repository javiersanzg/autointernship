# Registers, runs or removes the local scheduled task of the synthetic nightly run. Local only: it needs this computer on.
#   pwsh scripts/nightly-local-task.ps1 register|run|remove
param([Parameter(Mandatory)][ValidateSet('register', 'run', 'remove')][string]$Action)
$name = 'Autointernship-Nightly-Local'
$repo = Split-Path -Parent $PSScriptRoot
switch ($Action) {
  'register' {
    $node = (Get-Command node).Source
    # conhost --headless: no window appears on the desktop while it runs
    $a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" scripts/nightly-local.mjs" -WorkingDirectory $repo
    $t = New-ScheduledTaskTrigger -Daily -At '03:15'
    $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 30)
    Register-ScheduledTask -TaskName $name -Action $a -Trigger $t -Settings $s -Force | Out-Null
    "registered $name"
  }
  'run' { Start-ScheduledTask -TaskName $name; "started $name" }
  'remove' { Unregister-ScheduledTask -TaskName $name -Confirm:$false; "removed $name" }
}
