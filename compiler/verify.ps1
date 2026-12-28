$ErrorActionPreference = 'Stop'
$env:CARGO_NET_OFFLINE = 'true'
$env:RUSTUP_AUTO_INSTALL = '0'
$env:RAYON_NUM_THREADS = '1'
$env:UV_THREADPOOL_SIZE = '1'
$env:NODE_OPTIONS = '--max-old-space-size=96 --v8-pool-size=1 --no-global-search-paths --unhandled-rejections=strict'
Set-Location (Split-Path $PSScriptRoot)
foreach ($file in 'foundation.test.js','contract.test.js','data.test.js','bytes.test.js','collections.test.js','iterators.test.js','statistics.test.js','modules.test.js','constants.test.js','strings.test.js','generics.test.js','traits.test.js','stdlib.test.js','pkg.test.js','compiler/verify-input.js','compiler/verify-replay.js','compiler/lifecycle.test.js','compiler/parallel.test.js','compiler/verify-aot.js','compiler/verify-pure.js') {
    $free = (Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory
    $load = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
    if (!$free -or $free -lt 4194304 -or $null -eq $load -or $load -gt 80) { throw 'Resource guard' }
    if ($file -eq 'pkg.test.js') {
        node --permission --allow-fs-read=* --allow-fs-write=* $file
    } elseif ($file -like '*.test.js') {
        node --permission --allow-fs-read=. $file
    } else {
        node $file --wasm
    }
    if ($LASTEXITCODE) { throw "Failed $file" }
}
