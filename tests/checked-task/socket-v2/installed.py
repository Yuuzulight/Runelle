"""Linux x64 only. Negative sources never reach build, run or observation."""
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

here = Path(__file__).resolve().parent
good = (here/'client.runelle').read_text()
selector = ['--task-profile','checked-task-socket-v2']


def invoke(*args, expected=0):
    p = subprocess.run(args, cwd=root, timeout=10, capture_output=True)
    if p.returncode != expected:
        raise AssertionError((args,p.returncode,p.stderr))
    return p


forward = (here/'forwarding.runelle').read_text()


def chain(n):
    extra = ''
    previous = 'Route'
    for i in range(2,n):
        extra += f'fn Hop{i}(a:Handle)->Handle {{ return {previous}(a) }}\n'
        previous = f'Hop{i}'
    return forward.replace('fn main',extra+'fn main').replace('Route(owner)',previous+'(owner)')


def change(old,new,source=good):
    if source.count(old) != 1:
        raise ValueError(old)
    return source.replace(old,new)


with tempfile.TemporaryDirectory() as td:
    root = Path(td)
    sdk = root/'kit'
    shutil.copytree(Path(sys.argv[1]).resolve(strict=True),sdk)
    cli = sdk/'bin/runelle2'
    profile = sdk/'profiles'/selector[1]
    src = root/'client.runelle'
    clients = [
        (good,0),
        (change('finish,65','finish,66'),23),
        (change('let owner =','cancel(tok) let owner ='),90),
        (change('let status =','cancel(tok) let status ='),255),
        (change('2,2)','2,1)').replace('owner,5000','owner,50'),254),
        (good.replace('advance','resumeStep').replace('finish','retire'),0),
        (forward,0),
        (forward.replace('let owner =','cancel(tok) let owner ='),90),
        (forward.replace('let status =','cancel(tok) let status ='),255),
        (forward.replace('finish,65','finish,66'),23),
        (chain(8),0),
    ]
    join = (here/'join.runelle').read_text()
    expr = 'if cancel_is_cancelled(tok) == 0 { Route(owner) } else { owner }'
    nested = 'if cancel_is_cancelled(tok) == 0 { '+expr+' } else { owner }'
    deep = change(expr, 'if cancel_is_cancelled(tok) == 0 { '+nested+' } else { owner }',join)
    reverse = change('cancel_is_cancelled(tok) == 0','cancel_is_cancelled(tok) == 1',join)
    snapshots = [0]*len(clients)
    for client,expected,reads in [
        (join,0,1), (reverse,0,1), (deep,0,3),
        (change('let owner =','cancel(tok) let owner =',deep),90,1),
        (change('let owner =','cancel(tok) let owner =',reverse),90,1),
        (change('let status =','cancel(tok) let status =',join),255,1),
    ]:
        clients.append((client,expected))
        snapshots.append(reads)
    shutil.copyfile(profile/'rc6-task',root/'compiler')
    (root/'compiler').chmod(0o500)
    for i,(client,expected) in enumerate(clients):
        src.write_text(client)
        invoke(cli,'check',src,*selector)
        invoke(cli,'run',*selector,src,expected=expected)
        exe = root/f'exe{i}'
        invoke(cli,'build',src,*selector,'--emit-exe',exe)
        invoke(exe,expected=expected)
        # Reproduce the entire executable before adding observation wrappers.
        invoke(root/'compiler','--tv2',src,'--import-rmi',profile/'reactor.rmi',
               '--import-rmi',profile/'owned.rmi','-o','client.o')
        link = ['/usr/bin/cc',profile/'runtime.o','client.o',profile/'reactor.o',
                profile/'owned.o',profile/'consume.o','-Wl,--wrap=loop_add_socket_v2,-z,noexecstack',
                '-Wl,--build-id=none']
        invoke(*link,'-o','reference')
        if (root/'reference').read_bytes()!=exe.read_bytes():
            raise AssertionError('link mismatch')
        if snapshots[i]:
            invoke('/usr/bin/objcopy','--redefine-sym','cancel_is_cancelled=observe_snapshot',
                   'client.o','observed.o')
            link[2] = 'observed.o'
        invoke(*link,here/'client-observe.c','-Wl,--wrap=close,--wrap=task_status,--wrap=open_udp_local_v2',
               '-Wl,--wrap=r6_net_rekey_exclusive_v2,--wrap=r6_net_drop_owned_v2','-o','observe')
        p = invoke(root/'observe',expected=expected)
        if p.stdout != f'1 {int(expected!=90)} {snapshots[i]}\n'.encode():
            raise AssertionError((i,p.stdout))
    print('PASS',len(clients),'check/run/build and byte replays, 17 token drops and closes, 13 terminal cleanups')
    changes = [
        ('open_udp_local_v2()', 'scope'),
        ('let owner','let mut owner'),
        ('if u64(owner) == 0','if u64(scope) == 0'),
        ('let idx =','let alias = owner let idx ='),
        ('let idx =','r6_net_close(owner) let idx ='),
        ('65,owner','i64(u64(owner)),owner'),
        ('65,owner','65,scope'),
        ('owner,5000','owner,0'),
        ('owner,5000','owner,60001'),
        ('advance,finish','finish,advance'),
        ('advance,finish','advance,advance'),
        ('if idx < 0','if idx <= 0'),
        ('if idx < 0','if idx < 1'),
        ('if idx < 0 {','if idx < 0 { r6_net_drop_owned_v2(owner)'),
        ('let status =','r6_net_close(owner) let status ='),
        ('let status =','loop_add_socket_v2(scope,advance,finish,0,owner,1) let status ='),
        ('task_wait_owned_v2(f,2,2)','task_poll(f,2,f,2)'),
        ('task_wait_owned_v2(f,2,2)','task_wait_owned_v2(f,1,2)'),
        ('task_wait_owned_v2(f,2,2)','task_wait_owned_v2(f,2,0)'),
        ('task_wait_owned_v2(f,2,2)','task_wait_owned_v2(f,2,4)'),
        ('return 23','return i64(u64(task_socket_v1(f)))'),
        ('task_status(f) == 0 { return 0','task_status(f) == 0 { return task_wait_owned_v2(f,3,1)'),
        ('s6_owned_socket_v2','s6_async_v1'),
    ]
    for old,new in changes:
        src.write_text(change(old,new))
        p = invoke(cli,'check',src,*selector,expected=2)
        if b'checked-task-socket-v2: admission refused' not in p.stderr:
            raise AssertionError(new)
    invalid = [
        ('x:Handle','x:i64'),
        ('x:Handle)->Handle','x:Handle)->i64'),
        ('x:Handle','x:Handle,y:Handle'),
        ('return x','return open_udp_local_v2()'),
        ('return x','return Relay(x)'),
        ('return x','let alias = x return x'),
        ('return x','r6_net_drop_owned_v2(x) return x'),
        ('return Relay(packet)','return Relay(owner)'),
        ('return Relay(packet)','return Route(packet)'),
        ('return Relay(packet)','Relay(packet) return packet'),
        ('return Relay(packet)','return Relay(Relay(packet))'),
        ('fn Route','fn Relay'),
        ('fn Route','fn finish'),
        ('Route(owner)','Route(scope)'),
        ('Route(owner)','Relay(owner)'),
        ('Route(owner)','Route(owner) let alias = Route(owner)'),
        ('let routed = Route(owner)','Route(owner)'),
        ('let routed = Route(owner)','return 90'),
        ('65,routed','65,owner'),
        ('65,routed','i64(u64(owner)),routed'),
        ('if idx < 0 {','if idx < 0 { r6_net_drop_owned_v2(routed)'),
        ('let status =','Route(routed) let status ='),
    ]
    for client in [change(a,b,forward) for a,b in invalid] + [chain(9)]:
        src.write_text(client)
        p = invoke(cli,'check',src,*selector,expected=2)
        if b'checked-task-socket-v2: admission refused' not in p.stderr:
            raise AssertionError(client)
    print('REFUSED',len(invalid)+1,'forwarding violations')
    joins = [
        ('cancel_is_cancelled(tok)','cancel_is_cancelled(owner)'),
        ('cancel_is_cancelled(tok)','cancel(tok)'),
        ('== 0 { Route','== 2 { Route'),
        ('{ Route(owner) }','{ Route(scope) }'),
        ('{ Route(owner) }','{ owner }'),
        ('{ Route(owner) }','{ Route(owner) owner }'),
        ('{ Route(owner) }','{ let alias = owner Route(alias) }'),
        ('else { owner }','else { scope }'),
        ('else { owner }','else { Route(tok) }'),
        ('else { owner }','else { return 90 }'),
        ('else { owner }','else { open_udp_local_v2() }'),
        ('else { owner }','else { r6_net_drop_owned_v2(owner) owner }'),
        ('else { owner }','else { Route(owner) Route(owner) }'),
        ('else { owner }',''),
        ('65,routed','65,owner'),
        ('let idx =','let alias = routed let idx ='),
        ('let status =','Route(owner) let status ='),
        ('let status =','Route(routed) let status ='),
    ]
    for client in [change(a,b,join) for a,b in joins] + [change(expr,nested,deep)]:
        src.write_text(client)
        p = invoke(cli,'check',src,*selector,expected=2)
        if b'checked-task-socket-v2: admission refused' not in p.stderr:
            raise AssertionError(client)
    print('REFUSED',len(joins)+1,'join violations')
    src.write_text(good)
    invoke(cli,'check',src,'--task-profile','checked-task-v1',expected=2)
    invoke(cli,'check',here.parent/'positive.runelle',*selector,expected=2)
    for file in profile.iterdir():
        saved = file.read_bytes()
        file.write_bytes(saved+b' ')
        invoke(cli,'check',src,*selector,expected=1)
        file.write_bytes(saved)
    print('REFUSED',len(changes),'source mutations, 2 profile swaps,',len(list(profile.iterdir())),'file changes')
