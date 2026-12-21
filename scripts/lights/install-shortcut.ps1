# Puts a Start Menu shortcut on Ctrl+Alt+L that runs toggle-light-mode.mjs minimised.
# Windows handles the key itself, no background process. Map a controller button to Ctrl+Alt+L
# (Steam Input desktop layout, Xbox Accessories, reWASD).
param([string]$Hotkey = 'CTRL+ALT+L', [string]$Light = 'Bedroom light')
$script = Join-Path $PSScriptRoot 'toggle-light-mode.mjs'
$lnk = Join-Path ([Environment]::GetFolderPath('Programs')) 'Toggle bedroom light mode.lnk'
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($lnk)
$s.TargetPath = (Get-Command node.exe).Source
$s.Arguments = "`"$script`" `"$Light`""
$s.WindowStyle = 7
$s.Hotkey = $Hotkey
$s.Save()
Write-Output "Shortcut: $lnk ($Hotkey)"
