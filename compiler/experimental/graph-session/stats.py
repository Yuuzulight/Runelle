import csv,statistics as st,sys
def group(rows,col):
    return {v:[r for r in rows if r[col]==v] for v in dict.fromkeys(r[col] for r in rows)}
def report(label,rows,col,scale):
    vals=[]
    for mode in ['clean','cache']:
        series=[]
        for g in group(rows,'round').values():
            unique={int(r[col])/scale for r in g if r['mode']==mode}
            assert len(unique)==1
            series.append(unique.pop())
        vals.append(series)
    a,b=vals
    def show(xs):
        m=st.median(xs)
        return '%.4f±%.4f'%(m,st.median(abs(t-m) for t in xs))
    print(label,show(a),show(b),'%.3f'%st.median(x/y for x,y in zip(a,b)),sum(x>y for x,y in zip(a,b)))
for path in sys.argv[1:]:
    print(path)
    for n,rows in group(list(csv.DictReader(open(path))),'graphs').items():
        print(n)
        for rev,g in group(rows,'revision').items():
            assert len(g) in (12,24)
            for i in range(0,len(g),4):
                modes=[r['mode'] for r in g[i:i+4]]
                assert modes[0]!=modes[1] and modes[:2]==modes[2:][::-1]
            report(rev,g,'ns',1e6)
        report('peak MiB',rows,'peak_kib',1024)
        report('worker ms',rows,'worker_ns',1e6)
