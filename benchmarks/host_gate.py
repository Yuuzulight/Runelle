"""Windows admission and cross-distro lease for offline correctness."""
from contextlib import contextmanager
import ctypes as c
from pathlib import Path
import sys
import time

LOCK = r'Global\RunelleBenchV1'
ACTIVE = Path(r'C:\Users\Public\RunelleBenchV1.active')
BUILDERS = set('cl clang clang-cl clang++ gcc g++ cc1 cc1plus rustc cargo link lld-link ninja msbuild cmake make blood'.split())


def require_idle(marker):
    try:
        marker.lstat()
    except FileNotFoundError:
        return
    raise BlockingIOError('unresolved benchmark child')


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
            if name == LOCK:
                require_idle(ACTIVE)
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


class Rejected(RuntimeError):
    """Only fixed labels and numeric counters may cross the helper boundary."""


def validate(first, last, now, *, parity=False):
    span, age = last[0] - first[0], now - last[0]
    idle, kernel, user = [b-a for a, b in zip(first[1], last[1], strict=True)]
    total_ticks = kernel + user
    valid = min(idle, kernel, user) >= 0 and idle <= kernel and total_ticks > 0

    def reject(reason):
        cpu = f'{100 * (total_ticks - idle) / total_ticks:.6f}' if valid else 'na'
        raise Rejected(f'reason={reason} counters_valid={int(valid)} '
                       f'idle_delta={idle} kernel_delta={kernel} user_delta={user} '
                       f'span_ns={span} age_ns={age} cpu_pct={cpu} limit_pct=25')

    if not 900_000_000 <= span <= 1_500_000_000 or not 0 <= age <= 250_000_000:
        reject('stale_sample')
    for _, _, total, available, load, names in (first, last):
        if parity and available < 8 * 1024**3:
            reject('parity_ram')
        if not 2 * 1024**3 <= available <= total or not 0 <= load < 90 or available * 10 < total:
            reject('ram')
        if not names or names & BUILDERS:
            reject('contention_or_unknown')
    if not valid:
        reject('invalid_counters')
    if 4 * idle <= 3 * total_ticks:
        reject('cpu_threshold')


def guard(*, parity=False):
    before = sample()
    time.sleep(1)
    validate(before, sample(), time.monotonic_ns(), parity=parity)


def serve(marker=ACTIVE, *, parity=False):
    print('locked', flush=True)
    for slot, line in enumerate(sys.stdin, 1):
        if line.strip() != 'check':
            raise RuntimeError('unexpected request')
        try:
            guard(parity=parity)
        except Rejected as error:
            # Avoid a traceback containing the entire encoded -c script.
            print(f'host_gate slot={slot} exit=1 {error}'[:319], file=sys.stderr, flush=True)
            raise SystemExit(1) from None
        # The mutex handles concurrent admission. This marker outlives a
        # dead helper, broken pipe or guest with an unverified child.
        marker.mkdir()
        print('clear', flush=True)
        if sys.stdin.readline() != 'reaped\n':
            raise RuntimeError('missing reap acknowledgement')
        marker.rmdir()
        print('idle', flush=True)


def main():
    with exclusive():
        if sys.argv[1:] == ['serve']:
            serve()
        elif sys.argv[1:] == ['serve-parity']:
            serve(parity=True)
        elif not sys.argv[1:]:
            guard()
            print('clear')
        else:
            raise SystemExit('unsupported mode')


if __name__ == '__main__':
    try:
        main()
    except (Exception, KeyboardInterrupt):
        print('host_gate exit=1 reason=lease_or_protocol_failure', file=sys.stderr, flush=True)
        raise SystemExit(1) from None
