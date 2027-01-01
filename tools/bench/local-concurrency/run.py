"""Run only the checked-in clients, a trusted installed SDK and local tools."""
import argparse
import asyncio
import hashlib
import itertools
import json
import math
import os
from pathlib import Path
import platform
import random
import statistics
import subprocess
import tempfile
import time

HERE = Path(__file__).resolve().parent
CLIENTS = (1, 2, 4, 8, 16, 32, 64)
DELAYS = (0, 10, 50)
SEED = 85297


def check(ok, msg):
    if not ok:
        raise ValueError(msg)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def checksum(i):
    result = i
    for seq in range(3):
        reply = (i + 64 * seq) ^ 165
        for j in range(64):
            result = (result * 31 + reply + j) % 1000003
    return result


def validate(out, n, cancel):
    fields = list(map(int, out.split()))
    stride = 2 if cancel else 5
    check(len(fields) == 1 + stride * n and fields[0] > 0, 'wrong batch length')
    latency = []
    for i in range(n):
        off = 1 + stride * i
        check(fields[off:off+2] == [i, -1 if cancel else checksum(i)], 'wrong id or checksum')
        times = fields[off+2:off+stride]
        check(all(x > 0 for x in times) and sum(times) <= fields[0], 'wrong timing')
        latency.extend(times)
    return fields[0], latency


def snapshot(pid):
    status = Path(f'/proc/{pid}/status').read_text().splitlines()
    sample = {k: int(v.split()[0]) for k, v in (line.split(':', 1) for line in status)
              if k in ('VmRSS', 'VmHWM', 'Threads')}
    check(len(sample) == 3, 'missing Linux metrics')
    return sample


async def batch(exe, n, delay, cancel=False):
    check(n in CLIENTS and delay in DELAYS and (not cancel or n == 1), 'invalid shape')
    barrier = asyncio.Event()
    spawned = asyncio.Event()
    seen, ended, jobs = set(), set(), []
    metrics = {}
    requests = 0
    extra = []

    async def serve(reader, writer):
        nonlocal requests
        try:
            check(writer.get_extra_info('peername')[0] == '127.0.0.1', 'nonlocal client')
            i = (await reader.readexactly(1))[0]
            check(i < n and i not in seen, 'duplicate or unknown task')
            seen.add(i)
            if len(seen) == n:
                await spawned.wait()
                metrics.update(snapshot(proc.pid))
                metrics['release'] = time.monotonic_ns()
                barrier.set()
            await barrier.wait()
            writer.write(b'\xff')
            await writer.drain()
            if not cancel:
                for seq in range(3):
                    value = (await reader.readexactly(1))[0]
                    check(value == i + 64 * seq, 'out-of-order request')
                    requests += 1
                    if delay:
                        await asyncio.sleep(delay / 1000)
                    writer.write(bytes([value ^ 165]))
                    await writer.drain()
                    metrics['last'] = time.monotonic_ns()
            check(await reader.read(1) == b'', 'extra data')
            ended.add(i)
        finally:
            writer.close()
            await writer.wait_closed()

    def accept(reader, writer):
        if len(jobs) >= n:
            extra.append(True)
            writer.close()
            return
        jobs.append(asyncio.create_task(serve(reader, writer)))

    server = await asyncio.start_server(accept, '127.0.0.1', 0, backlog=80, start_serving=False)
    async with server:
        port = server.sockets[0].getsockname()[1]
        await server.start_serving()
        begin = time.monotonic_ns()
        proc = await asyncio.create_subprocess_exec(exe, str(port), str(n), str(int(cancel)),
                                                     stdout=asyncio.subprocess.PIPE)
        spawned.set()
        try:
            async with asyncio.timeout(6):
                out, _ = await proc.communicate()
                wall = time.monotonic_ns() - begin
                check(proc.returncode == 0, (exe.name, n, delay, cancel, proc.returncode))
                await asyncio.gather(*jobs)
                check(not extra and seen == ended == set(range(n)), 'lost tasks')
                check(requests == (0 if cancel else 3*n), 'wrong count')
                elapsed, times = validate(out, n, cancel)
                released = metrics.pop('release')
                phase = metrics.pop('last', released) - released
                check(cancel or 0 < phase <= elapsed, 'invalid response window')
                return dict(ready=len(seen), closed=len(ended), release_to_send_ns=phase,
                            spawn_to_release_ns=released-begin, peer=exe.name, clients=n, delay_ms=delay, batch_ns=elapsed,
                            wall_ns=wall, requests=requests, latency_ns=times, **metrics)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
            for job in jobs:
                job.cancel()
            await asyncio.gather(*jobs, return_exceptions=True)


def build(tmp, prefix, rustc):
    tools = prefix / 'bin'
    cli = tools / 'runelle2'
    module = prefix / 'stdlib/stage6/thread.runelle'
    env = dict(PATH='/usr/bin:/bin', HOME=str(tmp), TMPDIR=str(tmp), LC_ALL='C')
    meta = {}

    def cmd(*args):
        return subprocess.run(args, cwd=tmp, env=env, capture_output=False,
                              stdout=subprocess.PIPE, text=True, timeout=45, check=True).stdout.strip()

    meta['sdk'] = cmd(cli, '--version')
    meta['files'] = {f.name: digest(f) for f in (cli, tools/'rc6_3', tools/'runtime-stage6-vheap.o',
                                                module, HERE/'client.runelle', HERE/'run.py')}
    clients = [tmp/'runelle-thread']
    start = time.monotonic_ns()
    cmd(cli, 'build', module, '--lib', '--emit-rmi', 'thread.rmi', '-o', 'thread.o')
    src = HERE / 'client.runelle'
    cmd(cli, 'check', src, '--import-rmi', 'thread.rmi')
    cmd(cli, 'build', src, '--import-rmi', 'thread.rmi', '--link-obj', 'thread.o',
        '-o', 'client.o', '--emit-exe', clients[0])
    meta['runelle_build_check_ns'] = time.monotonic_ns() - start
    if rustc:
        clients.append(tmp/'rust-std-thread')
        meta['rustc'] = cmd(rustc, '-Vv')
        meta['files']['threads.rs'] = digest(HERE/'threads.rs')
        start = time.monotonic_ns()
        cmd(rustc, '--edition=2021', '-O', '-C', 'overflow-checks=yes',
            HERE/'threads.rs', '-o', clients[-1])
        meta['rust_build_ns'] = time.monotonic_ns() - start
    for exe in clients:
        meta['files'][exe.name] = digest(exe)
    return clients, meta


def summarize(rows):
    result = []
    for key, group in itertools.groupby(sorted(rows, key=shape), shape):
        trials = list(group)
        times = sorted(t for r in trials for t in r['latency_ns'])
        rates = [r['requests'] * 1e9 / r['batch_ns'] for r in trials]
        result.append(dict(peer=key[0], clients=key[1], delay_ms=key[2], trials=len(trials),
                           phase_rps=statistics.median(r['requests']*1e9/r['release_to_send_ns'] for r in trials),
                           median_rps=statistics.median(rates), rps_range=[min(rates), max(rates)],
                           latency_us=[times[math.ceil(len(times)*q/100)-1]/1000 for q in (50,95,99)],
                           median_rss_kib=statistics.median(r['VmRSS'] for r in trials),
                           threads=sorted({r['Threads'] for r in trials})))
    return result


def shape(row):
    return row['peer'], row['clients'], row['delay_ms']


async def measure(peers, report, out, quick):
    rng = random.Random(SEED)
    cases = list(itertools.product((1,64) if quick else CLIENTS, DELAYS))
    rounds = 2 if quick else 6
    report.update(seed=SEED, rounds=rounds, cancellation=[], rows=[], startup_ns={})
    for peer in peers:
        starts = report['startup_ns'][peer.name] = []
        for _ in range(6):
            start = time.monotonic_ns()
            subprocess.run([peer], timeout=3, check=True)
            starts.append(time.monotonic_ns()-start)
        report['cancellation'].append(await batch(peer, 1, 0, True))
        await batch(peer, 4, 0)  # fresh process, warm file and server caches
    schedule = {}
    for case in cases:
        first = peers[:]
        rng.shuffle(first)
        schedule[case] = [first, first[::-1]] * (rounds//2)
        rng.shuffle(schedule[case])
    for trial in range(rounds):
        rng.shuffle(cases)
        for n, delay in cases:
            for peer in schedule[n,delay][trial]:
                row = await batch(peer, n, delay)
                report['rows'].append(dict(trial=trial, **row))
        print('completed round', trial+1, flush=True)
    report['summary'] = summarize(report['rows'])
    out.write_text(json.dumps(report, separators=(',', ':')) + '\n')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('prefix', type=Path)
    parser.add_argument('out', type=Path)
    parser.add_argument('--rustc', type=Path)
    parser.add_argument('--quick', action='store_true')
    args = parser.parse_args()
    check(not args.out.exists(), 'choose a fresh output')
    with tempfile.TemporaryDirectory(prefix='local-tasks-') as folder:
        peers, report = build(Path(folder), args.prefix.resolve(), args.rustc.resolve() if args.rustc else None)
        report.update(kernel=platform.release(), python=platform.python_version(),
                      affinity=sorted(os.sched_getaffinity(0)),
                      cpu=next(l.split(':',1)[1].strip() for l in Path('/proc/cpuinfo').read_text().splitlines()
                               if l.startswith('model name')))
        asyncio.run(measure(peers, report, args.out, args.quick))


if __name__ == '__main__':
    main()
