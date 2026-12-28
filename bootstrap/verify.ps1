param([Alias('PriorCompiler')][string]$Prior,[switch]$BuildOnly,
      [string]$NativeDir,[string]$Linker,[string]$Library)
if ($BuildOnly -and !$Prior) { throw 'BuildOnly requires a prior native compiler' }
. "$PSScriptRoot/guard.ps1"
function Publish-Blob($name) {
  if (!$NativeDir) {
    & "$PSScriptRoot/runtime/package.ps1" -Blob "$name.bin" -Out "$name.exe"
    return
  }
  if ((Invoke-Blob pack "$name.bin" "$name.obj") -ne 0) { throw 'pack failed' }
  & $Linker /nologo /machine:x64 /nodefaultlib /entry:start /subsystem:console /incremental:no /Brepro /WX "/out:$name.exe" runtime.obj "$name.obj" $Library
  if ($LASTEXITCODE) { throw 'link failed' }
}
function Build-Stage($compiler,$file,$name) {
  Assert-Idle
  $status=Invoke-Blob $compiler $file "$name.bin"
  Write-Host "$compiler $file -> $name status=$status"
  if ($status -ne 0) { throw "$compiler rejected $file with $status" }
  Publish-Blob $name
}
function Compare-File($a,$b) {
  if ((Get-FileHash $a).Hash -ne (Get-FileHash $b).Hash) { throw "$a differs from $b" }
}
$dir=Join-Path $env:TEMP ("runelle-" + [guid]::NewGuid())
New-Item -Type Directory -Path $dir | Out-Null
Write-Host $dir
if ($Prior) { $Prior=(Get-Item -LiteralPath $Prior).FullName }
if ($NativeDir) {
  if (!$Prior) { throw 'Native replay requires Prior' }
  $Linker=(Get-Item -LiteralPath $Linker).FullName
  $Library=(Get-Item -LiteralPath $Library).FullName
  Copy-Item "$NativeDir/pack3.exe" "$dir/pack.exe"
  Copy-Item "$NativeDir/runtime.obj" $dir
}
Start-Transcript -Path "$dir/replay.log" -NoClobber | Out-Null
Push-Location $dir
try {
  Copy-Item "$PSScriptRoot/compiler.runelle" compiler.runelle
  if ($Prior) {
    Copy-Item $Prior stage1.exe
    Get-FileHash compiler.runelle,stage1.exe | Format-List
  } else {
  Copy-Item "$PSScriptRoot/seed.js" seed.js
  Get-FileHash compiler.runelle,seed.js | Format-List
  Assert-Idle
  node --permission --allow-fs-read=. --allow-fs-write=. --v8-pool-size=1 --max-old-space-size=96 seed.js compiler.runelle stage1.bin
  if ($LASTEXITCODE) { throw 'seed failed' }
  & "$PSScriptRoot/runtime/package.ps1" -Blob stage1.bin -Out stage1.exe
  }
  Build-Stage stage1 compiler.runelle stage2
  Build-Stage stage2 compiler.runelle stage3
  Compare-File compiler.runelle "$PSScriptRoot/compiler.runelle"
  foreach ($suffix in 'bin','exe') {
    Compare-File "stage2.$suffix" "stage3.$suffix"
    Get-FileHash "stage2.$suffix","stage3.$suffix" | Format-List
  }

  if ($NativeDir) {
    Compare-File stage2.obj stage3.obj
    Write-Host "Tool link.exe $((Get-Item $Linker).VersionInfo.FileVersion)"
    foreach ($f in $Linker,$Library,'pack.exe','runtime.obj','stage2.obj','stage3.obj') {
      Write-Host "Artifact $(Split-Path $f -Leaf) $((Get-FileHash $f).Hash)"
    }
  }
  foreach ($f in 'compiler.runelle','stage1.exe','stage2.bin','stage2.exe','stage3.bin','stage3.exe') {
    Write-Host "Artifact $f $((Get-FileHash $f).Hash)"
  }
  & "$PSScriptRoot/check-r14.ps1" -Directory $dir
  if ($BuildOnly) { Write-Host 'Complete build only'; return }
  function Invoke-Cases($manifest) {
    if ($manifest -eq 'overlap') {
      $pairIds=@{}
      # Keep the original matrix pinned to its historical grammar.
      $base="$PSScriptRoot/fixtures/overlap"
      $matrix=Get-Content "$base/matrix.json" -Raw | ConvertFrom-Json
      if ($matrix.Count -ne 39) { throw 'unexpected overlap matrix' }
      $cases=foreach ($row in $matrix) {
        $case=@{path=$row.path;input='';output=''}
        switch ($row.path) {
          'native/byte.runelle' { $case.status=0; $case.output='2a' }
          'native/value.runelle' { $case.status=42 }
          'native/typed.runelle' { $case.status=$row.targetValue }
          'pure/system/value.runelle' { $case.status=$row.targetValue }
          'pure/system/typed.runelle' { $case.status=$row.targetValue }
          'pure/system/swapped.runelle' { $case.status=$row.targetValue }
          'pure/system/nested.runelle' { $case.status=$row.targetValue }
          'pure/system/point.runelle' { $case.status=$row.targetValue }
          'pure/system/changed.runelle' { $case.status=$row.targetValue }
          'extension/system/local.runelle' { $case.status=$row.targetValue }
          'pure/classic/value.runelle' { $case.status=$row.targetValue }
          'pure/classic/typed.runelle' { $case.status=$row.targetValue }
          'pure/classic/swapped.runelle' { $case.status=$row.targetValue }
          'pure/classic/nested.runelle' { $case.status=$row.targetValue }
          default { $case.invalid=$true }
        }
        $case
      }
    } else {
      $file=if ($manifest -eq 'combined') { 'combined/combined' } else { $manifest }
      $cases=Get-Content "$PSScriptRoot/fixtures/$file.json" -Raw | ConvertFrom-Json
    }
    $i=0
    foreach ($case in $cases) {
      if ($i % 4 -eq 0) { Assert-Idle }
      $i++
      $id="$manifest$i"
      # Keep the original comparison fixture as the pre-fix observation.
      if ($id -eq "combined5") { $case=[pscustomobject]@{source=$case.source;invalid=$true} }
      if ($manifest -eq 'overlap') {
        $pairIds[$case.path]=$id
        Copy-Item -LiteralPath "$base/$($case.path)" -Destination "$dir/$id.src"
        Write-Host "$id source=$($case.path)"
      } else {
        [IO.File]::WriteAllText("$dir/$id.src",$case.source)
      }
      foreach ($stage in 'stage2','stage3') {
        $name="$id-$stage"
        $status=Invoke-Blob $stage "$id.src" "$name.bin"
        if ($case.invalid) {
          if ($status -ne 2 -or (Get-Item "$name.bin").Length) { throw "$name invalid rejection" }
          Write-Host "$name compile=2 empty"
          continue
        }
        if ($status -ne 0) { throw "$name compile=$status" }
        Publish-Blob $name | Out-Null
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
    if ($manifest -eq 'overlap') {
      foreach ($stem in 'value','typed','swapped','nested') {
        $sys=$pairIds["pure/system/$stem.runelle"]
        $classic=$pairIds["pure/classic/$stem.runelle"]
        foreach ($stage in 'stage2','stage3') {
          foreach ($ext in 'bin','obj','exe') {
            if ($ext -eq 'obj' -and !$NativeDir) { continue }
            Compare-File "$sys-$stage.$ext" "$classic-$stage.$ext"
          }
          Write-Host "Pair $stem $stage matched"
        }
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

  Invoke-Cases strict
  Copy-Item "$PSScriptRoot/fixtures/failed-read.runelle" failed.src
  foreach ($stage in 'stage2','stage3') {
    Build-Stage $stage failed.src "io-$stage"
    $status=Invoke-Blob "io-$stage" badhandle "io-$stage.out"
    $hex=[BitConverter]::ToString([IO.File]::ReadAllBytes("$dir/io-$stage.out"))
    Write-Host "$stage failed read $status $hex"
    if ($status -ne 3 -or $hex -ne '41') { throw 'failed read' }
  }
  Compare-File io-stage2.bin io-stage3.bin
  Compare-File io-stage2.exe io-stage3.exe
  Invoke-Cases params
  Invoke-Cases roots
  Invoke-Cases forms
  Invoke-Cases halves
  Invoke-Cases locals
  Invoke-Cases combined
  Invoke-Cases results
  Invoke-Cases classic
  Invoke-Cases gates
  Invoke-Cases depth
  Invoke-Cases loops
  & "$PSScriptRoot/check-r14.ps1" -Directory $dir -Limited
  Invoke-Cases frames
  Invoke-Cases pressure
  Invoke-Cases overlap
  foreach ($f in 'changed.src','changed.bin','changed.exe','mutant.bin','mutant.exe') {
    Write-Host "Artifact $f $((Get-FileHash $f).Hash)"
  }
  Write-Host 'Complete full replay'
} finally { Pop-Location; Stop-Transcript | Out-Null
  Get-Content "$dir/replay.log" | Where-Object { $_ -match '^(loops[0-9]+-|halves[0-9]+-|R14 |pressure[0-9]+-|depth[0-9]+-|frames[0-9]+-|Pair |gates[0-9]+-|results[0-9]+-|classic[0-9]+-|overlap[0-9]+|params[0-9]+-|forms[0-9]+-|combined[0-9]+-|locals[0-9]+-|roots[0-9]+-|cases[0-9]+-|strict[0-9]+-|stage[123] |Artifact |Tool |Complete |Mutation |changed |Hash +:)' } | Set-Content "$dir/status.log" -Encoding ascii
}
