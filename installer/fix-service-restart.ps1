<#
  Run once on an existing installation to add auto-restart and logging.
  Must be run as Administrator.
#>

$serviceName = "HealthLOQHashGenerator"
$logDir      = "C:\ProgramData\HealthLOQ"
$svc         = Get-WmiObject Win32_Service -Filter "Name='$serviceName'" -ErrorAction SilentlyContinue
$installDir  = if ($svc) { $svc.PathName } else { $null }

# Find nssm.exe next to this script, or fall back to the install dir
$nssm = Join-Path $PSScriptRoot "nssm.exe"
if (-not (Test-Path $nssm)) {
    # Try to find it from the service path
    if ($installDir) {
        $dir  = Split-Path ($installDir -replace '^"', '' -replace '".*', '') -Parent
        $nssm = Join-Path $dir "nssm.exe"
    }
}
if (-not (Test-Path $nssm)) { throw "nssm.exe not found. Run from the HealthLOQ installation folder." }

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

Write-Host "Stopping service..." -ForegroundColor Cyan
& $nssm stop $serviceName 2>$null
Start-Sleep -Seconds 3

Write-Host "Applying auto-restart and logging settings..." -ForegroundColor Cyan
& $nssm set $serviceName AppExit                   Default Restart
& $nssm set $serviceName AppRestartDelay           10000
& $nssm set $serviceName AppStdout                 "$logDir\stdout.log"
& $nssm set $serviceName AppStderr                 "$logDir\stderr.log"
& $nssm set $serviceName AppStdoutCreationDisposition 4
& $nssm set $serviceName AppStderrCreationDisposition 4
& $nssm set $serviceName AppRotateFiles            1
& $nssm set $serviceName AppRotateSeconds          86400
& $nssm set $serviceName AppRotateBytes            10485760

Write-Host "Starting service..." -ForegroundColor Cyan
& $nssm start $serviceName
Start-Sleep -Seconds 5

$svcStatus = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
$status = if ($svcStatus) { $svcStatus.Status } else { "Not found" }
Write-Host "Service status: $status" -ForegroundColor Green
Write-Host "Logs will appear in: $logDir" -ForegroundColor Green
