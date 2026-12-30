import csv,statistics as st,sys
rows=list(csv.DictReader(open(sys.argv[1])))
names=['Prior','Runelle','C','Rust','CTable','RustTable']
for key in ['mixed','digits','suffix']:
    group=[r for r in rows if r['shape']==key]
    assert len(group) in (36,72) and len(set(r['checksum'] for r in group))==1
    for start in range(0,len(group),12):
        order=[r['name'] for r in group[start:start+12]]
        assert set(order)==set(names) and order[:6]==order[6:][::-1]
    def values(name,col):
        return [float(r[col])/(1e6 if col=='startup_ns' else 1) for r in group if r['name']==name]
    for name in names:
        cells=[]
        for col in ('changing_ns','staged_ns','abi_ns','snapshot_ns','startup_ns'):
            x=values(name,col)
            cells.append('%.3f [%.3f, %.3f]'%(st.median(x),min(x),max(x)))
        print('|',key,'|',name,'|',' | '.join(cells),'|')
        if name!='Runelle':
            for col in ('changing_ns','staged_ns'):
                ratios=[a/b for a,b in zip(values('Runelle',col),values(name,col))]
                print(key,name,col,'paired median candidate/peer %.4f, candidate wins %d/%d'%(
                    st.median(ratios),sum(v<1 for v in ratios),len(ratios)),file=sys.stderr)
