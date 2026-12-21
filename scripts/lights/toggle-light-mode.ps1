# Flips one light between colour and white mode through the local Noctis core.
# Bind it to a key or controller button (see install-shortcut.ps1). Home PC only: the core token
# is read from the DPAPI file the home node already keeps.
param(
  [string]$Light = 'Bedroom light',
  [int]$ColorTempK = 6500,
  [string]$Core = 'http://127.0.0.1:7718'
)
$ErrorActionPreference = 'Stop'
$dir = Join-Path $env:LOCALAPPDATA 'Noctis'
$secure = ConvertTo-SecureString (Get-Content (Join-Path $dir 'core-token.dpapi') -Raw).Trim()
$token = [System.Net.NetworkCredential]::new('', $secure).Password
$headers = @{ Authorization = "Bearer $token" }
$memory = Join-Path $dir "last-colour-$($Light -replace '[^\w]', '_').json"

try {
  $state = (Invoke-RestMethod "$Core/lights" -Headers $headers).lights.lights | Where-Object { $_.name -eq $Light }
  if (-not $state) { throw "No light named '$Light'" }
  if (-not $state.online) { throw "$Light is offline: $($state.error)" }

  if ($state.mode -eq 'colour') {
    # Remember the colour so the next flip brings it back.
    @{ hue = $state.hue; saturation = $state.saturation } | ConvertTo-Json | Set-Content $memory
    $change = @{ light = $Light; on = $true; mode = 'white'; colorTempK = $ColorTempK; brightness = 100 }
  } else {
    $colour = if (Test-Path $memory) { Get-Content $memory -Raw | ConvertFrom-Json } else { [pscustomobject]@{ hue = 270; saturation = 100 } }
    $change = @{ light = $Light; on = $true; hue = [int]$colour.hue; saturation = [int]$colour.saturation }
  }
  $body = @{ idempotencyKey = [guid]::NewGuid().ToString(); changes = @($change) } | ConvertTo-Json -Depth 4
  Invoke-RestMethod "$Core/lights/set" -Method Post -Headers $headers -ContentType 'application/json' -Body $body | Out-Null
} catch {
  Add-Content (Join-Path $dir 'toggle-light-mode.log') "$(Get-Date -Format s) $($_.Exception.Message)"
  throw
}
