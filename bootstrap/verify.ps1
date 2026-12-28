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
function Build-Stage($compiler,$file,$name) {
  Assert-Idle
  $status=Invoke-Blob $compiler $file "$name.bin"
  if ($status -ne 0) { throw "$compiler rejected $file with $status" }
  & "$PSScriptRoot/runtime/package.ps1" -Blob "$name.bin" -Out "$name.exe"
}
function Compare-File($a,$b) {
  if ((Get-FileHash $a).Hash -ne (Get-FileHash $b).Hash) { throw "$a differs from $b" }
}
$dir=Join-Path $env:TEMP ("runelle-" + [guid]::NewGuid())
New-Item -Type Directory -Path $dir | Out-Null
Write-Host $dir
Push-Location $dir
try {
  Copy-Item "$PSScriptRoot/compiler.runelle" compiler.runelle
  Copy-Item "$PSScriptRoot/seed.js" seed.js
  Get-FileHash compiler.runelle,seed.js | Format-List
  Assert-Idle
  node --permission --allow-fs-read=. --allow-fs-write=. --v8-pool-size=1 --max-old-space-size=96 seed.js compiler.runelle stage1.bin
  if ($LASTEXITCODE) { throw 'seed failed' }
  & "$PSScriptRoot/runtime/package.ps1" -Blob stage1.bin -Out stage1.exe
  Build-Stage stage1 compiler.runelle stage2
  Build-Stage stage2 compiler.runelle stage3
  Compare-File compiler.runelle "$PSScriptRoot/compiler.runelle"
  foreach ($suffix in 'bin','exe') {
    Compare-File "stage2.$suffix" "stage3.$suffix"
    Get-FileHash "stage2.$suffix","stage3.$suffix" | Format-List
  }

  function Invoke-Cases($manifest) {
    $cases=Get-Content "$PSScriptRoot/fixtures/$manifest.json" -Raw | ConvertFrom-Json
    $i=0
    foreach ($case in $cases) {
      if ($i % 4 -eq 0) { Assert-Idle }
      $i++
      $id="$manifest$i"
      [IO.File]::WriteAllText("$dir/$id.src",$case.source)
      foreach ($stage in 'stage2','stage3') {
        $name="$id-$stage"
        $status=Invoke-Blob $stage "$id.src" "$name.bin"
        if ($case.invalid) {
          if ($status -ne 2 -or (Get-Item "$name.bin").Length) { throw "$name invalid rejection" }
          Write-Host "$name compile=2 empty"
          continue
        }
        if ($status -ne 0) { throw "$name compile=$status" }
        & "$PSScriptRoot/runtime/package.ps1" -Blob "$name.bin" -Out "$name.exe" | Out-Null
        $bytes=[byte[]]@([regex]::Matches($case.input,'..') | ForEach-Object { [Convert]::ToByte($_.Value,16) })
        [IO.File]::WriteAllBytes("$dir/$name.in",$bytes)
        $status=Invoke-Blob $name "$name.in" "$name.out"
        $hex=[BitConverter]::ToString([IO.File]::ReadAllBytes("$dir/$name.out")).Replace('-','').ToLowerInvariant()
        Write-Host "$name compile=0 status=$status hex=$hex"
        $expected=if ($case.status -eq 'nonzero') { 2 } else { $case.status }
        if ($status -ne $expected -or $hex -ne $case.output) { throw "$name mismatch" }
      }
      if (!$case.invalid) {
        Compare-File "$id-stage2.bin" "$id-stage3.bin"
        Compare-File "$id-stage2.exe" "$id-stage3.exe"
      }
    }
  }
  Invoke-Cases cases
  $changed=(Get-Content compiler.runelle -Raw).Replace('put(4,3) emit()', 'put(4,4) emit()')
  [IO.File]::WriteAllText("$dir/changed.src",$changed)
  Build-Stage stage2 changed.src changed
  if ((Get-FileHash changed.bin).Hash -eq (Get-FileHash stage2.bin).Hash) { throw 'unchanged' }
  Build-Stage changed cases13.src mutant
  if ((Invoke-Blob mutant cases13-stage2.in mutant.out) -ne 4 -or
    [BitConverter]::ToString([IO.File]::ReadAllBytes("$dir/mutant.out")) -ne '41') { throw 'mutation' }
  Write-Host 'Mutation exit 4 prefix 41'
} finally { Pop-Location }
