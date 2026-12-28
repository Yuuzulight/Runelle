#!/usr/bin/env python3
import os
import stat
import sys

MAX_BYTES = 256


def read_bounded(file_path):
    st = os.stat(file_path)
    if not stat.S_ISREG(st.st_mode):
        raise RuntimeError("File")
    with open(file_path, "rb") as fh:
        data = fh.read(MAX_BYTES + 1)
    if len(data) > MAX_BYTES:
        raise RuntimeError("InputLimit")
    return data


def scan(data):
    digits = 0
    digit_sum = 0
    for b in data:
        if 48 <= b <= 57:
            digits += 1
            digit_sum += b - 48
    return f"bytes={len(data)} digits={digits} digitSum={digit_sum}"


def parse_args(argv):
    input_path = None
    repeat = 1
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--input":
            i += 1
            input_path = argv[i]
        elif arg == "--repeat":
            i += 1
            repeat = int(argv[i])
        else:
            raise ValueError("Unknown argument: " + arg)
        i += 1
    if not input_path:
        raise ValueError("Missing --input FILE")
    if repeat < 1:
        raise ValueError("Invalid --repeat")
    return input_path, repeat


def main():
    input_path, repeat = parse_args(sys.argv[1:])
    data = read_bounded(input_path)
    last = ""
    for _ in range(repeat):
        last = scan(data)
    sys.stdout.write(last + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.stderr.write(str(exc) + "\n")
        sys.exit(1)
