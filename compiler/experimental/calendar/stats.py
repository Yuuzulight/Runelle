import csv,sys,statistics as st
m=st.median
rows=list(csv.DictReader(open(sys.argv[1])))
for shape in dict.fromkeys(r['shape'] for r in rows):
 group=[r for r in rows if r['shape']==shape]
 assert len(group) in (24,48) and len({r['checksum'] for r in group})==1
 for i in range(0,len(group),8):assert [r['name'] for r in group[i:i+4]]==[r['name'] for r in group[i+4:i+8]][::-1]
 def values(name,col='ns_per_call'):
  return [float(r[col]) for r in group if r['name']==name]
 print(shape,group[0]['checksum'])
 for name in ['Prior','Runelle','C','Rust']:
  ns=values(name)
  print(name,'ns',round(m(ns),4),'MAD',round(m([abs(x-m(ns)) for x in ns]),4),
          'start ms',round(m(values(name,'spawn_ready_exit_ns'))/1e6,4),
          'paired ratio',round(m([a/b for a,b in zip(ns,values('Runelle'))]),4),
          'wins',sum(a>b for a,b in zip(ns,values('Runelle'))))
