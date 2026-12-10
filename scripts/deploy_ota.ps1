param(
    [string]$Esp32Ip = "",
    [string]$ApiKey = "",
    [string]$BinPath = "",
    [int]$TimeoutSec = 120,
    [switch]$SkipPreflight = $false
)

$ErrorActionPreference = 'Stop'

$scriptDir = $PSScriptRoot
$repoRoot = (Resolve-Path (Join-Path $scriptDir "..")).Path

# 1. Resolve Binary File
if (-not $BinPath) {
    $BinPath = Join-Path $repoRoot "esp32\build\agrotech_esp32.bin"
}

if (-not (Test-Path $BinPath)) {
    Write-Error "Firmware binary not found at: $BinPath`nPlease run 'scripts/build_esp32.ps1' first."
    exit 1
}

$binFile = Get-Item $BinPath
$binBytes = [System.IO.File]::ReadAllBytes($BinPath)
$binSize = $binBytes.Length
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host " AgroTech ESP32 OTA Firmware Deployment" -ForegroundColor Cyan
Write-Host "==========================================================" -ForegroundColor Cyan
Write-Host "Binary File   : $($binFile.FullName)" -ForegroundColor DarkGray
Write-Host "Binary Size   : $([math]::Round($binSize / 1024, 2)) KB ($binSize bytes)" -ForegroundColor DarkGray

# 2. Resolve ESP32 IP & API Key
if (-not $Esp32Ip) {
    # Check if local profile defines IP
    $localEnv = Join-Path $scriptDir "esp32_env.local.ps1"
    if (Test-Path $localEnv) {
        . $localEnv
        if (Get-Variable -Name "LOCAL_ESP32_IP" -ErrorAction SilentlyContinue) {
            $Esp32Ip = $LOCAL_ESP32_IP
        }
    }
}

if (-not $Esp32Ip) {
    Write-Host "`n[?] Masukkan IP ESP32 di Greenhouse (contoh: 192.168.0.105): " -ForegroundColor Yellow -NoNewline
    $Esp32Ip = Read-Host
}

if (-not $Esp32Ip) {
    Write-Error "Alamat IP ESP32 tidak boleh kosong!"
    exit 1
}

if (-not $ApiKey) {
    $localEnv = Join-Path $scriptDir "esp32_env.local.ps1"
    if (Test-Path $localEnv) {
        if (Get-Variable -Name "LOCAL_API_KEY" -ErrorAction SilentlyContinue) {
            $ApiKey = $LOCAL_API_KEY
        }
    }
}
if (-not $ApiKey) {
    $ApiKey = "agrotech-secret-key"
}

Write-Host "Target ESP32  : http://$Esp32Ip" -ForegroundColor DarkGray

# 3. Pre-flight Check
if (-not $SkipPreflight) {
    Write-Host "`n[1/4] Menghubungi ESP32 (Pre-flight check)..." -ForegroundColor Yellow
    try {
        $statusUrl = "http://$Esp32Ip/api/v1/health"
        $preflightResp = Invoke-RestMethod -Uri $statusUrl -Method Get -TimeoutSec 10 -ErrorAction Stop
        $preflight = if ($preflightResp.data) { $preflightResp.data } else { $preflightResp }
        Write-Host "  -> ESP32 Online! Device ID: $($preflight.deviceId)" -ForegroundColor Green
        Write-Host "  -> Firmware Saat Ini : v$($preflight.firmwareVersion)" -ForegroundColor Green
        Write-Host "  -> Uptime            : $($preflight.uptimeSec) detik" -ForegroundColor DarkGray
        
        # Check active fertigation
        if ($preflight.runtimeState -and $preflight.runtimeState -match "MIXING|DELIVERING") {
            Write-Warning "ESP32 sedang menjalankan proses fertigasi/mixing aktif ($($preflight.runtimeState))!"
            Write-Warning "Update firmware dibatalkan demi keselamatan tanaman."
            exit 1
        }
    } catch {
        Write-Warning "Gagal menghubungi status endpoint ESP32 di ${statusUrl}: $_"
        Write-Host "Apakah Anda ingin melanjutkan upload tanpa pre-flight? (Y/N): " -ForegroundColor Yellow -NoNewline
        $ans = Read-Host
        if ($ans -ne "Y" -and $ans -ne "y") {
            exit 1
        }
    }
}

# 4. Stream Firmware Binary Upload
Write-Host "`n[2/4] Mengunggah firmware ke ESP32 ($([math]::Round($binSize / 1024, 2)) KB)..." -ForegroundColor Yellow

Add-Type -AssemblyName System.Net.Http
$otaUrl = "http://$Esp32Ip/api/v1/system/firmware-update"
$handler = [System.Net.Http.HttpClientHandler]::new()
$client = [System.Net.Http.HttpClient]::new($handler)
$client.Timeout = [System.TimeSpan]::FromSeconds($TimeoutSec)

if ($ApiKey) {
    $client.DefaultRequestHeaders.Authorization = [System.Net.Http.Headers.AuthenticationHeaderValue]::new("Bearer", $ApiKey)
}

$content = [System.Net.Http.ByteArrayContent]::new($binBytes)
$content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::new("application/octet-stream")
$content.Headers.ContentLength = $binSize

$sw = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $postTask = $client.PostAsync($otaUrl, $content)
    
    # Progress display while waiting for completion
    while (-not $postTask.IsCompleted) {
        Start-Sleep -Milliseconds 500
        $elapsed = [math]::Round($sw.Elapsed.TotalSeconds, 1)
        Write-Host "  -> Mengirim data... ($elapsed s)" -ForegroundColor DarkGray
    }
    
    $response = $postTask.Result
    $sw.Stop()
    $body = $response.Content.ReadAsStringAsync().Result
    
    if (-not $response.IsSuccessStatusCode) {
        Write-Host "`n[!] Upload GAGAL! HTTP Status: $($response.StatusCode) ($([int]$response.StatusCode))" -ForegroundColor Red
        Write-Host "Response Body: $body" -ForegroundColor Red
        exit 1
    }
    
    Write-Host "`n  -> Firmware berhasil dikirim dalam $([math]::Round($sw.Elapsed.TotalSeconds, 2)) detik!" -ForegroundColor Green
    Write-Host "  -> Respons ESP32: $body" -ForegroundColor Green
} catch {
    Write-Error "Terjadi kesalahan koneksi saat transmisi OTA: $_"
    exit 1
} finally {
    $client.Dispose()
    $handler.Dispose()
}

# 5. Wait for Reboot and Poll Post-Update Verification
Write-Host "`n[3/4] Menunggu ESP32 me-restart ke partisi firmware baru (jeda 5 detik)..." -ForegroundColor Yellow
Start-Sleep -Seconds 5

Write-Host "`n[4/4] Memverifikasi kesehatan firmware baru..." -ForegroundColor Yellow
$verifySuccess = $false
$maxPollAttempts = 20
$pollIntervalSec = 3

for ($attempt = 1; $attempt -le $maxPollAttempts; $attempt++) {
    Write-Host "  -> Polling status ESP32 (percobaan $attempt/$maxPollAttempts)..." -ForegroundColor DarkGray
    try {
        $statusUrl = "http://$Esp32Ip/api/v1/health"
        $postResp = Invoke-RestMethod -Uri $statusUrl -Method Get -TimeoutSec 5 -ErrorAction Stop
        $postStatus = if ($postResp.data) { $postResp.data } else { $postResp }
        
        Write-Host "`n==========================================================" -ForegroundColor Green
        Write-Host " DEPLOYMENT SUKSES & TERVERIFIKASI!" -ForegroundColor Green
        Write-Host "==========================================================" -ForegroundColor Green
        Write-Host "Device ID          : $($postStatus.deviceId)" -ForegroundColor White
        Write-Host "Firmware Version   : v$($postStatus.firmwareVersion)" -ForegroundColor White
        Write-Host "Uptime Baru        : $($postStatus.uptimeSec) detik" -ForegroundColor White
        Write-Host "Runtime State      : $($postStatus.runtimeState)" -ForegroundColor White
        Write-Host "Health Status      : $($postStatus.health)" -ForegroundColor White
        Write-Host "==========================================================" -ForegroundColor Green
        $verifySuccess = $true
        break
    } catch {
        Start-Sleep -Seconds $pollIntervalSec
    }
}

if (-not $verifySuccess) {
    Write-Warning "`n[!] ESP32 belum merespons kembali setelah $($maxPollAttempts * $pollIntervalSec) detik."
    Write-Warning "Kemungkinan penyebab:"
    Write-Warning "1. Perangkat masih dalam proses inisialisasi Wi-Fi / NVS."
    Write-Warning "2. Jika firmware baru mengalami crash, bootloader rollback otomatis akan memulihkan firmware lama."
    Write-Warning "Periksa log serial port di Greenhouse jika ESP32 tetap tidak merespons."
    exit 1
}

