# Puts a Start Menu shortcut on Ctrl+Alt+L that runs toggle-light-mode.ps1 hidden.
# Windows handles the key itself, no background process. Map a controller button to Ctrl+Alt+L
# (Steam Input desktop layout, Xbox Accessories, reWASD).
param([string]$Hotkey = 'CTRL+ALT+L', [string]$Light = 'Bedroom light')
$script = Join-Path $PSScriptRoot 'toggle-light-mode.ps1'
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Toggle bedroom light mode.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = (Get-Command powershell.exe).Source
$s.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$script`" -Light `"$Light`""
$s.WindowStyle = 7
$s.Hotkey = $Hotkey
$s.Save()
Write-Output "Shortcut: $lnk ($Hotkey)"
