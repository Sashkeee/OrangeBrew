param([ValidateSet('start', 'stop', 'status', 'logs', 'start-aqa', 'stop-aqa')][string]$Action = 'status')
$ErrorActionPreference = 'Stop'
$runtimeRoot = Join-Path $PSScriptRoot 'runtime'
$observability = @('compose', '--env-file', '.env.observability', '-f', 'docker-compose.observability.yml', '-f', 'docker-compose.local-observability.yml')
$application = @('compose', '-p', 'orangebrew-local', '--env-file', '.env.app', '-f', 'docker-compose.test.yml', '-f', 'docker-compose.kafka.yml', '-f', 'docker-compose.simulator.yml', '-f', 'docker-compose.mockoon.yml', '-f', 'docker-compose.local-app.yml', '-f', '../../tools/aqa-notifications/compose.local.yml')
$aqaApplication = $application + @('--profile', 'aqa')
function Invoke-Docker([string[]]$DockerArgs) {
    & docker @DockerArgs
    if ($LASTEXITCODE -ne 0) { throw "Docker exited with code $LASTEXITCODE" }
}
function Start-AqaNotifications {
    Invoke-Docker ($observability + @('wait', 'kafka-bootstrap'))
    New-Item -ItemType Directory -Force -Path (Join-Path $PSScriptRoot 'aqa-data') | Out-Null
    Invoke-Docker ($aqaApplication + @('up', '-d', '--build', '--wait', '--wait-timeout', '60', 'aqa-notifications'))
}
Push-Location -LiteralPath $runtimeRoot
try {
    switch ($Action) {
        'start' {
            Invoke-Docker ($observability + @('up', '-d'))
            Invoke-Docker ($application + @('up', '-d', '--no-build'))
            Start-AqaNotifications
        }
        'start-aqa' {
            Invoke-Docker ($observability + @('up', '-d', 'kafka-bootstrap'))
            Start-AqaNotifications
        }
        'stop-aqa' {
            Invoke-Docker ($aqaApplication + @('stop', 'aqa-notifications'))
        }
        'stop' {
            Invoke-Docker ($aqaApplication + @('stop'))
            Invoke-Docker ($observability + @('stop'))
        }
        'status' {
            Invoke-Docker ($aqaApplication + @('ps', '-a'))
            Invoke-Docker ($observability + @('ps', '-a'))
        }
        'logs' {
            Invoke-Docker ($aqaApplication + @('logs', '--no-color', '--tail', '80'))
            Invoke-Docker ($observability + @('logs', '--no-color', '--tail', '40', 'filebeat', 'logstash'))
        }
    }
} finally {
    Pop-Location
}
