$ErrorActionPreference = 'Stop'

$projectRoot = 'E:\wewe-rss'
$serverRoot = Join-Path $projectRoot 'apps\server'
$logDir = Join-Path $projectRoot 'logs'
$stdoutLog = Join-Path $logDir 'server.out.log'
$stderrLog = Join-Path $logDir 'server.err.log'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$listenConn = Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue |
  Select-Object -First 1

$existing = @()

if ($listenConn) {
  $existing += Get-CimInstance Win32_Process -Filter "ProcessId = $($listenConn.OwningProcess)"
}

$existing += Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'node.exe' -and $_.CommandLine -like '*dist/main*'
}

$existing = $existing | Sort-Object ProcessId -Unique

if ($existing) {
  foreach ($proc in $existing) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 2
}

Start-Process -FilePath 'C:\Program Files\nodejs\node.exe' `
  -ArgumentList 'dist/main' `
  -WorkingDirectory $serverRoot `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -WindowStyle Hidden
