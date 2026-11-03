$port = New-Object System.IO.Ports.SerialPort 'COM3', 115200, 'None', 8, 'One'
$port.ReadTimeout = 500
try {
    $port.Open()
    # Clear any old data
    while ($port.BytesToRead -gt 0) { [void]$port.ReadExisting() }

    # Start test mixing via HTTP
    $payload = @{
        rawWaterTargetMl = 100
        thresholdPercent = 50
        postMixDurationSec = 3
        channels = @()
    } | ConvertTo-Json

    Write-Output "Sending start mixing test request..."
    $resp = Invoke-RestMethod -Uri "http://192.168.0.105/api/v1/calibration/test-mixing" -Method Post -Body $payload -ContentType "application/json" -TimeoutSec 3
    Write-Output "Response: $($resp | ConvertTo-Json -Compress)"

    # Read serial for 6 seconds
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    while ($sw.ElapsedMilliseconds -lt 6000) {
        try {
            while ($port.BytesToRead -gt 0) {
                $line = $port.ReadLine()
                if ($line -match "MIX|PCF|ACTUATOR|pump|PUMP|raw|mixing|dosing") {
                    Write-Output $line
                }
            }
        } catch [TimeoutException] { }
        Start-Sleep -Milliseconds 100
    }

    # Stop test if still running
    try {
        $stopResp = Invoke-RestMethod -Uri "http://192.168.0.105/api/v1/calibration/test-mixing/stop" -Method Post -Body "{}" -ContentType "application/json" -TimeoutSec 3
        Write-Output "Stop response: $($stopResp | ConvertTo-Json -Compress)"
    } catch { }

} catch {
    Write-Output "Error: $_"
} finally {
    if ($port.IsOpen) {
        $port.Close()
    }
}
