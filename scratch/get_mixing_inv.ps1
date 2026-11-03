$inv = (Invoke-RestMethod -Uri 'http://192.168.0.105/api/v1/inventory' -Method Get).data.components
$item = $inv | Where-Object { $_.id -eq 'pump_mixing' }
$item | ConvertTo-Json -Depth 5
