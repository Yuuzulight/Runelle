"""Run against a trusted Linux x64 install, outside the checkout."""
from pathlib import Path
import resource
import signal
import subprocess
import sys
import tempfile

tests = Path(__file__).resolve().parent
prefix = Path(sys.argv[1]).resolve(strict=True)
cli = prefix / 'bin/runelle2'
lib = prefix / 'stdlib/stage6'


def check(ok, message):
    if not ok:
        raise AssertionError(message)


with tempfile.TemporaryDirectory(prefix='installed io ') as temp:
    root = Path(temp)

    def limit_output():
        # Linux only. Force a partial staging write, then EFBIG on the tail.
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
        resource.setrlimit(resource.RLIMIT_FSIZE, (8, 8))

    def run(*args, cwd=root, limited=False):
        return subprocess.run(args, cwd=cwd, check=True, timeout=30, preexec_fn=limit_output if limited else None,
                              stdout=subprocess.PIPE,
                              env=dict(PATH='/usr/bin:/bin', HOME=temp, TMPDIR=temp,
                                       LC_ALL='C')).stdout

    for module in ['streams', 'capture']:
        interface = module + '.rmi'
        obj = module + '.o'
        client = tests / ('stage6-' + module + '-client.runelle')
        run(cli, 'build', lib / (module + '.runelle'), '--lib', '--emit-rmi', interface, '-o', obj)
        run(cli, 'check', client, '--import-rmi', interface)
        run(cli, 'build', client, '--import-rmi', interface, '--link-obj', obj,
            '-o', module + '-client.o', '--emit-exe', root / module)
    run(root / 'capture', 'parent')
    print('PASS installed capture')
    original = b'color=red\r\n# untouched\x00\xff\n'
    for case in ('normal', 'collision', 'oversize', 'missing', 'short-write'):
        folder = root / case
        folder.mkdir()
        path = folder / 'settings'
        stage = folder / 'settings.new'
        source = original if case != 'oversize' else original.ljust(1048577, b'x')
        if case != 'missing':
            path.write_bytes(source)
        if case == 'collision':
            stage.write_bytes(b'owned elsewhere')
        if case == 'normal':
            with path.open('rb') as before:
                run(root / 'streams', cwd=folder)
                check(before.read() == original, 'original inode modified')
            check(path.read_bytes() == original.replace(b'red', b'indigo'), 'unrelated settings changed')
            check((folder / 'copy').read_bytes() == b'indigo', 'copy mismatch')
        else:
            run(root / 'streams', 'refuse', cwd=folder, limited=case == 'short-write')
            check(not path.exists() if case == 'missing' else path.read_bytes() == source, case)
        check(stage.read_bytes() == b'owned elsewhere' if case == 'collision' else not stage.exists(), case)
        print('PASS installed settings', case)
    run(cli, 'build', tests / 'stage6-native-contract.runelle', '-o', 'native.o',
        '--emit-exe', root / 'native')
    run(root / 'native', 'parent')
    print('PASS installed native ABI, disabled TLS and pair calls')
