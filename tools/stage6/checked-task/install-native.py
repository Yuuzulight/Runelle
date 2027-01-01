"""Opt-in Linux x64 native launcher for the isolated checked compiler review."""
from pathlib import Path
from hashlib import sha256
from tempfile import TemporaryDirectory
import json
import runpy
import subprocess
import sys

here = Path(__file__).resolve().parent


def digest(path):
    return sha256(path.read_bytes()).hexdigest()


def provision(sdk, dest, sockets=False):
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
        profiles = [data]
        if sockets:
            second = runpy.run_path(str(here/'socket_provider.py'))['build'](work,kit,env)
            for key in ('tools','system','driverTemplate','digestHeader','providerReference'):
                second[key] = data[key]
            second['launcher'] = 'native-linux-x64-socket-v2'
            profiles.append(second)
        with (work/'pins.hpp').open('x') as header:
            print('const map<string,Profile> profiles = {',file=header)
            for entry in profiles:
                path = kit/'profiles'/entry['profile']/'contract.json'
                path.write_text(json.dumps(entry, sort_keys=True, separators=(',', ':'))+'\n')
                print('{"'+entry['profile']+'", {"'+digest(path)+'",',file=header)
                for name in ('files','tools','system'):
                    print(json.dumps(sorted(entry[name].items())).replace('[','{').replace(']','}')+',',file=header)
                print('}},',file=header)
                print(entry['profile'],digest(path))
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
    if sys.argv[3:] not in ([], ['--with-socket']):
        raise SystemExit('unknown option')
    provision(Path(sys.argv[1]).resolve(strict=True), Path(sys.argv[2]).absolute(), len(sys.argv)==4)
