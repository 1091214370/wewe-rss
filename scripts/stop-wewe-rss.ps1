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
}
