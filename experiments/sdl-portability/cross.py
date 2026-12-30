"""Freestanding C11 header checks, with no object generation or linking."""
import ctypes as c
from pathlib import Path

here = Path(__file__).resolve().parent
headers = here.parent / 'sdl2-2.32.4/include'
lib = c.CDLL('/usr/lib/x86_64-linux-gnu/libclang-19.so.19')
ptr, string, uint = c.c_void_p, c.c_char_p, c.c_uint

class CXString(c.Structure):
    _fields_ = [('data', ptr), ('flags', uint)]

def bind(name, result, *args):
    fn = getattr(lib, 'clang_' + name)
    fn.restype, fn.argtypes = result, args
    return fn

create = bind('createIndex', ptr, c.c_int, c.c_int)
parse = bind('parseTranslationUnit', ptr, ptr, string, c.POINTER(string), c.c_int, ptr, uint, uint)
count = bind('getNumDiagnostics', uint, ptr)
diagnostic = bind('getDiagnostic', ptr, ptr, uint)
format_diag = bind('formatDiagnostic', CXString, ptr, uint)
cstring = bind('getCString', string, CXString)
free_string = bind('disposeString', None, CXString)
free_diag = bind('disposeDiagnostic', None, ptr)
free_unit = bind('disposeTranslationUnit', None, ptr)
free_index = bind('disposeIndex', None, ptr)

def diagnostics(args):
    argv = (string * len(args))(*(a.encode() for a in args))
    index = create(0, 0)
    unit = parse(index, bytes(here / 'abi.c'), argv, len(args), None, 0, 0)
    if not unit:
        free_index(index)
        raise RuntimeError('libclang parse failed')
    messages = []
    try:
        for i in range(count(unit)):
            item = diagnostic(unit, i)
            text = format_diag(item, 3)
            messages.append(cstring(text).decode())
            free_string(text)
            free_diag(item)
    finally:
        free_unit(unit)
        free_index(index)
    return messages

common = ['-std=c11', '-ffreestanding', '-nostdinc', '-Werror',
          '-isystem', '/usr/lib/gcc/x86_64-linux-gnu/14/include',
          '-DSDL_thread_h_', '-DSDL_cpuinfo_h_', '-include', str(headers / 'SDL_config_minimal.h')]
for target in ['x86_64-w64-windows-gnu', 'x86_64-apple-macos11', 'arm64-apple-macos11']:
    platform = ['-DEXPECT_WINDOWS'] if 'windows' in target else ['-U__APPLE__', '-D__MACOSX__', '-DEXPECT_DARWIN']
    base = ['-target', target, *common, *platform]
    base.append('-DEXPECT_ARM64' if target.startswith('arm64') else '-DEXPECT_X64')
    messages = diagnostics(base)
    if messages:
        raise SystemExit(target + '\n' + '\n'.join(messages))
    for flag, marker in [('BAD_LAYOUT', 'offsetof(SDL_AudioSpec, size) == 8'),
                         ('BAD_SIGNATURE', 'SDL_GetVersion')]:
        failures = diagnostics(base + ['-D' + flag])
        if (len(failures) != 1 or 'static assertion failed' not in failures[0]
                or marker not in failures[0]):
            raise SystemExit(f'{target} failed negative control {flag}: {failures}')
    print(target, 'header checks passed, both negative controls rejected')
