param()

$ErrorActionPreference = 'Stop'
$root = 'F:\bishe'
$backendDir = Join-Path $root 'backend'
$stateDir = Join-Path $root '.dev'
$logDir = Join-Path $stateDir 'logs'
$frontendPidFile = Join-Path $stateDir 'frontend.pid'
$backendPidFile = Join-Path $stateDir 'backend.pid'
$frontendOutLog = Join-Path $logDir 'frontend.out.log'
$frontendErrLog = Join-Path $logDir 'frontend.err.log'
$backendOutLog = Join-Path $logDir 'backend.out.log'
$backendErrLog = Join-Path $logDir 'backend.err.log'
$pythonExe = 'F:\pyenviroment\py39CNN\python.exe'
$frontendUrl = 'http://127.0.0.1:5173'
$backendHealthUrl = 'http://127.0.0.1:8000/api/health'

New-Item -ItemType Directory -Force -Path $stateDir, $logDir | Out-Null

function Stop-IfRunning([string]$pidFile) {
    if (Test-Path $pidFile) {
        $pidValue = (Get-Content -Raw $pidFile).Trim()
        if ($pidValue) {
            $process = Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue
            if ($process) {
                Stop-Process -Id $process.Id -Force -ErrorAction SilentlyContinue
            }
        }
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
    }
}

function Wait-ForUrl([string]$url, [int]$timeoutSeconds) {
    $start = Get-Date
    while (((Get-Date) - $start).TotalSeconds -lt $timeoutSeconds) {
        try {
            Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2 | Out-Null
            return $true
        } catch {
            Start-Sleep -Milliseconds 700
        }
    }
    return $false
}

Stop-IfRunning $frontendPidFile
Stop-IfRunning $backendPidFile

$backendCmd = 'cd /d "{0}" && "{1}" -m uvicorn app.main:app --host 127.0.0.1 --port 8000 1>>"{2}" 2>>"{3}"' -f $backendDir, $pythonExe, $backendOutLog, $backendErrLog
$frontendCmd = 'cd /d "{0}" && npm.cmd run dev -- --host 127.0.0.1 --port 5173 1>>"{1}" 2>>"{2}"' -f $root, $frontendOutLog, $frontendErrLog

$backend = Start-Process -FilePath 'C:\Windows\System32\cmd.exe' -ArgumentList '/c', $backendCmd -WindowStyle Hidden -PassThru
$frontend = Start-Process -FilePath 'C:\Windows\System32\cmd.exe' -ArgumentList '/c', $frontendCmd -WindowStyle Hidden -PassThru

Set-Content -Path $backendPidFile -Value $backend.Id -Encoding ascii
Set-Content -Path $frontendPidFile -Value $frontend.Id -Encoding ascii

$backendReady = Wait-ForUrl $backendHealthUrl 18
$frontendReady = Wait-ForUrl $frontendUrl 18

Write-Host "Backend PID: $($backend.Id)"
Write-Host "Frontend PID: $($frontend.Id)"
Write-Host '服务已后台启动。'
Write-Host "前端: $frontendUrl"
Write-Host "后端: $backendHealthUrl"
Write-Host "日志目录: $logDir"

if ($frontendReady) {
    Start-Process $frontendUrl | Out-Null
    Write-Host '浏览器已自动打开前端页面。'
} else {
    Write-Host '前端启动超时，请检查日志。'
}

if (-not $backendReady) {
    Write-Host '后端健康检查超时，请检查后端日志。'
}
