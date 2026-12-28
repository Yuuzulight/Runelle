# Supply the serial runner's admission check. A rejected check must throw.
param([Parameter(Mandatory)][scriptblock]$Admit)
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path "$PSScriptRoot/../..").Path
$cli = Join-Path $root 'cli.js'
$entry = Join-Path $PSScriptRoot 'digits.runelle'
$ascii = Join-Path $root 'stdlib/ascii.runelle'
$bounds = Join-Path $root 'stdlib/bounds.runelle'
$legacy = Join-Path $root 'examples/modules/main.runelle'
$score = Join-Path $root 'examples/modules/scoring.runelle'
$math = Join-Path $root 'examples/modules/arithmetic.runelle'
$usage = 'Usage: node cli.js run-modules|check-modules ENTRY LIBRARY ... (1-16 libraries)'

function Assert-ModuleCli($status, $expected, [string[]]$arguments) {
    & $Admit
    # Capture both pipes directly, avoiding PowerShell's native error formatting.
    $start = New-Object System.Diagnostics.ProcessStartInfo
    $start.FileName = (Get-Command node -CommandType Application).Source
    $start.WorkingDirectory = $dir.FullName
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.RedirectStandardOutput = $true
    $start.RedirectStandardError = $true
    $argv = @('--permission',"--allow-fs-read=$root",$cli,'run-modules') + $arguments
    # Windows PowerShell lacks ArgumentList. These fixed arguments are file
    # paths or flags, with no embedded quotes or trailing backslashes.
    $start.Arguments = ($argv | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $child = [Diagnostics.Process]::Start($start)
    try {
        $outTask = $child.StandardOutput.ReadToEndAsync()
        $errTask = $child.StandardError.ReadToEndAsync()
        $child.WaitForExit()
        $actual = $child.ExitCode
        $stdout = $outTask.GetAwaiter().GetResult()
        $stderr = $errTask.GetAwaiter().GetResult()
    } finally {
        $child.Dispose()
    }
    $wantOut = if ($status -eq 0) { "$expected`n" } else { '' }
    $wantErr = if ($status -eq 0) { '' } else { "$expected`n" }
    if ($actual -ne $status -or $stdout -cne $wantOut -or $stderr -cne $wantErr) {
        throw "Expected exit $status and $expected, got exit $actual stdout=[$stdout] stderr=[$stderr]"
    }
    Write-Host "$actual $expected"
}

$dir = New-Item -ItemType Directory -Path (Join-Path $root ('stats-' + [guid]::NewGuid()))
$raw = Join-Path $dir.FullName 'raw.bin'
$literal = Join-Path $dir.FullName '--input'
Push-Location -LiteralPath $dir.FullName
try {
    Copy-Item -LiteralPath $score -Destination $literal
    Assert-ModuleCli 0 '41' @($legacy,$score,$math)
    Assert-ModuleCli 0 '41' @($legacy,'./--input',$math)
    Assert-ModuleCli 1 $usage @($entry)
    Assert-ModuleCli 1 'Usage: run-modules ENTRY --input INPUT LIBRARY ...' @($entry,'--input')
    Assert-ModuleCli 1 $usage @($entry,'--input',$raw)
    $prefix = @($entry,'--input',$raw)
    Assert-ModuleCli 1 $usage ($prefix + (@($ascii)*17))
    Assert-ModuleCli 1 'DuplicateModule' ($prefix + (@($ascii)*16))
    Assert-ModuleCli 1 'MissingInput' @($entry,$ascii,$bounds)
    Assert-ModuleCli 1 'MissingModule ascii line 2 bounds.inRange' ($prefix + $ascii)
    Assert-ModuleCli 1 'UnexpectedInput' @($legacy,'--input',$raw,$score,$math)
    $argsWithLibs = $prefix + @($bounds,$ascii)
    [IO.File]::WriteAllBytes($raw,[byte[]]@(255,49,0,57,128))
    Assert-ModuleCli 0 'bytes=5 digits=2 digitSum=10' $argsWithLibs
    # Four characters (U+00E9, 2, U+20AC, 7) occupy seven UTF-8 bytes.
    [IO.File]::WriteAllBytes($raw,[byte[]]@(0xC3,0xA9,0x32,0xE2,0x82,0xAC,0x37))
    Assert-ModuleCli 0 'bytes=7 digits=2 digitSum=9' $argsWithLibs
    [IO.File]::WriteAllBytes($raw,[byte[]](@(57)*256))
    Assert-ModuleCli 0 'bytes=256 digits=256 digitSum=2304' $argsWithLibs
    [IO.File]::WriteAllBytes($raw,[byte[]](@(57)*257))
    Assert-ModuleCli 1 'InputLimit' $argsWithLibs
    Assert-ModuleCli 1 'MissingModule ascii line 2 bounds.inRange' ($prefix + $ascii)
} finally {
    Pop-Location
    foreach ($file in $raw,$literal) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Remove-Item -LiteralPath $dir.FullName
}
