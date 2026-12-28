#!/usr/bin/env python3
import json
import os
import sys

CASES_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "cases.json")
with open(CASES_PATH, "r", encoding="utf-8") as fh:
    CASES = json.load(fh)

LIVE_LIMIT = 1024
SNAPSHOT_MAX = 256
NOTE_MAX = 256
CALL_LIMIT = 4
TOKEN_LIMIT = 128
ELAPSED_MS = 8000


def parse_args(argv):
    order = "forward"
    iters = 1
    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg == "--order":
            i += 1
            order = argv[i]
        elif arg == "--iters":
            i += 1
            iters = int(argv[i])
        else:
            raise ValueError("Unknown argument: " + arg)
        i += 1
    if order not in ("forward", "reversed", "both"):
        raise ValueError("Invalid --order")
    if iters < 1:
        raise ValueError("Invalid --iters")
    return order, iters


def split_items(text):
    out = set()
    for part in text.split(","):
        trimmed = part.strip()
        if trimmed:
            out.add(trimmed)
    return out


def compute_intersection(left, right):
    a = split_items(left)
    b = split_items(right)
    shared = sorted(a.intersection(b))
    return ",".join(shared)


def run_case(entry):
    logical_now = 0
    allowed = entry["mode"] != "deny_initial"
    cued = False
    stats = {"calls": 0, "peak": 0, "charged": 0}
    deadline = logical_now + ELAPSED_MS

    def check_guards():
        if logical_now >= deadline:
            return "Deadline"
        if not allowed:
            return "Denied"
        return None

    def charge(delta):
        if stats["charged"] + delta > LIVE_LIMIT:
            return "Limit"
        stats["charged"] += delta
        if stats["charged"] > stats["peak"]:
            stats["peak"] = stats["charged"]
        return None

    value = None
    fault = None
    try:
        fault = check_guards()
        if fault is None:
            fault = charge(SNAPSHOT_MAX)
        if fault is None:
            stats["calls"] += 1
            if entry["mode"] == "revoke_midflight":
                allowed = False
            if entry["mode"] == "expire_logical":
                logical_now = 8001
            snapshot = entry["snapshot"]
            fault = check_guards()
        if fault is None:
            if not isinstance(snapshot, str):
                fault = "Protocol"
            else:
                snap_size = len(snapshot.encode("utf-8"))
                if snap_size > SNAPSHOT_MAX:
                    fault = "Limit"
                else:
                    charge(snap_size - SNAPSHOT_MAX)
        if fault is None:
            fault = check_guards() or charge(NOTE_MAX)
        if fault is None:
            stats["calls"] += 1
            prior = entry["note"]
            fault = check_guards()
        if fault is None:
            if prior is None:
                fault = "Missing"
            elif not isinstance(prior, str):
                fault = "Protocol"
            else:
                note_size = len(prior.encode("utf-8"))
                if note_size > NOTE_MAX:
                    fault = "Limit"
                else:
                    charge(note_size - NOTE_MAX)
        if fault is None:
            reserve = LIVE_LIMIT - stats["charged"]
            fault = check_guards() or charge(reserve)
        if fault is None:
            stats["calls"] += 1
            answer_text = compute_intersection(snapshot, prior)
            tokens = 129 if entry["mode"] == "tokens_over" else max(1, len(answer_text))
            fault = check_guards()
        if fault is None:
            if not isinstance(tokens, int) or tokens < 0:
                fault = "Protocol"
            elif tokens > TOKEN_LIMIT:
                fault = "Limit"
            else:
                ans_size = len(answer_text.encode("utf-8"))
                if ans_size > reserve:
                    fault = "Limit"
                else:
                    charge(ans_size - reserve)
                    charge(-snap_size)
                    charge(-note_size)
        if fault is None:
            fault = check_guards()
        if fault is None:
            if stats["calls"] + 1 > CALL_LIMIT:
                fault = "Limit"
            else:
                stats["calls"] += 1
                cued = True
                fault = check_guards()
                if fault is None:
                    value = answer_text
    finally:
        stats["charged"] = 0

    exp = entry["expected"]
    if stats["calls"] != exp["calls"] or cued != exp["cued"] or stats["charged"] != 0:
        raise RuntimeError(
            f"Accounting mismatch on {entry['id']}: calls={stats['calls']} cued={cued}"
        )
    if exp["status"] == "ok":
        if fault is not None or value != exp["value"]:
            raise RuntimeError(f"Value mismatch on {entry['id']}: got {fault or value}")
        return f"{entry['id']}:ok:{value}"
    if fault != exp["code"]:
        raise RuntimeError(f"Fault mismatch on {entry['id']}: got {fault or value}")
    return f"{entry['id']}:fault:{fault}"


def main():
    order, iters = parse_args(sys.argv[1:])
    passes = ["forward", "reversed"] if order == "both" else [order]
    last_lines = []
    for _ in range(iters):
        last_lines = []
        for p in passes:
            ordered = list(reversed(CASES)) if p == "reversed" else CASES
            for entry in ordered:
                last_lines.append(f"{p}:{run_case(entry)}")
    sys.stdout.write("\n".join(last_lines) + "\n")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        sys.stderr.write(str(exc) + "\n")
        sys.exit(1)
