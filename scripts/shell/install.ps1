$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$sourceExe = Join-Path $repoRoot 'target\release\noctis.exe'
$sourceIcon = Join-Path $repoRoot 'apps\desktop\src-tauri\icons\icon.ico'
$installRoot = Join-Path $env:LOCALAPPDATA 'Noctis'
$exe = Join-Path $installRoot 'noctis.exe'
$oldExe = Join-Path $installRoot 'noctis-glance.exe'
$icon = Join-Path $installRoot 'noctis.ico'
$profile = Join-Path $installRoot 'glance-window'
$nodeConfig = Join-Path $installRoot 'node\node.json'

if (!(Test-Path -LiteralPath $sourceExe -PathType Leaf)) {
    throw 'Run cargo build --release -p noctis-window from the repository root first.'
}
if (!(Test-Path -LiteralPath $sourceIcon -PathType Leaf)) {
    throw 'The Noctis icon is missing from the repository.'
}

try {
    $core = [Uri]((Get-Content -LiteralPath $nodeConfig -Raw | ConvertFrom-Json).coreUrl)
    if (!$core.IsAbsoluteUri -or $core.Scheme -notin @('http', 'https') -or $core.UserInfo) {
        throw 'Expected an HTTP or HTTPS origin.'
    }
    $coreUrl = $core.GetLeftPart([UriPartial]::Authority)
} catch {
    # Parser errors can include the credential from node.json.
    throw 'Could not read a valid coreUrl from the Noctis node configuration.'
}

foreach ($process in (Get-Process -Name 'noctis', 'noctis-glance' -ErrorAction SilentlyContinue)) {
    if ($process.Path -in @($exe, $oldExe) -and !$process.HasExited) {
        Stop-Process -InputObject $process
        if (!$process.WaitForExit(10000)) {
            throw 'The installed Noctis window did not exit.'
        }
    }
}

Copy-Item -LiteralPath $sourceExe -Destination $exe -Force
Copy-Item -LiteralPath $sourceIcon -Destination $icon -Force

$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut((Join-Path $programs 'Noctis.lnk'))
$shortcut.TargetPath = $exe
$shortcut.Arguments = '"{0}" "{1}" app' -f $coreUrl, $profile
$shortcut.WorkingDirectory = $installRoot
$shortcut.IconLocation = "$icon,0"
$shortcut.Save()
Write-Output 'Installed Noctis and its Start Menu shortcut.'
