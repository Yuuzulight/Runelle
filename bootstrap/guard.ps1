$ErrorActionPreference='Stop'
function Assert-Idle {
$free=(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
$load=(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
$busy=Get-CimInstance Win32_Process | Where-Object {$_.Name -match 'ffxiv|genshin|starrail|wuthering|valorant|fortnite|win64-shipping|eldenring|overwatch|cs2\.exe|dota2|league of legends|warframe|zenless|^(rustc|cargo|link|cl|main|ninja|cmake|msbuild|ffmpeg|blender|llama-server|ml64|stage\d+)\.exe$' -or $_.ExecutablePath -match '\\steamapps\\common\\' -or ($_.Name -match '^(node|python|python3)\.exe$' -and $_.CommandLine -notmatch 'mashironlabs\\runelle-optional\\.*astro\.mjs" dev\b' -and $_.CommandLine -match 'verify-|runelle|benchmark|test.js|render|train')}
"free=$free load=$load busy=$($busy.Count)" | Write-Host
if (!$free -or $free -lt 4194304 -or $null -eq $load -or $load -gt 80 -or $busy){$busy.Name;throw 'guard'}
}

function Invoke-Blob($program,$file,$out) {
  if ($file -eq 'badhandle') { $file='&1' }
  if (Test-Path $out) { throw "Existing $out" }
  $p=Start-Process -FilePath $env:ComSpec -ArgumentList "/d /c .\$program.exe > $out <$file" -WindowStyle Hidden -PassThru
  if (!$p.WaitForExit(15000)) { taskkill /PID $p.Id /T /F; throw 'timeout' }
  return $p.ExitCode
}

