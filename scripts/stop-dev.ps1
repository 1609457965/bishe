param()

$ErrorActionPreference = 'Stop'
$root = 'F:\bishe'
$stateDir = Join-Path $root '.dev'
$frontendPidFile = Join-Path $stateDir 'frontend.pid'
$backendPidFile = Join-Path $stateDir 'backend.pid'

function Stop-ProcessTree([int]$pidValue) {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $pidValue" -ErrorAction SilentlyContinue
    foreach ($child in $children) {
        Stop-ProcessTree -pidValue $child.ProcessId
    }
    $process = Get-Process -Id $pidValue -ErrorAction SilentlyContinue
    if ($process) {
        Stop-Process -Id $pidValue -Force -ErrorAction SilentlyContinue
    }
}

function Stop-FromPidFile([string]$name, [string]$pidFile) {
    if (-not (Test-Path $pidFile)) {
        Write-Host "$name 未记录 PID。"
        return
    }

    $pidValue = (Get-Content -Raw $pidFile).Trim()
    if (-not $pidValue) {
        Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
        Write-Host "$name PID 为空，已清理。"
        return
    }

    $process = Get-Process -Id ([int]$pidValue) -ErrorAction SilentlyContinue
    if ($process) {
        Stop-ProcessTree -pidValue ([int]$pidValue)
        Write-Host "$name 已关闭 (PID $pidValue)。"
    } else {
        Write-Host "$name 进程不存在，已清理 PID。"
    }

    Remove-Item $pidFile -Force -ErrorAction SilentlyContinue
}

function Stop-ByPort([int]$port, [string]$name) {
    $connections = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if (-not $connections) {
        Write-Host "$name 端口 $port 没有监听进程。"
        return
    }

    $pids = $connections | Select-Object -ExpandProperty OwningProcess -Unique
    foreach ($pidValue in $pids) {
        if ($pidValue -and $pidValue -gt 0) {
            Stop-ProcessTree -pidValue ([int]$pidValue)
            Write-Host "$name 端口 $port 已清理进程 PID $pidValue。"
        }
    }
}

Stop-FromPidFile '前端' $frontendPidFile
Stop-FromPidFile '后端' $backendPidFile
Stop-ByPort 5173 '前端'
Stop-ByPort 8000 '后端'
Write-Host '前后端已停止，可以安全关闭浏览器页面。'
