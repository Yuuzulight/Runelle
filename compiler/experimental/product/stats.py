import csv,statistics as st,sys
m=st.median
rows=list(csv.DictReader(open(sys.argv[1])))
assert len(rows) in (36,72)
assert len({r['checksum'] for r in rows})==1
for i in range(0,len(rows),36):
    for j in range(6):assert len({rows[k]['name'] for k in range(i+j,i+36,6)})==6
print('checksum', rows[0]['checksum'])
def values(n,col='ns_per_call'):
    return [float(r[col]) for r in rows if r['name']==n]
for name in ['Prior','Runelle','C','Rust','CQuotient','RustQuotient']:
    ns=values(name)
    print(name,'ns',round(m(ns),4),'MAD',round(m([abs(x-m(ns)) for x in ns]),4),
          'Mcalls/s',round(1000/m(ns),2),'start ms',round(m(values(name,'spawn_ready_exit_ns'))/1e6,4),
          'paired ratio',round(m([a/b for a,b in zip(ns,values('Runelle'))]),4),
          'wins',sum(a>b for a,b in zip(ns,values('Runelle'))))
