import csv,sys,statistics as st
for path in sys.argv[1:]:
    rows=list(csv.DictReader(open(path)))
    assert len(rows) in (12,24)
    a,b=[],[]
    for i in range(0,len(rows),2):
        first,second=rows[i:i+2]
        assert first['order']==second['order'] and first['round']==second['round']==str(i//2)
        assert set(first['order'].split('-'))=={'media','calendar','mana','aether'}
        if i%4: assert first['mode']==rows[i-1]['mode']
        by={r['mode']:int(r['wall_ns'])/1e6 for r in (first,second)}
        a.append(by['single'])
        b.append(by['batch'])
    def summary(xs):
        m=st.median(xs)
        return f'{m:.3f} ± {st.median(abs(x-m) for x in xs):.3f}'
    print(path,summary(a),summary(b),summary([x/y for x,y in zip(a,b)]),sum(x>y for x,y in zip(a,b)))
