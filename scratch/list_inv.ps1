$resp = Invoke-RestMethod -Uri 'http://192.168.0.105/api/v1/inventory' -Method Get
Write-Output "Status: $($resp.status)"
$comps = $resp.data.components
foreach ($c in $comps) {
    Write-Output "ID: $($c.id), Role: $($c.role), Interface: $($c.wiring.interface), Channel: $($c.wiring.channel), Addr: $($c.wiring.address), Pol: $($c.wiring.polarity)"
}
