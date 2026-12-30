import csv,statistics as st,sys
median=st.median
def group(data,col):
    return {v:[r for r in data if r[col]==v] for v in dict.fromkeys(r[col] for r in data)}
def report(label,rows,col,scale):
    pairs=group(rows,'round')
    def series(mode):
        out=[]
        for rs in pairs.values():
            v={int(r[col])/scale for r in rs if r['mode']==mode}
            assert len(v)==1
            out.append(v.pop())
        return out
    a,b=series('baseline'),series('session')
    def show(s):
        return '%.3f±%.3f'%(median(s),median(abs(t-median(s)) for t in s))
    print(label,show(a),show(b),'%.3f'%median(x/y for x,y in zip(a,b)),sum(x>y for x,y in zip(a,b)))
for path in sys.argv[1:]:
    rows=list(csv.DictReader(open(path)))
    if 'lower_ns' in rows[0]:
        for col in ('lower_ns','verify_encode_ns','whole_ns'):
            print(col,median(sum(int(r[col]) for r in g)/1e6 for g in group(rows,'pass').values()))
        continue
    print(path)
    for n,rs in group(rows,'units').items():
        print(n)
        for shape,g in group(rs,'shape').items():
            assert len(g) in [12,24]
            for i in range(0,len(g),4):
                modes=[r['mode'] for r in g[i:i+4]]
                assert modes[0]!=modes[1] and modes[:2]==modes[2:][::-1]
            report(shape,g,'compile_ns',1e6)
        report('peak MiB',rs,'peak_kib',1024)
        report('wall ms',rs,'worker_ns',1e6)
