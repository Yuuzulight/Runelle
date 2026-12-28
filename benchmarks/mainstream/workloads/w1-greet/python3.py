#!/usr/bin/env python3
import sys
import time

MAX_BYTES = 64
MAX_CALLS = 1
ELAPSED_MS = 2000.0


def parse_args(argv):
    mode = "single"
    iters = 1
    case_name = "ok"
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--mode":
            i += 1
            mode = argv[i]
        elif arg == "--iters":
            i += 1
            iters = int(argv[i])
        elif arg == "--case":
            i += 1
            case_name = argv[i]
        else:
            raise ValueError("Unknown argument: " + arg)
        i += 1
    if iters < 1:
        raise ValueError("Invalid --iters")
    return mode, iters, case_name


class HostWorkflow:
    def __init__(self, case_name):
        self.case_name = case_name
        self.host_calls = 0

    def authorize(self, op):
        return self.case_name != "denied" and op == "read"

    def read_note(self):
        self.host_calls += 1
        if self.case_name == "missing":
            return None
        if self.case_name == "limit":
            return "x" * 65
        return "Hello, Runelle!"

    def run(self):
        deadline = time.monotonic() * 1000.0 + ELAPSED_MS
        stats = {"calls": 0, "peak": 0, "charged": 0}
        try:
            if time.monotonic() * 1000.0 >= deadline:
                return None, "Deadline", stats
            if not self.authorize("read"):
                return None, "Denied", stats
            if stats["calls"] + 1 > MAX_CALLS:
                return None, "Limit", stats
            stats["charged"] += MAX_BYTES
            stats["peak"] = max(stats["peak"], stats["charged"])
            stats["calls"] += 1
            text = self.read_note()
            if time.monotonic() * 1000.0 >= deadline:
                return None, "Deadline", stats
            if not self.authorize("read"):
                return None, "Denied", stats
            if text is None:
                return None, "Missing", stats
            if not isinstance(text, str):
                return None, "Protocol", stats
            size = len(text.encode("utf-8"))
            if size > MAX_BYTES:
                return None, "Limit", stats
            stats["charged"] += size - MAX_BYTES
            return text, None, stats
        finally:
            stats["charged"] = 0


def main():
    mode, iters, case_name = parse_args(sys.argv[1:])
    if mode == "single":
        wf = HostWorkflow(case_name)
        value, err, _ = wf.run()
        if err is not None:
            sys.stderr.write(err + "\n")
            return 1
        sys.stdout.write(value + "\n")
        return 0
    if mode == "loop":
        wf = HostWorkflow("ok")
        last = ""
        for _ in range(iters):
            value, err, stats = wf.run()
            if err is not None:
                sys.stderr.write(err + "\n")
                return 1
            if stats["charged"] != 0 or stats["calls"] != 1:
                raise RuntimeError("Unexpected stats in loop")
            last = value
        if wf.host_calls != iters:
            raise RuntimeError("Host callback mismatch")
        sys.stdout.write(last + "\n")
        return 0
    raise ValueError("Unknown mode: " + mode)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.stderr.write(str(exc) + "\n")
        sys.exit(1)
