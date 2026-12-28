# Runelle raw x64 to COFF packer

Use pack.runelle with the bootstrap compiler at
49e1bf39285ac67c7dbcd52798b4d26030a05797 or its compatible successor.
The compiler and normal rebuild driver belong to the compiler checkout.
This addition owns only pack.runelle and this document.

## One-time bootstrap

Use a fresh private working directory with trusted tools and fresh outputs.
Commands below are individual cmd.exe commands from that directory. Set
SRC to the integrated checkout's absolute bootstrap directory and K32 to
the absolute Windows SDK x64 kernel32.lib path. Use the MSVC x64 tools
environment. Clear inherited ML, LINK and _LINK_ options. Check each exit
code immediately. Stop on any failure and discard partial outputs. Never
pipe binary output through Windows PowerShell text conversion.

If starting without a compiler, Node and package.ps1 are stage-zero tools.

    node "%SRC%\seed.js" "%SRC%\compiler.runelle" stage1.bin
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SRC%\runtime\package.ps1" -Blob stage1.bin -Out stage1.exe -Kernel32 "%K32%"

With a trusted stage1.exe, build the packer once and keep runtime.obj.

    stage1.exe < "%SRC%\pack.runelle" > pack.bin
    powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%SRC%\runtime\package.ps1" -Blob pack.bin -Out pack.exe -Kernel32 "%K32%"
    ml64.exe /nologo /c /Foruntime.obj "%SRC%\runtime\runtime.asm"

Use runtime source from fcbd53aff8e89a59fe852aa1d908af66ed39c1b0.
Its Git blob is f40f39784007a85dd34cf61720e2044e9df84f8e. Verify with
git hash-object --path=bootstrap/runtime/runtime.asm bootstrap/runtime/runtime.asm
from the integrated repository root. Record the actual tool versions, SDK
library and local artifact hashes. Reassemble on runtime changes. Keep
objects and executables outside version control.

## Normal rebuild

    stage1.exe < "%SRC%\compiler.runelle" > stage2.bin
    pack.exe < stage2.bin > stage2.obj
    link.exe /nologo /machine:x64 /nodefaultlib /entry:start /subsystem:console /incremental:no /Brepro /WX /out:stage2.exe runtime.obj stage2.obj "%K32%"
    stage2.exe < "%SRC%\compiler.runelle" > stage3.bin
    pack.exe < stage3.bin > stage3.obj
    fc.exe /b stage2.bin stage3.bin
    fc.exe /b stage2.obj stage3.obj

The compiler, packer, runtime object, linker and import library suffice.
There is no fallback. Comparing raw bytes checks the compiler fixed point.
Object equality also checks deterministic packaging. PE equality is outside
this claim. To refresh the packer, compile pack.runelle to a fresh blob and
use the current packer and the same link line with fresh artifact names.

## Contract and deferred checks

Input is trusted position-independent AMD64 code entered at byte zero.
The packer never interprets instructions or source. Cells 0 through 3 hold
length, input byte, output index and word scratch. The remaining 1048572
cells each store one byte. Empty input exits 4 and excess input exits 5,
both before output. The compiler reserves 4096 cells before code, so its
1044480-byte capacity fits. Runtime bounds failures exit 2 and I/O failures
exit 3. A write failure may leave partial output. Success returns zero.

For n bytes the object is exactly n + 82 bytes. The 20-byte AMD64 header
has zero timestamp, one section and one symbol at 60 + n. The 40-byte
.text header specifies 0x60500020, raw offset 60 and no relocation or line
entries. The 18-byte external function symbol blobcode has value zero,
section 1, type 0x20, class 2 and no auxiliaries. A little-endian 4 ends
the file as the empty string table. The runtime defines start and calls
EXTERN blobcode:PROC. Its assembler supplies the relative call relocation
and service table references. The linker resolves those and kernel32 imports.
No relocation is generated for the raw code itself.

Pending serial verification by the compiler owner includes binary payloads
with NUL, CR, LF, 0x1a and 0xff, empty and over-capacity rejection, the
exact capacity, dumpbin /headers /symbols /relocations on both objects,
linking, executing and comparing stages. Do not execute arbitrary test bytes.
