$port = New-Object System.IO.Ports.SerialPort 'COM3', 115200, 'None', 8, 'One'
$port.ReadTimeout = 1000
try {
    $port.Open()
    $port.WriteLine("")
    Start-Sleep -Milliseconds 500
    while ($port.BytesToRead -gt 0) {
        Write-Output $port.ReadLine()
    }
} catch {
    Write-Output "Error: $_"
} finally {
    if ($port.IsOpen) {
        $port.Close()
    }
}
