$existing = Get-CimInstance Win32_Process | Where-Object {
  $_.Name -eq 'ngrok.exe' -and $_.CommandLine -like '*http 4000*'
}

if ($existing) {
  foreach ($proc in $existing) {
    Stop-Process -Id $proc.ProcessId -Force -ErrorAction SilentlyContinue
  }
}
