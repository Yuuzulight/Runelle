"""Optional offline Mach-O confirmation on Debian x64 with system LLVM."""
from ctypes import CDLL, POINTER, byref, c_char_p, c_int, c_size_t, c_void_p
from pathlib import Path
import subprocess
import sys
import tempfile


def assemble(version, root):
    lib = CDLL(f'/usr/lib/x86_64-linux-gnu/libLLVM-{version}.so')
    ptr, string, integer = c_void_p, c_char_p, c_int

    def api(name, result, *params):
        fn = getattr(lib, 'LLVM' + name)
        fn.restype = result
        fn.argtypes = params
        return fn

    for arch, cpu, names in [('X86', 'x86_64', ['bridge']), ('AArch64', 'arm64', '01234')]:
        for part in ('TargetInfo', 'Target', 'TargetMC', 'AsmParser', 'AsmPrinter'):
            api('Initialize' + arch + part, None)()
        triple = (cpu + '-apple-macosx11.0.0').encode()
        target, error = ptr(), string()
        lookup = api('GetTargetFromTriple', integer, string, POINTER(ptr), POINTER(string))
        if lookup(triple, byref(target), byref(error)):
            raise RuntimeError(error.value)
        create = api('CreateTargetMachine', ptr, ptr, string, string, string, integer, integer, integer)
        machine = create(target, triple, b'generic', b'', 2, 0, 0)
        if not machine:
            raise RuntimeError(triple)
        emit = api('TargetMachineEmitToFile', integer, ptr, ptr, string, integer, POINTER(string))
        try:
            for name in names:
                module = api('ModuleCreateWithName', ptr, string)(b'probe')
                try:
                    api('SetTarget', None, ptr, string)(module, triple)
                    source = (root / (name + '.s')).read_bytes()
                    api('SetModuleInlineAsm2', None, ptr, string, c_size_t)(module, source, len(source))
                    path = bytes(root / f'{name}.{version}.o')
                    if emit(machine, module, path, 1, byref(error)):
                        raise RuntimeError(error.value)
                finally:
                    api('DisposeModule', None, ptr)(module)
        finally:
            api('DisposeTargetMachine', None, ptr)(machine)


if __name__ == '__main__':
    if len(sys.argv) != 1 or sys.platform != 'linux':
        raise SystemExit('Linux x64 fixed fixtures only')
    with tempfile.TemporaryDirectory() as name:
        root = Path(name)
        here = Path(__file__).resolve().parent

        def node(script):
            subprocess.run(['node', '-e', script, name], cwd=here, check=True, timeout=15)

        node("""
const fs = require('node:fs');
const {lowerModulesWithConstants} = require('../../scalar');
const {fromScalarIR} = require('../../../ir/schema');
const {compileTyped} = require('../typed-slots/a64-source');
for (const [i,c] of require('../module-runes-win64/cases').entries()) {
  const mod = fromScalarIR(lowerModulesWithConstants(c.entry,c.libs));
  fs.writeFileSync(process.argv[1]+'/'+i+'.s',compileTyped(mod,'darwin-arm64').assembly);
}
""")
        (root / 'bridge.s').write_bytes((here / 'bridge.s').read_bytes())
        subprocess.run(['/usr/bin/as', '--64', '-o', 'ref.o', 'bridge.s'], cwd=root, check=True, timeout=5)
        subprocess.run(['/usr/bin/objcopy', '-O', 'binary', '-j', '.text', 'ref.o', 'ref.bin'],
                       cwd=root, check=True, timeout=5)
        for version in (17, 19):
            assemble(version, root)
        node("""
const assert = require('node:assert/strict');
const {code} = require('../typed-slots/a64-check');
const read = n => require('node:fs').readFileSync(process.argv[1]+'/'+n);
const bridge = b => b.subarray(b.readUInt32LE(152),b.readUInt32LE(152)+b.readUInt32LE(144));
for (const version of [17,19]) assert.deepEqual(bridge(read('bridge.'+version+'.o')),read('ref.bin'));
for (const i of '01234') {
  const source = read(i+'.s').toString();
  const text = code(read(i+'.17.o'),source);
  assert.deepEqual(text,code(read(i+'.19.o'),source));
  console.log(i,require('node:crypto').createHash('sha256').update(text).digest('hex'));
}
""")
