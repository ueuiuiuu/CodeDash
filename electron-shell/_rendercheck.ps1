# 渲染验证：带渲染进程控制台转发启动应用，捕获 Langfuse 追踪面板的真实渲染情况。
#
# 依赖 main.ts 里临时的 UDASH_DEBUG_RENDERER 分支与 App.tsx 的临时自动打开逻辑。
# 这两处在验证完成后会被撤掉。

$ErrorActionPreference = 'SilentlyContinue'
Set-Location $PSScriptRoot
Remove-Item render.txt, renderErr.txt -ErrorAction SilentlyContinue

$env:UDASH_DEBUG_RENDERER = '1'

$p = Start-Process -FilePath 'npx.cmd' -ArgumentList @('electron', '.') `
  -RedirectStandardOutput 'render.txt' -RedirectStandardError 'renderErr.txt' `
  -PassThru -WindowStyle Hidden

Start-Sleep -Seconds 22

$count = (Get-Process -Name electron -ErrorAction SilentlyContinue | Measure-Object).Count
Write-Output ("electron 进程数: " + $count)

Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
$env:UDASH_DEBUG_RENDERER = $null

Write-Output "--- 渲染进程与主进程日志 ---"
Get-Content render.txt -Encoding UTF8 -ErrorAction SilentlyContinue
Write-Output "--- stderr ---"
Get-Content renderErr.txt -Encoding UTF8 -ErrorAction SilentlyContinue
