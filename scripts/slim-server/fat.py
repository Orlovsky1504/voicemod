import struct,sys,collections,mmap
MAGIC=struct.pack('<I',0xBA55ED50)
def entries(m):
    p=0
    while True:
        p=m.find(MAGIC,p)
        if p<0: return
        ver,hs,size=struct.unpack_from('<HHQ',m,p+4)
        if ver!=1 or hs!=16 or size>len(m)-p-16: p+=4; continue
        q=p+16; end=q+size
        while q+64<=end:
            kind,_,h,sz=struct.unpack_from('<HHIQ',m,q)
            if kind not in(1,2) or h<32 or q+h+sz>end: break
            arch=struct.unpack_from('<I',m,q+28)[0]
            yield p,kind,arch,q+h,sz
            q+=h+sz
        p=end
if __name__=="__main__":
    for f in sys.argv[1:]:
        m=open(f,'rb').read()
        c=collections.Counter()
        for p,k,a,o,s in entries(m): c[('ptx' if k==1 else 'sm',a)]+=s
        print(f.split('/')[-1],len(m)>>20,'MB; fatbin',sum(c.values())>>20,{f'{k}{a}':v>>20 for (k,a),v in sorted(c.items())})
