$resp = Invoke-RestMethod -Uri 'http://192.168.0.105/api/v1/inventory' -Method Get
$comps = $resp.data.components
foreach ($c in $comps) {
    if ($c.wiring.interface -eq 'I2C' -and $c.wiring.address -eq '0x20') {
        Write-Output "$($c.componentId): channel=$($c.wiring.channel), polarity=$($c.wiring.polarity), role=$($c.role)"
    }
}
