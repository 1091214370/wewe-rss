$ErrorActionPreference = 'Stop'

$logDir = 'E:\wewe-rss\logs'
$stdoutLog = Join-Path $logDir 'ngrok.out.log'
$stderrLog = Join-Path $logDir 'ngrok.err.log'
$ngrokExe = 'C:\Users\Administrator\AppData\Local\Microsoft\WindowsApps\ngrok.exe'

New-Item -ItemType Directory -Force -Path $logDir | Out-Null

$existing = Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'ngrok.exe' -and $_.CommandLine -like '*http 4000*'
}

if ($existing) {
  foreach ($proc in $existing) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
  Start-Sleep -Seconds 2
}

if (Test-Path $stdoutLog) {
  Remove-Item $stdoutLog -Force
}

if (Test-Path $stderrLog) {
  Remove-Item $stderrLog -Force
}

Start-Process -FilePath $ngrokExe `
  -ArgumentList 'http', '4000', '--log=stdout' `
  -RedirectStandardOutput $stdoutLog `
  -RedirectStandardError $stderrLog `
  -WindowStyle Hidden
