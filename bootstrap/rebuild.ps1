param(
  [switch]$TransitionEmitter,
  [Parameter(Mandatory)][string]$Prior,
  [Parameter(Mandatory)][string]$Packer,
  [Parameter(Mandatory)][string]$Runtime,
  [Parameter(Mandatory)][string]$Linker,
  [Parameter(Mandatory)][string]$Library
)
. "$PSScriptRoot/guard.ps1"
$Linker=(Get-Item -LiteralPath $Linker).FullName
$Library=(Get-Item -LiteralPath $Library).FullName
$dir=Join-Path $env:TEMP ("native-" + [guid]::NewGuid())
New-Item -Type Directory $dir | Out-Null
Write-Host $dir
Copy-Item -LiteralPath $Prior -Destination "$dir/prior.exe"
Copy-Item -LiteralPath $Packer -Destination "$dir/pack.exe"
Copy-Item -LiteralPath $Runtime -Destination "$dir/runtime.obj"
Copy-Item "$PSScriptRoot/compiler.runelle","$PSScriptRoot/pack.runelle" $dir
function New-Native($compiler,$packer,$file,$name) {
  Assert-Idle
  if ((Invoke-Blob $compiler $file "$name.bin") -ne 0) { throw 'compile failed' }
  if ((Invoke-Blob $packer "$name.bin" "$name.obj") -ne 0) { throw 'pack failed' }
  & $Linker /nologo /machine:x64 /nodefaultlib /entry:start /subsystem:console /incremental:no /Brepro /WX "/out:$name.exe" runtime.obj "$name.obj" $Library
  if ($LASTEXITCODE) { throw 'link failed' }
  Write-Host "$name compile=0 pack=0 link=0"
}
Push-Location $dir
try {
  Start-Transcript "$dir/native.log" -NoClobber | Out-Null
  foreach ($f in 'prior.exe','pack.exe','runtime.obj','compiler.runelle','pack.runelle',$Linker,$Library) {
    Write-Host (Split-Path $f -Leaf) (Get-FileHash $f).Hash
  }
  if ($TransitionEmitter) {
    New-Native prior pack compiler.runelle transition
    foreach ($ext in 'bin','obj','exe') {
      Write-Host "transition $ext $((Get-FileHash "transition.$ext").Hash)"
    }
    New-Native transition pack compiler.runelle stage2
  } else {
    New-Native prior pack compiler.runelle stage2
  }
  New-Native stage2 pack pack.runelle pack2
  New-Native stage2 pack2 compiler.runelle stage3
  New-Native stage3 pack2 pack.runelle pack3
  foreach ($pair in 'stage','pack') {
    foreach ($ext in 'bin','obj','exe') {
      $hash=(Get-FileHash "$($pair)2.$ext").Hash
      if ($hash -ne (Get-FileHash "$($pair)3.$ext").Hash) { throw "$pair differs" }
      Write-Host "$pair 2=3 $ext $hash"
    }
  }
} finally { Pop-Location; Stop-Transcript | Out-Null }
