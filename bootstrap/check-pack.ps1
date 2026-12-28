param([Parameter(Mandatory)][string]$Packer)
. "$PSScriptRoot/guard.ps1"
$dir=Join-Path $env:TEMP ("pack-test-"+[guid]::NewGuid())
New-Item -Type Directory $dir | Out-Null
Copy-Item -LiteralPath $Packer -Destination "$dir/pack.exe"
Push-Location $dir
try {
  foreach ($n in 0,1,1048572,1048573) {
    Assert-Idle
    $a=New-Object byte[] $n
    if ($n) { $a[0]=195; $a[-1]=255 }
    [IO.File]::WriteAllBytes("$dir/$n.bin",$a)
    $rc=Invoke-Blob pack "$n.bin" "$n.obj"
    $o=[IO.File]::ReadAllBytes("$dir/$n.obj")
    Write-Host "$n status=$rc length=$($o.Length)"
    if (!$n -or $n -gt 1048572) {
      if ($o.Length -or $rc -ne (4+[int]($n -gt 0))) { throw 'rejection' }
      continue
    }
    if ($rc -ne 0 -or $o.Length -ne ($n+82)) { throw 'length' }
    $head=[BitConverter]::ToString($o,0,60).Replace('-','')
    $sym=[BitConverter]::ToString($o,60+$n,22).Replace('-','')
    $size=[BitConverter]::ToString([BitConverter]::GetBytes([int]$n)).Replace('-','')
    $offset=[BitConverter]::ToString([BitConverter]::GetBytes([int]($n+60))).Replace('-','')
    if ($head -ne "6486010000000000$($offset)01000000000000002E746578740000000000000000000000$($size)3C00000000000000000000000000000020005060" -or
        $sym -ne '626C6F62636F64650000000001002000020004000000' -or
        [Convert]::ToBase64String($o,60,$n) -ne [Convert]::ToBase64String($a)) { throw 'object layout' }
  }
} finally { Pop-Location }
