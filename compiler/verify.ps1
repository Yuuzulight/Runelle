param([switch]$NativeOnly)
$ErrorActionPreference = 'Stop'
$env:CARGO_NET_OFFLINE = 'true'
$env:RUSTUP_AUTO_INSTALL = '0'
$env:RAYON_NUM_THREADS = '1'
$env:UV_THREADPOOL_SIZE = '1'
$env:NODE_OPTIONS = '--max-old-space-size=96 --v8-pool-size=1 --no-global-search-paths --unhandled-rejections=strict'
Set-Location (Split-Path $PSScriptRoot)
$files = if ($NativeOnly) {
    'compiler/scalar.test.js','compiler/verify-native.js'
} else {
    'foundation.test.js','contract.test.js','data.test.js','result.test.js','bytes.test.js','collections.test.js','iterators.test.js','statistics.test.js','modules.test.js','constants.test.js','strings.test.js','generics.test.js','traits.test.js','lexer/lexer.test.js','parser/parser.test.js','lowering/lowering.test.js','lowering/single.test.js','nested/nested.test.js','int32/int32.test.js','wide/wide.test.js','stdlib/stdlib.test.js','compiler/verify-input.js','compiler/verify-replay.js','compiler/lifecycle.test.js','compiler/parallel.test.js','compiler/verify-aot.js','compiler/verify-pure.js'
}
foreach ($file in $files) {
    $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    $load = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
    if (!$free -or $free -lt 4194304 -or $null -eq $load -or $load -gt 80) {
        # Report only the fixed suite name and the samples that triggered this check.
        $freeKiB = if ($null -eq $free) { 'missing' } else { [uint64]$free }
        $cpuPercent = if ($null -eq $load) { 'missing' } else { [double]$load }
        throw "Resource guard phase=$file freeKiB=$freeKiB minFreeKiB=4194304 cpuPercent=$cpuPercent maxCpuPercent=80"
    }
    if ($file -like '*.test.js') {
        node --permission --allow-fs-read=. $file
    } else {
        if ($NativeOnly) { node $file } else { node $file --wasm }
    }
    if ($LASTEXITCODE) { throw "Failed $file" }
}
