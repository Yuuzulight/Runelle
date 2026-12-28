$ErrorActionPreference = 'Stop'
$env:CARGO_NET_OFFLINE = 'true'
$env:RUSTUP_AUTO_INSTALL = '0'
$env:RAYON_NUM_THREADS = '1'
$env:UV_THREADPOOL_SIZE = '1'
$env:NODE_OPTIONS = '--max-old-space-size=96 --v8-pool-size=1 --no-global-search-paths --unhandled-rejections=strict'
Set-Location (Split-Path $PSScriptRoot)
foreach ($file in 'foundation.test.js','contract.test.js','data.test.js','result.test.js','bytes.test.js','collections.test.js','lowering/single.test.js','nested/nested.test.js','int32/int32.test.js','wide/wide.test.js','compiler/verify-input.js','compiler/verify-replay.js','compiler/lifecycle.test.js','compiler/parallel.test.js','compiler/verify-aot.js','compiler/verify-pure.js') {
    $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    $load = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
    if (!$free -or $free -lt 4194304 -or $null -eq $load -or $load -gt 80) { throw 'Resource guard' }
    if ($file -like '*.test.js') {
        node --permission --allow-fs-read=. $file
    } else {
        node $file --wasm
    }
    if ($LASTEXITCODE) { throw "Failed $file" }
}
