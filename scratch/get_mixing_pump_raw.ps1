$resp = Invoke-RestMethod -Uri 'http://192.168.0.105/api/v1/inventory' -Method Get
$comps = $resp.data.components
foreach ($c in $comps) {
    if ($c.role -eq 'MIXING_PUMP') {
        $c | ConvertTo-Json -Depth 5
    }
}
