"""Optional paired conversion timing from the repository root, with no installed binaries."""
import pathlib
import random
import statistics
import subprocess
import sys
import tempfile

runtime = pathlib.Path('bootstrap/linux/x64/stage6/runtime-stage6-vheap.c')
fixture = pathlib.Path(__file__).with_name('conversion.c').resolve()
base = 'e98869b1a2b1d29daa6fb685ebefdeb685814f08'
rounds = int(sys.argv[1])
if rounds not in (6, 12):
    raise ValueError('expected 6 or 12')
rng = random.Random(381 if rounds == 6 else 382)
results = {'base': [], 'prefix': []}
with tempfile.TemporaryDirectory() as tmp:
    for name in results:
        data = (subprocess.check_output(['git', 'show', f'{base}:{runtime}'])
                if name == 'base' else runtime.read_bytes())
        pathlib.Path(tmp, name + '.c').write_bytes(data)
        subprocess.run(['gcc', '-std=c11', '-O2', '-march=x86-64', '-I.',
                        f'-DRUNTIME="{name}.c"', fixture, '-o', name], cwd=tmp, check=True)
    for i in range(rounds):
        for name in rng.sample(list(results), 2):
            values = list(map(float, subprocess.check_output(['./' + name], cwd=tmp).split()))
            results[name].append(values)
            print(i, name, values)

for xs, ys in zip(zip(*results['base']), zip(*results['prefix'])):
    print('median', statistics.median(xs), statistics.median(ys), sum(y < x for x, y in zip(xs, ys)))
