"""Opt-in Linux x64 native launcher for the isolated checked compiler review."""
from pathlib import Path
from hashlib import sha256
from tempfile import TemporaryDirectory
import json
import subprocess
import sys

here = Path(__file__).resolve().parent


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def provision(sdk, dest):
    if dest.exists() or dest.is_symlink() or sdk in dest.parents:
        raise ValueError('new prefix outside provider required')
    with TemporaryDirectory(dir=dest.parent) as folder:
        work = Path(folder)
        kit = work/'image'
        env = dict(PATH='/usr/bin:/bin', LC_ALL='C', HOME=folder, TMPDIR=folder)
        # Generate every binding from the pinned rebuild, never an input manifest.
        subprocess.run([sys.executable, '-I', here/'install.py', sdk, kit],
                       env=env, check=True, timeout=180)
        profile = kit/'profiles/checked-task-v1'
        contract = profile/'contract.json'
        data = json.loads(contract.read_bytes())
        launcher = kit/'bin/runelle2'
        template = here/'native.cpp'
        data['driverTemplate'] = digest(template)
        data['digestHeader'] = digest(here.parent/'native/graph-digest.hpp')
        data['launcher'] = 'native-linux-x64-v1'
        contract.write_text(json.dumps(data, sort_keys=True, separators=(',', ':'))+'\n')
        # No manifest parser on the run path. Generated tables and the exact
        # contract digest are compiled into the trusted review driver.
        with (work/'pins.hpp').open('x') as header:
            print('constexpr auto anchor = "'+digest(contract)+'";', file=header)
            for name in ('files','tools','system'):
                print('const Pins '+name+'Pins = {', file=header)
                for key, value in sorted(data[name].items()):
                    print('{'+json.dumps(key)+','+json.dumps(value)+'},', file=header)
                print('};', file=header)
        subprocess.run(['/usr/bin/c++','-std=c++17','-Os','-Wall','-Wextra','-Werror',
                        '-I',work,template,'-o',work/'native'],cwd=work,env=env,check=True,timeout=60)
        (work/'native').replace(launcher)
        sums = kit/'SHA256SUMS'
        sums.write_text(''.join(f'{digest(p)}  {p.relative_to(kit).as_posix()}\n'
                                for p in sorted(kit.rglob('*')) if p.is_file() and p!=sums))
        print('native contract',digest(contract),'driver',digest(launcher),'kit',digest(sums))
        kit.rename(dest)


if __name__ == '__main__':
    provision(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).absolute())
