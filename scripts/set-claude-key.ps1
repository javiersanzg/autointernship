# Small window to store the Claude API key in .env.local (ignored by git). The key is typed hidden, is never printed,
# and is checked afterwards by listing models, which generates nothing.
#   pwsh -STA -File scripts/set-claude-key.ps1
Add-Type -AssemblyName System.Windows.Forms
$repo = Split-Path -Parent $PSScriptRoot
$envFile = Join-Path $repo '.env.local'

$form = New-Object Windows.Forms.Form -Property @{ Text = 'Autointernship: clave de Claude'; Width = 520; Height = 190; StartPosition = 'CenterScreen'; TopMost = $true; FormBorderStyle = 'FixedDialog'; MaximizeBox = $false }
$label = New-Object Windows.Forms.Label -Property @{ Text = 'Pega la clave del workspace Autointernship y pulsa Guardar.'; Left = 16; Top = 16; Width = 470 }
$box = New-Object Windows.Forms.TextBox -Property @{ Left = 16; Top = 48; Width = 470; UseSystemPasswordChar = $true }
$ok = New-Object Windows.Forms.Button -Property @{ Text = 'Guardar'; Left = 386; Top = 92; Width = 100; DialogResult = 'OK' }
$form.AcceptButton = $ok
$form.Controls.AddRange(@($label, $box, $ok))
if ($form.ShowDialog() -ne 'OK') { exit 2 }

$key = $box.Text.Trim()
if (-not $key.StartsWith('sk-ant-')) {
  [Windows.Forms.MessageBox]::Show('Eso no parece una clave de Claude. No se ha guardado nada.', 'Autointernship') | Out-Null
  exit 1
}
$keep = @()
if (Test-Path -LiteralPath $envFile) { $keep = @(Get-Content -LiteralPath $envFile | Where-Object { $_ -and $_ -notmatch 'ANTHROPIC_API_KEY' -and $_ -notmatch '^\s*sk-ant-' }) }
[IO.File]::WriteAllLines($envFile, [string[]]($keep + "ANTHROPIC_API_KEY=$key"), (New-Object Text.UTF8Encoding($false)))
$key = $null

Set-Location $repo
$result = & node scripts/claude-check.mjs 2>&1 | Out-String
$message = if ($result -match 'KEY_OK') { 'Guardada y comprobada. Funciona.' } else { "Guardada, pero la comprobacion ha dicho: $($result.Trim())" }
[Windows.Forms.MessageBox]::Show($message, 'Autointernship') | Out-Null
