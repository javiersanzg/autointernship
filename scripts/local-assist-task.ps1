# Registers or removes the scheduled task «PB Autointernship Assist». It never sends anything itself. pwsh
# scripts/local-assist-task.ps1 -Action register -Owner <uid> -Project my-autointernship [-DryRun] pwsh
# scripts/local-assist-task.ps1 -Action unregister [-DryRun] Runs only while he is logged on (the window must be on
# his screen): at logon, and every 10 minutes if it stopped.
param(
  [Parameter(Mandatory)][ValidateSet('register', 'unregister')][string]$Action,
  [string]$Owner = '<owner-uid>',
  [string]$Project = '<project-id>',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$name = 'PB Autointernship Assist'
$repo = Split-Path -Parent $PSScriptRoot
$script = Join-Path 'scripts' 'local-assist.mjs'
$allowedProject = 'my-autointernship'
switch ($Action) {
  'register' {
    if ($Project -notlike '<*' -and $Project -ne $allowedProject) { throw "refused: the task runs only against $allowedProject, not $Project" }
    $node = if ($DryRun) { (Get-Command node -ErrorAction SilentlyContinue).Source } else { (Get-Command node).Source }
    $arguments = "--headless `"$node`" $script --owner $Owner --project $Project"
    "task: $name"
    "action: conhost.exe $arguments"
    "working directory: $repo"
    'schedule: at logon and every 10 minutes, one instance, only while he is logged on, no time limit'
    if ($DryRun) { 'DRY RUN: nothing registered'; break }
    if ($Owner -like '<*' -or $Project -like '<*') { throw 'register needs -Owner and -Project' }
    $a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arguments -WorkingDirectory $repo
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME
    $repeat = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 10)
    $p = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive
    $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $name -Action $a -Trigger @($logon, $repeat) -Principal $p -Settings $s -Force | Out-Null
    "registered $name"
  }
  'unregister' {
    "task: $name"
    if ($DryRun) { 'DRY RUN: nothing removed'; break }
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    "removed $name"
  }
}
