import csv, statistics as st, sys
rows=list(csv.DictReader(open(sys.argv[1])))
for key in ('mixed','digits','suffix'):
    group=[r for r in rows if r['shape']==key]
    assert len(group) in (18,36) and len(set(r['checksum'] for r in group))==1
    for start in range(0,len(group),18):
        orders=set()
        for j in range(start,start+18,3):
            batch=group[j:j+3]
            assert all(int(r['round'])==j//3 for r in batch)
            order=tuple(r['name'] for r in batch)
            assert set(order)=={'Runelle','C','Rust'}
            orders.add(order)
        assert len(orders)==6
    def values(name,col):
        return [float(r[col])/(1e6 if col=='startup_ns' else 1) for r in group if r['name']==name]
    for name in ('Runelle','C','Rust'):
        cells=[]
        for col in ('changing_ns','staged_ns','abi_ns','snapshot_ns','startup_ns'):
            x=values(name,col)
            cells.append('%.3f [%.3f, %.3f]'%(st.median(x),min(x),max(x)))
        print('|',key,'|',name,'|',' | '.join(cells),'|')
        if name!='Runelle':
            for col in ('changing_ns','staged_ns'):
                ratios=[a/b for a,b in zip(values('Runelle',col),values(name,col))]
                print(key,name,col,'paired median Runelle/peer %.3f, peer wins %d/%d'%(
                    st.median(ratios),sum(v>1 for v in ratios),len(ratios)),file=sys.stderr)
