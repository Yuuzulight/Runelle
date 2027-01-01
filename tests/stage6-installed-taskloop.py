"""Build the opt-in scheduler from installed sources and run local acceptance."""
from pathlib import Path
import subprocess
import sys
import tempfile

prefix = Path(sys.argv[1]).resolve(strict=True)
cli = prefix / 'bin/runelle2'
lib = prefix / 'stdlib/stage6'
client = Path(__file__).resolve().with_name('stage6-taskloop-client.runelle')
with tempfile.TemporaryDirectory(prefix='task loop ') as root:
    def run(*args):
        subprocess.run(args, cwd=root, timeout=30, check=True,
                       env=dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=root, TMPDIR=root))

    imports = []
    links = []
    for module in ('pool', 'reactor', 'taskloop'):
        source = lib / (module + '.runelle')
        deps = imports if module == 'taskloop' else []
        run(cli, 'build', source, '--lib', *deps, '--emit-rmi', module + '.rmi',
            '-o', module + '.o')
        imports.extend(['--import-rmi', module + '.rmi'])
        links.extend(['--link-obj', module + '.o'])
    run(cli, 'check', client, *imports)
    run(cli, 'run', client, *imports, *links)
    run(cli, 'build', client, *imports, *links, '-o', 'client.o', '--emit-exe', 'client')
    for _ in range(5):
        run(Path(root) / 'client')
    print('PASS installed taskloop, run and five native replays')
