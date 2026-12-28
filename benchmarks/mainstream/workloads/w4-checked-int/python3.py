#!/usr/bin/env python3
import sys

INT32_MIN = -2147483648
INT32_MAX = 2147483647


def checked(v):
    if v < INT32_MIN or v > INT32_MAX:
        raise OverflowError("Overflow")
    return v


def add(a, b):
    return checked(a + b)


def sub(a, b):
    return checked(a - b)


def mul(a, b):
    return checked(a * b)


def div(a, b):
    if b == 0:
        raise ZeroDivisionError("Division")
    if a == INT32_MIN and b == -1:
        raise OverflowError("Overflow")
    q = abs(a) // abs(b)
    if (a < 0) ^ (b < 0):
        q = -q
    return checked(q)


def mix(acc, i):
    if sub(i, mul(div(i, 2), 2)) == 0:
        return add(sub(acc, div(sub(0, add(i, 7)), 2)), mul(sub(i, 200), 3))
    if i < 200:
        return sub(add(acc, div(add(i, 11), 3)), sub(i, 100))
    return add(sub(acc, div(add(i, 5), 3)), sub(i, 150))


def boundary(v):
    return add(v, add(div(sub(INT32_MIN, 0), 2), sub(add(INT32_MAX, 0), 1073741823)))


def run_case(case_name, iters):
    if case_name == "valid":
        acc = 17
        for i in range(iters):
            acc = mix(acc, i)
        return boundary(acc)
    if case_name == "boundary_min":
        return sub(INT32_MIN, 0)
    if case_name == "boundary_max":
        return add(INT32_MAX, 0)
    if case_name == "overflow_add":
        return add(INT32_MAX, 1)
    if case_name == "overflow_sub":
        return sub(INT32_MIN, 1)
    if case_name == "overflow_mul":
        return mul(65536, 65536)
    if case_name == "overflow_div_min":
        return div(INT32_MIN, -1)
    if case_name == "div_zero":
        return div(1, 0)
    raise ValueError("Unknown case: " + case_name)


def parse_args(argv):
    case_name = "valid"
    iters = 350
    repeat = 1
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--case":
            i += 1
            case_name = argv[i]
        elif arg == "--iters":
            i += 1
            iters = int(argv[i])
        elif arg == "--repeat":
            i += 1
            repeat = int(argv[i])
        else:
            raise ValueError("Unknown argument: " + arg)
        i += 1
    if iters < 0:
        raise ValueError("Invalid --iters")
    if repeat < 1:
        raise ValueError("Invalid --repeat")
    return case_name, iters, repeat


def main():
    case_name, iters, repeat = parse_args(sys.argv[1:])
    last = 0
    for _ in range(repeat):
        last = run_case(case_name, iters)
    sys.stdout.write(f"{last}\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.stderr.write(str(exc) + "\n")
        sys.exit(1)
