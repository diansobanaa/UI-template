$port = New-Object System.IO.Ports.SerialPort "COM3", 115200, [System.IO.Ports.Parity]::None, 8, [System.IO.Ports.StopBits]::One
$port.ReadTimeout = 500
$port.Open()

# Discard initial buffer
try { while ($true) { $port.ReadLine() | Out-Null } } catch {}

# Trigger command in background or via WebRequest
$body = @{
    payload = @{
        commandId = "cmd-trace-" + (Get-Random)
        type = "COMPONENT_TIMED"
        componentId = "pump_mixing"
        durationSeconds = 4
    }
} | ConvertTo-Json -Depth 4

$null = Invoke-RestMethod -Uri 'http://192.168.0.105/api/v1/commands' -Method Post -Body $body -ContentType 'application/json'

$deadline = (Get-Date).AddSeconds(6)
$lines = @()
while ((Get-Date) -lt $deadline) {
    try {
        $line = $port.ReadLine()
        $lines += $line
    } catch [System.TimeoutException] {
        # continue
    }
}
$port.Close()

$lines | ForEach-Object { Write-Output $_ }
