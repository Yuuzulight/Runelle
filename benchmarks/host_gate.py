"""Windows host admission for one WSL correctness arm."""
import ctypes as c
import time


def sample():
    values = [c.c_ulonglong() for _ in range(3)]
    if not c.windll.kernel32.GetSystemTimes(*(c.byref(x) for x in values)):
        raise c.WinError()
    return [x.value for x in values]


def guard():
    before = sample()
    time.sleep(1)
    idle, kernel, user = [b-a for a, b in zip(before, sample())]
    if min(idle, kernel, user) < 0 or idle > kernel or 4 * idle <= 3 * (kernel + user):
        raise RuntimeError('host CPU unavailable or >=25%')


if __name__ == '__main__':
    guard()
    print('clear')
