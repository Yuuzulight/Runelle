"""Run in an x64 MSVC developer environment or run the portable receipt test on Linux."""
from hashlib import sha256
from pathlib import Path
import os
import subprocess
import tempfile
import unittest

here = Path(__file__).resolve().parent
repo = here.parents[2]
rmi = here/'async.rmi.txt'
policy = repo/'tools/stage6/async-v1/contract.json'
windows = os.name == 'nt'


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def run(*cmd, error=None):
    p = subprocess.run(cmd, cwd=work, capture_output=True, timeout=45)
    if error is None:
        check(p.returncode == 0, (cmd, p.returncode, p.stdout, p.stderr))
    else:
        check(p.returncode == 2 and p.stderr.strip() in ([e.encode() for e in error] if isinstance(error,tuple) else [error.encode()]),
              (cmd, p.returncode, p.stdout, p.stderr))
    return p.stdout.replace(b'\r\n', b'\n')


with tempfile.TemporaryDirectory(dir=Path.cwd(), prefix='stage review ') as tmp:
    work = Path(tmp)
    if windows:
        cl = ['cl.exe','/nologo','/EHsc','/std:c++17','/O2']
        run(*cl,here/'control.cpp','/Fecontrol.exe')
    else:
        run('g++','-std=c++17','-Wall','-Wextra','-Werror',here/'control.cpp','-o','control.exe')
    receipt = run(work/'control.exe',rmi,policy)
    expected = ('review-only win64-coff msft-x64 checked=false\n'
                + sha256(rmi.read_bytes()).hexdigest()+'  async.rmi\n'
                + sha256(policy.read_bytes()).hexdigest()+'  contract.json\n').encode()
    check(receipt == expected+b'PASS four receipt denials\n', receipt)
    print(receipt.decode(), flush=True)
    if not windows:
        print('NTFS cases require Windows')
        raise SystemExit(0)

    run(*cl,here/'native.cpp','/Fenative.exe','/link','advapi32.lib','bcrypt.lib')
    exe = work/'native.exe'
    cases = ('positive','locks','untrusted','tamper','hardlink','junction','preexisting',
                 'late','change','output-link','stage-link','stage-junction','output-junction')

    def exercise(case):
        root = work/case
        run(exe,root,'setup',rmi,policy)
        source = root/'provider/async.rmi'
        output = root/'output/review.txt'
        staged = root/'private/async.rmi'
        mode = case if case in ('locks','late','change') else 'publish'
        denial = 'unsafe store entry'
        if case in ('positive','locks'):
            denial = None
        elif case == 'untrusted':
            run(exe,root,'untrusted')
            denial = ('protected root ACL required', 'private owner ACL required: foreign owner')
        elif case == 'tamper':
            source.write_bytes(b'other')
            denial = 'unexpected interface'
        elif case == 'hardlink':
            os.link(source,root/'alias')
        elif case.endswith('junction'):
            name = {'junction':'provider','stage-junction':'private','output-junction':'output'}[case]
            (root/name).rename(root/'outside')
            run('cmd.exe','/d','/c','mklink','/J',root/name,root/'outside')
        elif case == 'preexisting':
            output.write_bytes(b'winner')
            denial = 'publish refused'
        elif case == 'late':
            denial = 'publish refused'
        elif case == 'change':
            denial = 'source changed'
        elif case in ('stage-link','output-link'):
            sentinel = root/'sentinel'
            sentinel.write_bytes(b'preserved')
            os.link(sentinel,staged if case=='stage-link' else output)
            denial = 'store open failed' if case=='stage-link' else 'publish refused'
        if case == 'locks':
            # Accept only two safe outcomes, with an exact oracle for each.
            result = subprocess.run([exe,root,mode], cwd=work, capture_output=True, timeout=20)
            if (root/'moved').exists():
                denial = 'directory identity changed'
                check(result.returncode==2 and result.stderr.strip()==denial.encode() and
                      not list((root/'moved').iterdir()),result)
            else:
                check(result.returncode==0,result)
        else:
            run(exe,root,mode,error=denial)
        if denial is None:
            check(output.read_bytes()==expected,case)
        elif case in ('late','preexisting'):
            check(output.read_bytes()==b'winner',case)
        elif case=='output-link':
            check(output.read_bytes()==b'preserved' and sentinel.samefile(output),case)
        else:
            check(not output.exists(),case)
        if case == 'stage-link':
            check(staged.read_bytes()==b'preserved' and sentinel.samefile(staged),case)
        else:
            check(not list((root/'private').iterdir()),case)
        print('PASS',case,denial or 'published and verified',flush=True)

    suite = unittest.TestSuite(unittest.FunctionTestCase(lambda c=c: exercise(c), description=c)
                               for c in cases)
    if not unittest.TextTestRunner().run(suite).wasSuccessful():
        raise SystemExit(1)
