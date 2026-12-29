import glob,os,collections
from fat import entries
from prune import PROFILES,select
for prof,T in PROFILES.items():
    bad=n=0
    for f in glob.glob('x/**/*.dll',recursive=True):
        g=f.replace('x/',prof+'/',1)
        if not os.path.exists(g) or os.path.samefile(f,g): continue
        a=open(f,'rb').read(); b=open(g,'rb').read()
        assert len(a)==len(b)
        fb=collections.defaultdict(list); spans=[]
        for p,k,ar,o,s in entries(a): fb[p].append((k,ar,o,s)); spans.append((o,o+s))
        last=0
        for o,e in spans:
            assert a[last:o]==b[last:o],'changed outside fatbin payload'; last=e
        assert a[last:]==b[last:]
        for es in fb.values():
            keys=[(k,ar) for k,ar,_,_ in es]
            for t in T:
                sel=select(keys,t)
                for k,ar,o,s in es:
                    if (k,ar)==sel: n+=1; bad+=a[o:o+s]!=b[o:o+s]
    print(prof,'selected entries checked',n,'damaged',bad)
