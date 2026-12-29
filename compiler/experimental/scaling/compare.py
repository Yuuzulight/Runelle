"""Paired diagnostic in private compiler copies. No edits to shared x64.js."""
import sys
sys.dont_write_bytecode = True
import hashlib
import json
import random
import shutil
import subprocess
import tempfile
from contextlib import chdir
from pathlib import Path
from sweep import HERE, session, prepare, build
from cases import ROOT, SHAPES

def compiler(label):
    root = Path.cwd()/label
    for name in ['runelle/check.js','runelle/strings.js','runelle/pure.js',
                 'compiler/x64.js','compiler/scalar.js','compiler/experimental/linux-x64.js',
                 'compiler/experimental/scaling/observe.js']:
        dest = root/name
        dest.parent.mkdir(parents=True,exist_ok=True)
        shutil.copyfile(ROOT/name,dest)
    file = root/'compiler/x64.js'
    assert hashlib.sha256(file.read_bytes()).hexdigest() == '52acdc708d420963f3e3008f569e009a85d54df265063e2d0f56c1b2251defd3'
    if label == 'candidate':
        patch = (HERE/'sysv-patterns.patch').read_bytes()
        assert hashlib.sha256(patch).hexdigest() == '6dbee0e768d8cb63a071729bb47fc52599c34e466a920743ddf16e11f86aa491'
        subprocess.run(['git','apply','-'],input=patch,cwd=root,check=True,timeout=10)
        assert hashlib.sha256(file.read_bytes()).hexdigest() == 'e0e85844b8a57e1d0d1f4640b6efb63f2a35464c60ad2e6796ab342e7338b89e'
    return root/'compiler/experimental/scaling/observe.js'


def main():
    if not __debug__ or sys.argv[1:] not in ([], ['--confirm']):
        raise SystemExit('Use python3 compare.py [--confirm]')
    report = {'baseline':{}, 'candidate':{}, 'rounds':[], 'cases':{}}
    rng = random.Random(192 if sys.argv[1:] else 191)
    labels = ['baseline','candidate']
    with tempfile.TemporaryDirectory() as tmp, chdir(tmp):
        scripts = {k:compiler(k) for k in labels}
        with session(report['baseline'],scripts['baseline']) as a, session(report['candidate'],scripts['candidate']) as b:
            children = {'baseline':a,'candidate':b}
            for name in SHAPES:
                for fault in ['Overflow','Limit',None]:
                    info = prepare(name,fault)
                    for k in labels:
                        build('warm',children[k],info,scripts[k])
                    report['cases'][name+(fault or '')] = info
            pairs = [(name,lane) for name in ['sum','wide','dense'] for lane in ['cold','warm']]
            for _ in range(7):
                rng.shuffle(pairs)
                rows = {}
                for name,lane in pairs:
                    info = report['cases'][name]
                    assert prepare(name,None) == {k:v for k,v in info.items() if k!='linkedSHA256'}
                    rng.shuffle(labels)
                    rows[name+'-'+lane] = {k:build(lane,children[k],info,scripts[k]) for k in labels}
                report['rounds'].append(rows)
    print(json.dumps(report,indent=2))


if __name__ == '__main__':
    main()
