import csv,statistics as st,sys
from pathlib import Path
m=st.median
for file in sorted(Path(__file__).parent.glob('*.csv')):
    rows=list(csv.DictReader(file.open()))
    rounds=12 if file.stem=='confirm' else 6
    for shape in dict.fromkeys(r['shape'] for r in rows):
        subset=[r for r in rows if r['shape']==shape]
        assert len(subset)==rounds*6 and len({r['checksum'] for r in subset})==1
        for i in range(0,len(subset),36):
            for j in range(6): assert len({subset[k]['name'] for k in range(i+j,i+36,6)})==6
        def data(name,col='ns_per_call'):
            group=[r for r in subset if r['name']==name]
            assert [int(r['round']) for r in group]==list(range(rounds))
            return [float(r[col]) for r in group]
        print(file.stem,shape,subset[0]['checksum'])
        for name in ['Prior','Runelle','C','Rust','CQuotient','RustQuotient']:
            v=data(name)
            print(name,*(round(x,4) for x in [m(v),m([abs(x-m(v)) for x in v]),
                m(data(name,'spawn_ready_exit_ns'))/1e6,m([x/y for x,y in zip(v,data('Runelle'))])]),
                sum(x>y for x,y in zip(v,data('Runelle'))))
