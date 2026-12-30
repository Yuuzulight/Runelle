import csv,statistics as st,sys
m=st.median
rows=list(csv.DictReader(open(sys.argv[1])))
for key in sorted(set(r['shape'] for r in rows)):
    group=[r for r in rows if r['shape']==key]
    assert len(group) in (24,48) and len({r['checksum'] for r in group})==1
    for j in range(0,len(group),8):
        a=[r['name'] for r in group[j:j+8]]
        assert a[:4]==a[4:][::-1] and len(set(a))==4
    def data(name,col='ns_per_call'):
        return [float(r[col]) for r in group if r['name']==name]
    for name in ('Prior','Runelle','C','Rust'):
        x=data(name)
        paired=[a/b for a,b in zip(x,data('Runelle'))]
        print(key,name,'%.4f MAD %.4f range %.4f..%.4f start ms %.4f ratio %.3f wins %d'%(
            m(x),m([abs(v-m(x)) for v in x]),min(x),max(x),
            m(data(name,'spawn_ready_exit_ns'))/1e6,m(paired),sum(v>1 for v in paired)))
