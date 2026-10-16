# 寮€鍙戞ā寮忥紙npm run dev锛夐獙璇侊細娓叉煋鏃ュ織 + 瀹為檯鐢婚潰鎴浘銆?
#
# 涓や釜娉ㄦ剰鐐癸紙閮芥槸韪╄繃鐨勶級锛?
#   1. 鏃ュ織鏂囦欢蹇呴』鍐欏埌椤圭洰澶栥€傚啓鍦ㄦ牴鐩綍浼氳 Vite 鐨勬枃浠剁洃鍚綋鎴愭簮鐮佹敼鍔紝
#      瑙﹀彂椤甸潰閲嶈浇锛岃嚜宸辨妸鑷繁娴嬪嚭鐧藉睆銆?
#   2. 鎵撳寘妯″紡閫氳繃涓嶄唬琛ㄥ紑鍙戞ā寮忛€氳繃锛歞ev 涓嬩笉鍋氭墦鍖咃紝妯″潡閫愪釜鎸?ESM 鎻愪緵锛?
#      浠讳綍鍦ㄦā鍧楀姞杞芥湡鎶涢敊鐨勬枃浠堕兘浼氱洿鎺ョ櫧灞忋€?

$ErrorActionPreference = 'SilentlyContinue'
Set-Location $PSScriptRoot

$logDir = Join-Path $env:TEMP 'udash-devcheck'
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$out = Join-Path $logDir 'dev.txt'
$err = Join-Path $logDir 'devErr.txt'
Remove-Item $out, $err -Force -ErrorAction SilentlyContinue

$shot = Join-Path $env:APPDATA 'udash-electron-shell\debug-shot.png'
Remove-Item $shot -Force -ErrorAction SilentlyContinue

$env:UDASH_DEBUG_RENDERER = '1'
$env:UDASH_DEBUG_SCREENSHOT = '1'
$env:UDASH_DEBUG_SCREENSHOT_DELAY_MS = '60000'

$p = Start-Process -FilePath 'npm.cmd' -ArgumentList @('run', 'dev') `
  -RedirectStandardOutput $out -RedirectStandardError $err `
  -PassThru -WindowStyle Hidden

Start-Sleep -Seconds 85

$electronCount = (Get-Process -Name electron -ErrorAction SilentlyContinue | Measure-Object).Count
Write-Output ("electron 杩涚▼鏁? " + $electronCount)

Get-Process -Name electron -ErrorAction SilentlyContinue | Stop-Process -Force
Get-Process -Name node -ErrorAction SilentlyContinue |
  Where-Object { $_.Id -ne $PID } |
  Where-Object { (Get-CimInstance Win32_Process -Filter ("ProcessId=" + $_.Id) -ErrorAction SilentlyContinue).CommandLine -like '*vite*' } |
  Stop-Process -Force
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
$env:UDASH_DEBUG_RENDERER = $null
$env:UDASH_DEBUG_SCREENSHOT = $null

Write-Output "--- 娓叉煋杩涚▼娑堟伅 ---"
Get-Content $out -Encoding UTF8 -ErrorAction SilentlyContinue | Select-String -Pattern 'renderer:|debug\]'
Write-Output "--- stderr 鍏抽敭琛?---"
Get-Content $err -Encoding UTF8 -ErrorAction SilentlyContinue | Select-String -Pattern 'Error|error|failed'
Write-Output "--- 鎴浘鏄惁鐢熸垚 ---"
if (Test-Path $shot) { Write-Output ("鏈? " + $shot + "  (" + (Get-Item $shot).Length + " bytes)") } else { Write-Output "娌℃湁鐢熸垚鎴浘" }


