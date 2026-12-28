[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Blob,
    [Parameter(Mandatory)][string]$Out,
    [string]$ToolDir,
    [string]$Kernel32 = $env:RUNELLE_KERNEL32
)
$ErrorActionPreference = 'Stop'
function Find-RuntimeFile([string]$Pattern) {
    $match = Get-ChildItem -Path (Join-Path ${env:ProgramFiles(x86)} $Pattern) -File |
        Sort-Object { [version]($_.FullName -split '\\' | Where-Object { $_ -match '^\d+\.\d+\.\d+(\.\d+)?$' } | Select-Object -Last 1) } |
        Select-Object -Last 1
    if (!$match) { throw "Missing $Pattern" }
    return $match.FullName
}
if (!$ToolDir) {
    $ToolDir = Split-Path (Find-RuntimeFile 'Microsoft Visual Studio\*\BuildTools\VC\Tools\MSVC\*\bin\Hostx64\x64\ml64.exe')
}
if (!$Kernel32) { $Kernel32 = Find-RuntimeFile 'Windows Kits\10\Lib\*\um\x64\kernel32.lib' }
$assembler = (Get-Item -LiteralPath (Join-Path $ToolDir 'ml64.exe')).FullName
$linker = (Get-Item -LiteralPath (Join-Path $ToolDir 'link.exe')).FullName
$library = (Get-Item -LiteralPath $Kernel32).FullName
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Out)
if (Test-Path -LiteralPath $target) { throw 'Output already exists' }
$code = [IO.File]::ReadAllBytes((Get-Item -LiteralPath $Blob).FullName)
if (!$code.Length -or $code.Length -gt ([int]::MaxValue - 82)) { throw 'Invalid blob size' }

# One AMD64 COFF section, no relocations, one external at byte zero.
$object = New-Object byte[] (82 + $code.Length)
function Set-Word16([int]$Offset,[uint16]$Value) {
    [BitConverter]::GetBytes($Value).CopyTo($object,$Offset)
}
function Set-Word32([int]$Offset,[uint32]$Value) {
    [BitConverter]::GetBytes($Value).CopyTo($object,$Offset)
}
$sym = 60 + $code.Length
Set-Word16 0 0x8664
Set-Word16 2 1
Set-Word32 8 $sym
Set-Word32 12 1
[Text.Encoding]::ASCII.GetBytes('.text').CopyTo($object,20)
Set-Word32 36 $code.Length
Set-Word32 40 60
Set-Word32 56 0x60500020
$code.CopyTo($object,60)
[Text.Encoding]::ASCII.GetBytes('blobcode').CopyTo($object,$sym)
Set-Word16 ($sym+12) 1
Set-Word16 ($sym+14) 0x20
$object[$sym+16] = 2
Set-Word32 ($sym+18) 4

$dir = Join-Path ([IO.Path]::GetDirectoryName($target)) ('runelle-pack-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
try {
    [IO.File]::WriteAllBytes("$dir\blob.obj",$object)
    & $assembler /nologo /c "/Fo$dir\runtime.obj" "$PSScriptRoot\runtime.asm"
    if ($LASTEXITCODE) { throw "ml64 failed $LASTEXITCODE" }
    & $linker /nologo /machine:x64 /nodefaultlib /entry:start /subsystem:console /incremental:no /Brepro /WX "/out:$dir\main.exe" "$dir\runtime.obj" "$dir\blob.obj" $library
    if ($LASTEXITCODE) { throw "link failed $LASTEXITCODE" }
    [IO.File]::Move("$dir\main.exe",$target)
} finally {
    foreach ($name in 'blob.obj','runtime.obj','main.exe') {
        [IO.File]::Delete((Join-Path $dir $name))
    }
    [IO.Directory]::Delete($dir)
}
