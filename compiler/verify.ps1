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
    'foundation.test.js','compiler/lifecycle.test.js','compiler/parallel.test.js','compiler/verify-aot.js','compiler/verify-pure.js'
}
foreach ($file in $files) {
    $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    $load = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
    if (!$free -or $free -lt 4194304 -or $null -eq $load -or $load -gt 80) { throw 'Resource guard' }
    if ($file -like '*.test.js') {
        node --permission --allow-fs-read=. $file
    } else {
        if ($NativeOnly) { node $file } else { node $file --wasm }
    }
    if ($LASTEXITCODE) { throw "Failed $file" }
}
