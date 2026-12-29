"""Summarize interleaved rounds without pooling campaigns."""
import csv,statistics as stats,sys
for file in sys.argv[1:]:
    print(file)
    rows=list(csv.DictReader(open(file)))
    for group in ('small','middle','large'):
        for mode in ('call','full'):
            def series(impl):
                return [float(r['ns_per_call']) for r in rows if (r['group'],r['mode'],r['implementation'])==(group,mode,impl)]
            base,direct,c,rust=map(series,['runelle','direct','c','rust'])
            assert len(base)==len(direct)==len(c)==len(rust) and len(base) in (7,12)
            delta=[100*(1-y/x) for x,y in zip(base,direct)]
            print(group,mode,*[round(stats.median(s),1) for s in [base,direct,c,rust,delta]],
                  sum(d>0 for d in delta),'wins', [round(d,1) for d in delta])
