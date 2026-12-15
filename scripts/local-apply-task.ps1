# Registers or removes the scheduled task «PB Autointernship Local». Without it, nothing.
param(
  [Parameter(Mandatory)][ValidateSet('register', 'unregister')][string]$Action,
  [string]$Owner = '<owner-uid>',
  [string]$Project = '<project-id>',
  [switch]$DryRun
)
$ErrorActionPreference = 'Stop'
$name = 'PB Autointernship Local'
$repo = Split-Path -Parent $PSScriptRoot
$script = Join-Path 'scripts' 'local-apply.mjs'
# The only project this job may write to: any other is refused, in dry mode too.
$allowedProject = 'my-autointernship'
switch ($Action) {
  'register' {
    if ($Project -notlike '<*' -and $Project -ne $allowedProject) { throw "refused: the task runs only against $allowedProject, not $Project" }
    $node = if ($DryRun) { (Get-Command node -ErrorAction SilentlyContinue).Source } else { (Get-Command node).Source }
    $arguments = "--headless `"$node`" $script --owner $Owner --project $Project"
    "task: $name"
    "action: conhost.exe $arguments"
    "working directory: $repo"
    'schedule: every hour, from registration, no overlap, 58 min limit'
    'submit: only what he marked, only while nightlyControl/sending allows it (pilot of 5, then up to 100 a day)'
    if ($DryRun) { 'DRY RUN: nothing registered'; break }
    if ($Owner -like '<*' -or $Project -like '<*') { throw 'register needs -Owner and -Project' }
    $a = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument $arguments -WorkingDirectory $repo
    $t = New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Hours 1)
    $s = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 58)
    Register-ScheduledTask -TaskName $name -Action $a -Trigger $t -Settings $s -Force | Out-Null
    "registered $name"
  }
  'unregister' {
    "task: $name"
    if ($DryRun) { 'DRY RUN: nothing removed'; break }
    Unregister-ScheduledTask -TaskName $name -Confirm:$false
    "removed $name"
  }
}
