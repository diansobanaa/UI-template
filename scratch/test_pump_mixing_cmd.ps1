$body = @{
    payload = @{
        commandId = "cmd-test-mixing-" + (Get-Random)
        type = "COMPONENT_TIMED"
        componentId = "pump_mixing"
        durationSeconds = 5
    }
} | ConvertTo-Json -Depth 4

$resp = Invoke-RestMethod -Uri 'http://192.168.0.105/api/v1/commands' -Method Post -Body $body -ContentType 'application/json'
$resp | ConvertTo-Json -Depth 4
