"""Windows admission and cross-distro lease for offline correctness."""
from contextlib import contextmanager
import ctypes as c
import sys
import time

LOCK = r'Global\RunelleBenchV1'
BUILDERS = set('cl clang clang-cl clang++ gcc g++ cc1 cc1plus rustc cargo link lld-link ninja msbuild cmake make blood'.split())


@contextmanager
def exclusive(name=LOCK):
    api = c.WinDLL('kernel32', use_last_error=True)
    api.CreateMutexW.restype = c.c_void_p
    c.set_last_error(0)
    handle = api.CreateMutexW(None, True, c.c_wchar_p(name))
    status = c.get_last_error()
    if not handle:
        raise c.WinError(status)
    try:
        if status:
            raise BlockingIOError('host benchmark lease unavailable')
        try:
            yield
        finally:
            if not api.ReleaseMutex(c.c_void_p(handle)):
                raise c.WinError(c.get_last_error())
    finally:
        api.CloseHandle(c.c_void_p(handle))


class Process(c.Structure):
    _fields_ = [('size', c.c_uint32), ('usage', c.c_uint32), ('pid', c.c_uint32),
                ('heap', c.c_size_t), ('fields', c.c_uint32 * 5), ('name', c.c_wchar * 260)]


def processes():
    api = c.WinDLL('kernel32', use_last_error=True)
    api.CreateToolhelp32Snapshot.restype = c.c_void_p
    handle = api.CreateToolhelp32Snapshot(2, 0)
    if handle in (None, c.c_void_p(-1).value):
        raise c.WinError(c.get_last_error())
    snapshot = c.c_void_p(handle)
    try:
        entry = Process()
        entry.size = c.sizeof(entry)
        if not api.Process32FirstW(snapshot, c.byref(entry)):
            raise c.WinError(c.get_last_error())
        names = set()
        while True:
            names.add(entry.name.lower().removesuffix('.exe'))
            if not api.Process32NextW(snapshot, c.byref(entry)):
                if c.get_last_error() != 18:
                    raise c.WinError(c.get_last_error())
                return names
    finally:
        api.CloseHandle(snapshot)


class Memory(c.Structure):
    _fields_ = [('size', c.c_uint32), ('load', c.c_uint32), ('total', c.c_uint64),
                ('available', c.c_uint64), ('other', c.c_uint64 * 5)]


def sample():
    names = processes()
    mem = Memory()
    mem.size = c.sizeof(mem)
    if not c.windll.kernel32.GlobalMemoryStatusEx(c.byref(mem)):
        raise c.WinError()
    values = [c.c_ulonglong() for _ in range(3)]
    if not c.windll.kernel32.GetSystemTimes(*(c.byref(x) for x in values)):
        raise c.WinError()
    return (time.monotonic_ns(), [x.value for x in values],
            mem.total, mem.available, mem.load, names)


def validate(first, last, now):
    if not 900_000_000 <= last[0] - first[0] <= 1_500_000_000 or not 0 <= now-last[0] <= 250_000_000:
        raise RuntimeError('stale host sample')
    for _, _, total, available, load, names in (first, last):
        if not 2 * 1024**3 <= available <= total or not 0 <= load < 90 or available * 10 < total:
            raise RuntimeError('insufficient host RAM')
        if not names or names & BUILDERS:
            raise RuntimeError('unknown or competing host processes')
    idle, kernel, user = [b-a for a, b in zip(first[1], last[1], strict=True)]
    if min(idle, kernel, user) < 0 or idle > kernel or 4 * idle <= 3 * (kernel + user):
        raise RuntimeError('host CPU unavailable or >=25%')


def guard():
    before = sample()
    time.sleep(1)
    validate(before, sample(), time.monotonic_ns())


if __name__ == '__main__':
    with exclusive():
        if sys.argv[1:] == ['serve']:
            print('locked', flush=True)
            for line in sys.stdin:
                if line.strip() != 'check':
                    raise RuntimeError('unexpected request')
                guard()
                print('clear', flush=True)
        elif not sys.argv[1:]:
            guard()
            print('clear')
        else:
            raise SystemExit('unsupported mode')
