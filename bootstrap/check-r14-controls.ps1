# Mutate only private, inert copies. Never package or run these files.
param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference='Stop'
$work=Join-Path $env:TEMP ("r14-controls-"+[guid]::NewGuid())
New-Item -Type Directory $work | Out-Null
foreach ($stage in 'stage2','stage3') {
  Copy-Item -LiteralPath "$Directory/$stage.bin" -Destination "$work/$stage.bin"
}
& "$PSScriptRoot/check-r14.ps1" -Directory $work 6>$null
foreach ($stage in 'stage2','stage3') {
  $original=[IO.File]::ReadAllBytes("$Directory/$stage.bin")
  $hex=[BitConverter]::ToString($original).Replace('-','')
  $pos=$hex.IndexOf('415641FF5700415E')
  if ($pos -lt 0 -or $pos%2 -or $original[6] -ne 233) { throw 'Unexpected emitter layout' }
  $site=[int]($pos/2)
  foreach ($mode in 'save','restore','bare','target-call','target-pop','outside','truncated','missing') {
    $bytes=$original.Clone()
    $reason='unsupported, truncated or unguarded'
    switch ($mode) {
      save { $bytes[$site+1]=87 }
      restore { $bytes[$site+7]=95 }
      bare { $bytes[$site]=80; $bytes[$site+1]=88 }
      truncated { $bytes=[byte[]]$bytes[0..($site+6)] }
      missing {
        $reason='missing R14 coverage for read'
        $offset=$pos
        while ($offset -ge 0) {
          $bytes[[int]($offset/2)+5]=8
          $offset=$hex.IndexOf('415641FF5700415E',$offset+16)
        }
      }
      default {
        $reason='invalid branch or call target'
        $target=switch ($mode) {
          'target-call' { $site+2 }
          'target-pop' { $site+6 }
          outside { $bytes.Length }
        }
        [BitConverter]::GetBytes([int]($target-11)).CopyTo($bytes,7)
      }
    }
    [IO.File]::WriteAllBytes("$work/$stage.bin",$bytes)
    $failure=''
    try { & "$PSScriptRoot/check-r14.ps1" -Directory $work 6>$null }
    catch { $failure=$_.Exception.Message }
    if (!$failure.StartsWith("$stage $reason")) { throw "$stage $mode unexpected outcome $failure" }
    Write-Host "Control $stage $mode rejected $failure"
  }
  [IO.File]::WriteAllBytes("$work/$stage.bin",$original)
}
Write-Host 'Complete inert controls'
