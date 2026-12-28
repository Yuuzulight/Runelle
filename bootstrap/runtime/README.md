# Windows x64 bootstrap runtime

Use a trusted position-independent raw code file with its entry at offset
zero. The packager copies it unchanged into one executable, read-only COFF
section, assembles the fixed runtime with ml64 and links kernel32.lib with
MSVC link. No source, compiler state or blob instructions are interpreted.
Use fresh output names in an existing trusted directory. Optional -ToolDir
selects the directory containing ml64.exe and link.exe. Optional -Kernel32
selects the x64 import library. Clear inherited ML, LINK and _LINK_ options.

    powershell.exe -NoProfile -ExecutionPolicy Bypass -File bootstrap\runtime\package.ps1 -Blob stage1.bin -Out stage1.exe
    cmd.exe /d /c ".\stage1.exe < compiler.runelle > stage2.bin"
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File bootstrap\runtime\package.ps1 -Blob stage2.bin -Out stage2.exe
    cmd.exe /d /c ".\stage2.exe < compiler.runelle > stage3.bin"
    fc.exe /b stage2.bin stage3.bin

Stop on any nonzero exit. Discard partial output on error. Use binary file
redirection, never Windows PowerShell text pipelines. Compare raw blobs.
No PE or assembler reproducibility claim. Only run trusted generated code
under the coordinator's serial guards. This is not a sandbox.

The entry is called with R15 pointing at a qword service table. Return
status in EAX with ret. Preserve RBP, R15 and balanced stack. All other
registers are volatile. No caller alignment or shadow space is required.
The synchronous, single-threaded runtime aligns Windows calls internally.

| Offset | Operation | Inputs | EAX |
| --- | --- | --- | --- |
| 0 | read | stdin | 0..255 or -1 at EOF |
| 8 | write | ECX byte 0..255 | 0 |
| 16 | get | ECX index | signed Int32 |
| 24 | put | ECX index, EDX signed Int32 | 0 |
| 32 | abort | ECX exit status | never returns |

Each process starts with 1048576 zeroed Int32 cells indexed 0..1048575.
Invalid bytes or indexes terminate with 2. I/O failures terminate with 3.
Closed input pipes count as EOF. Abort preserves a nonzero status and maps
zero to 1. Compiler diagnostics and arithmetic checks belong to the caller.
The runtime enforces no source grammar, execution fuel or output-size policy.
