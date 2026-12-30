import csv, statistics as st, sys, re
rows=list(csv.DictReader(open(sys.argv[1])))
def group(rs,col):
    return {k:[r for r in rs if r[col]==k] for k in dict.fromkeys(r[col] for r in rs)}
def med(ns):
    m=st.median(ns)
    return f'{m:.3f}±{st.median([abs(x-m) for x in ns]):.3f}'
for k,allrows in group(rows,'kernel').items():
    print(k)
    for name,subset in group(allrows,'name').items():
        byround=group(subset,'round')
        assert len(byround)==6
        def distinct(rs,col):
            assert len({r[col] for r in rs})==1
            return int(rs[0][col])/1e6
        print(name,*[med([distinct(rs,c) for rs in byround.values()]) for c in ['build_ns','link_ns','startup_ns']])
    for s,rs in group(allrows,'shape').items():
        rounds=[[r['name'] for r in sub] for sub in group(rs,'round').values()]
        assert all(a==b[::-1] for a,b in zip(rounds[::2],rounds[1::2]))
        assert len({r['checksum'] for r in rs})==1
        print(s,*(name+' '+med([float(r['ns_call']) for r in sub]) for name,sub in group(rs,'name').items()))
if len(sys.argv)>2:
    parts=re.split(r'^(calendar|mana|aether|media) (Runelle|C|Rust|CFormula|RustFormula) $',open(sys.argv[2]).read(),flags=re.M)
    for k,name,body in zip(parts[1::3],parts[2::3],parts[3::3]):
        lines=[line.split('\t') for line in body.splitlines() if re.match(r'^ +[0-9a-f]+:\t',line)]
        print(k,name,sum(len(line[1].split()) for line in lines),len(lines),
            *[sum(bool(re.search(pattern,line[2])) for line in lines) for pattern in [r'^j(?!mp)',r'^cmov',r'^ret',r'\(%rsp\)',r'idiv']])
