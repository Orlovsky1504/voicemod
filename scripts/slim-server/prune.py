import sys,os,glob,collections
from fat import entries
# целевые архитектуры; 999 = будущие карты (RTX 50 и новее), работают через PTX
PROFILES={'uni':[50,52,61,75,86,89,999],'rtx':[75,86,89,999]}
def select(es,t):
    """то, что выбрал бы драйвер CUDA: cubin той же серии с наибольшим minor<=t, иначе старший PTX<=t"""
    c=[a for k,a in es if k==2 and a//10==t//10 and a<=t]
    if c: return (2,max(c))
    p=[a for k,a in es if k==1 and a<=t]
    return (1,max(p)) if p else None
def prune(path,targets):
    b=bytearray(open(path,'rb').read())
    g=collections.defaultdict(list)
    for p,k,a,o,s in entries(bytes(b)): g[p].append((k,a,o,s))
    cut=0
    for es in g.values():
        keys=[(k,a) for k,a,_,_ in es]
        keep={select(keys,t) for t in targets}
        for k,a,o,s in es:
            if (k,a) not in keep: b[o:o+s]=bytes(s); cut+=s
    if cut:
        os.remove(path); open(path,'wb').write(b)
    return cut
if __name__=="__main__":
    root,prof=sys.argv[1],sys.argv[2]
    for f in sorted(glob.glob(root+'/**/*.dll',recursive=True)):
        n=prune(f,PROFILES[prof])
        if n>1<<20: print(f.split('/')[-1],n>>20,'MB обнулено')
