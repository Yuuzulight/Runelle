import json
import sys


def run(row, trace):
    fault = row[2]
    def guard():
        if fault == 'expire' and 'c' in trace:
            raise TimeoutError
        if fault == 'deny' or (fault == 'revoke' and 's' in trace):
            raise PermissionError
    guard()
    trace.append('r')
    note = row[0]
    guard()
    if note is None:
        return 'error', 'Missing'
    n = len(note.encode())
    if n > 32:
        return 'error', 'Limit'
    trace.append('s')
    page = row[1]
    guard()
    p = len(page.encode())
    if p > 32:
        return 'error', 'Limit'
    trace.append('c')
    try:
        if fault == 'throw':
            raise RuntimeError('fixture')
        wanted = set(note.split(','))
        hits = [word for word in page.split(',') if word in wanted]
    except RuntimeError:
        return 'error', 'Engine'
    guard()
    answer = ','.join(hits)
    if len(hits) > 3 or n + p + len(answer.encode()) > 80:
        return 'error', 'Limit'
    trace.append('q')
    guard()
    if fault == 'bad-cue':
        return 'error', 'Protocol'
    return 'ok', answer


for row in json.load(sys.stdin.buffer):
    trace = []
    try:
        result = run(row, trace)
    except TimeoutError:
        result = 'error', 'Deadline'
    except PermissionError:
        result = 'error', 'Denied'
    print(json.dumps([*result, ''.join(trace)], ensure_ascii=False, separators=(',', ':')))
