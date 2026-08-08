<#
.SYNOPSIS
  注册/卸载 wewe-rss 账号守护定时任务 (WeWeRSS-AccountKeeper)

.DESCRIPTION
  每天早上 08:30 运行一次 scripts\wewe-keeper.cjs,
  账号正常时秒退; 没有可用账号时自动通过飞书推送登录二维码。

.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\install-keeper-task.ps1
  powershell -ExecutionPolicy Bypass -File scripts\install-keeper-task.ps1 -Uninstall
#>
param(
  [switch]$Uninstall,
  [string]$TaskName = 'WeWeRSS-AccountKeeper'
)

$ErrorActionPreference = 'Stop'
$repoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
$scriptPath = Join-Path $repoRoot 'scripts\wewe-keeper.cjs'
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source

if ($Uninstall) {
  if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
    Write-Host "已卸载计划任务: $TaskName"
  } else {
    Write-Host "计划任务不存在: $TaskName"
  }
  return
}

$action = New-ScheduledTaskAction -Execute $nodeExe -Argument "`"$scriptPath`"" -WorkingDirectory $repoRoot

# 每天 08:30 运行一次
$startAt = (Get-Date).Date.AddHours(8).AddMinutes(30)
$trigger = New-ScheduledTaskTrigger -Daily -At $startAt

$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

$settings = New-ScheduledTaskSettingsSet `
  -StartWhenAvailable `
  -ExecutionTimeLimit (New-TimeSpan -Minutes 40) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger `
  -Principal $principal -Settings $settings -Force | Out-Null

Write-Host "已注册计划任务: $TaskName"
Write-Host "  命令: $nodeExe `"$scriptPath`""
Write-Host "  频率: 每天 08:30 一次"
Write-Host "  测试运行: Start-ScheduledTask -TaskName '$TaskName'"
