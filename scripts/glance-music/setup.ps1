# Music on the glance panel: installs it, or with -Remove takes all of it away again.
#
#   powershell -NoProfile -File .\scripts\glance-music\setup.ps1 [-Lrclib] [-Remove]
#
# It builds the audio helper, adds the Spicetify extension (Spotify restarts), and sets "music" in
# glance.json, which makes the node run the bridge from its next start. -Lrclib also looks lyrics up
# on lrclib.net when Spicy Lyrics has none, which sends that site the song's name and artist.
param([switch]$Lrclib, [switch]$Remove)
$ErrorActionPreference = 'Stop'

$extension = 'noctis-glance.js'
$helper = Join-Path $PSScriptRoot 'noctis-levels.exe'
$config = Join-Path $env:LOCALAPPDATA 'Noctis\node\glance.json'

if (!(Get-Command spicetify -ErrorAction SilentlyContinue)) { throw 'Spicetify is not installed.' }
$installed = Join-Path (Split-Path (spicetify -c)) "Extensions\$extension"

$glance = if (Test-Path -LiteralPath $config) {
    Get-Content -LiteralPath $config -Raw | ConvertFrom-Json
} else { [pscustomobject]@{ enabled = $true } }
$glance.PSObject.Properties.Remove('music')

if ($Remove) {
    spicetify config extensions "$extension-"
    if (Test-Path -LiteralPath $installed) { Remove-Item -LiteralPath $installed }
} else {
    if (!(Test-Path -LiteralPath $helper)) {
        & (Join-Path $PSScriptRoot 'build.cmd')
        if ($LASTEXITCODE -ne 0) { throw 'The audio helper did not build. It needs Visual Studio with C++.' }
    }
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $extension) -Destination $installed -Force
    spicetify config extensions $extension
    $glance | Add-Member music $(if ($Lrclib) { 'lrclib' } else { 'spicy' })
}
spicetify apply
if ($LASTEXITCODE -ne 0) { throw 'Spicetify could not apply the change.' }

# Without a byte order mark, which JSON.parse refuses.
[IO.File]::WriteAllText($config, ($glance | ConvertTo-Json))
Write-Output "Done. Restart the node, then press the note under the glance panel's clock."
