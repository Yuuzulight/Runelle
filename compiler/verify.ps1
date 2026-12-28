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
    'bytes.test.js','cli-diagnostics-stdlib.test.js','collections.test.js','compiler/lifecycle.test.js','compiler/opt/opt.test.js','compiler/parallel.test.js','compiler/scalar.test.js','constants.test.js','contract.test.js','data.test.js','decimal.test.js','escaping-enums.test.js','example-backends.test.js','foundation.test.js','generics.test.js','int32/int32.test.js','iterators.test.js','lexer/lexer.test.js','lowering/lowering.test.js','lowering/single.test.js','m1-m2-parity.test.js','modules.test.js','nested/nested.test.js','parser/parser.test.js','pkg.test.js','prelink-validate.test.js','provenance-ledger.test.js','result.test.js','runtime/app/app.test.js','runtime/concurrency/concurrency.test.js','runtime/tensor/tensor.test.js','statistics.test.js','stdlib.test.js','stdlib/stdlib.test.js','strings.test.js','system.test.js','tests/m11-abi.test.js','tests/m8-types.test.js','tests/m9-memory.test.js','tools/diagnostics/diagnostics.test.js','tools/lsp/lsp.test.js','tools/profiler/profiler.test.js','traits.test.js','typed-ir-abi-diff.test.js','verify-corpus.test.js','wide/wide.test.js','compiler/verify-input.js','compiler/verify-replay.js','compiler/verify-aot.js','compiler/verify-pure.js'
}
$unrestrictedTestFiles = @(
    'cli-diagnostics-stdlib.test.js',
    'm1-m2-parity.test.js',
    'prelink-validate.test.js',
    'provenance-ledger.test.js',
    'system.test.js',
    'tests/m11-abi.test.js',
    'tools/lsp/lsp.test.js',
    'verify-corpus.test.js'
)
foreach ($file in $files) {
    $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    $load = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
    if (!$free -or $free -lt 4194304 -or $null -eq $load -or $load -gt 80) {
        # Report only the fixed suite name and the samples that triggered this check.
        $freeKiB = if ($null -eq $free) { 'missing' } else { [uint64]$free }
        $cpuPercent = if ($null -eq $load) { 'missing' } else { [double]$load }
        throw "Resource guard phase=$file freeKiB=$freeKiB minFreeKiB=4194304 cpuPercent=$cpuPercent maxCpuPercent=80"
    }
    if ($unrestrictedTestFiles -contains $file) {
        node --test --test-concurrency=1 $file
    } elseif ($file -eq 'pkg.test.js') {
        node --permission --allow-fs-read=* --allow-fs-write=* $file
    } elseif ($file -like '*.test.js') {
        node --permission --allow-fs-read=. $file
    } else {
        if ($NativeOnly) { node $file } else { node $file --wasm }
    }
    if ($LASTEXITCODE) { throw "Failed $file" }
}
