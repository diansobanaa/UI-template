param(
    [string]$Ip = "192.168.0.120",
    [string]$Token = "agrotech-secret-key",
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$RepoRoot = Split-Path -Parent $PSScriptRoot
$Esp32Dir = Join-Path $RepoRoot "esp32"
$BinPath  = Join-Path $Esp32Dir "build\agrotech_esp32.bin"

if (-not $SkipBuild) {
    . (Join-Path $PSScriptRoot "load_esp32_env.ps1")
    $cfg = Get-Esp32Profile
    Write-Host "[OTA] Building firmware in $($cfg.Esp32Dir)..."
    Push-Location $cfg.Esp32Dir
    try {
        & $cfg.PythonExe $cfg.IdfPy build
        if ($LASTEXITCODE -ne 0) { throw "idf.py build failed with exit code $LASTEXITCODE" }
    } finally {
        Pop-Location
    }
}

if (-not (Test-Path $BinPath)) {
    throw "Firmware binary not found at $BinPath"
}

$fileBytes = [System.IO.File]::ReadAllBytes($BinPath)
$sizeMb = [Math]::Round($fileBytes.Length / 1MB, 2)
Write-Host "[OTA] Uploading $BinPath ($($fileBytes.Length) bytes / $sizeMb MB) to http://$Ip/api/v1/system/firmware-update ..."

$uri = "http://$Ip/api/v1/system/firmware-update"
$headers = @{
    "Authorization" = "Bearer $Token"
    "Content-Type"  = "application/octet-stream"
}

$sw = [System.Diagnostics.Stopwatch]::StartNew()
$resp = Invoke-RestMethod -Uri $uri -Method Post -Headers $headers -Body $fileBytes -TimeoutSec 180
$sw.Stop()
Write-Host "[OTA] Response in $([Math]::Round($sw.Elapsed.TotalSeconds, 1))s: $($resp | ConvertTo-Json -Compress)"

Write-Host "[OTA] Waiting for ESP32 safe reboot & health check..."
Start-Sleep -Seconds 6
for ($i = 1; $i -le 15; $i++) {
    try {
        $h = Invoke-RestMethod -Uri "http://$Ip/api/v1/health" -Headers @{ Authorization = "Bearer $Token" } -TimeoutSec 3
        if ($h.success) {
            Write-Host "[OTA] ESP32 ONLINE! uptime=$($h.data.uptimeSec)s fw=$($h.data.firmwareVersion) state=$($h.data.runtimeState)"
            exit 0
        }
    } catch {
        Start-Sleep -Seconds 2
    }
}
throw "ESP32 did not come back online within timeout after OTA reboot."
