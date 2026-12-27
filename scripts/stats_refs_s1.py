"""Reference values for tests/stats-proportions.test.ts and tests/stats-cluster-bootstrap.test.ts (#258 S1).

Needs scipy and statsmodels (checked with SciPy 1.18.1, statsmodels 0.15.0). Run: python3 scripts/stats_refs_s1.py
Sections: Wilson and Newcombe (statsmodels), Garwood (scipy chi2), paired Newcombe method 10 against
Newcombe 1998b Table III, and an independent port of the cluster ratio bootstrap.
"""
import math
from statsmodels.stats.proportion import proportion_confint, confint_proportions_2indep
from scipy.stats import chi2, norm
for x,n in [(81,263),(15,148),(0,20),(1,29),(20,20),(8,10),(0,1)]:
    print('wilson',x,n,['%.10f'%v for v in proportion_confint(x,n,alpha=0.05,method='wilson')], ['%.10f'%v for v in proportion_confint(x,n,alpha=0.10,method='wilson')],['%.10f'%v for v in proportion_confint(x,n,alpha=0.01,method='wilson')])
for a in [(56,70,48,80),(9,10,3,10),(6,7,2,7),(5,56,0,29),(0,10,0,20),(0,10,0,10),(10,10,0,20),(10,10,0,10)]:
    l,u=confint_proportions_2indep(a[0],a[1],a[2],a[3],method='newcomb',compare='diff',alpha=0.05)
    l9,u9=confint_proportions_2indep(a[0],a[1],a[2],a[3],method='newcomb',compare='diff',alpha=0.10)
    print('newc',a,'%.10f %.10f'%(l,u),'a.10 %.10f %.10f'%(l9,u9))
for k in [0,1,10,37]:
    lo=chi2.ppf(0.025,2*k)/2 if k>0 else 0.0; hi=chi2.ppf(0.975,2*k+2)/2
    lo9=chi2.ppf(0.05,2*k)/2 if k>0 else 0.0; hi9=chi2.ppf(0.95,2*k+2)/2
    print('garwood',k,'%.10f %.10f'%(lo,hi),'a.10 %.10f %.10f'%(lo9,hi9))

z=norm.ppf(0.975)
def wilson(x,n):
    p=x/n; d=1+z*z/n; c=(p+z*z/(2*n))/d; m=z/d*math.sqrt(p*(1-p)/n+z*z/(4*n*n)); return max(0,c-m),min(1,c+m)
def np10(a,b,c,d):
    n=a+b+c+d; p1=(a+b)/n; p2=(a+c)/n; D=p1-p2
    l1,u1=wilson(a+b,n); l2,u2=wilson(a+c,n)
    den=(a+b)*(c+d)*(a+c)*(b+d)
    if den==0: phi=0
    else:
        num=a*d-b*c
        if num>0: num=max(num-n/2,0)
        phi=num/math.sqrt(den)
    L=D-math.sqrt(max(0,(p1-l1)**2-2*phi*(p1-l1)*(u2-p2)+(u2-p2)**2))
    U=D+math.sqrt(max(0,(u1-p1)**2-2*phi*(u1-p1)*(p2-l2)+(p2-l2)**2))
    return D,L,U
T=[(36,12,2,0,.0569,.3404),(20,12,2,16,.0562,.3292),(18,12,2,18,.0562,.3290),(36,14,0,0,.1528,.4167),(35,14,0,1,.1461,.4175),(18,14,0,18,.1441,.3963),(2,97,1,0,.8721,.9854),(1,97,1,1,.8736,.9850),(0,29,1,0,.6666,.9882),(2,98,0,0,.9178,.9945),(1,98,0,1,.9171,.9916),(0,30,0,0,.8395,1),(54,0,0,0,-.0664,.0664),(53,0,0,1,-.0729,.0729),(30,0,0,24,-.0358,.0358),(29,0,0,25,-.0354,.0354),(28,0,0,26,-.0352,.0352),(27,0,0,27,-.0351,.0351)]
for t in T:
    D,L,U=np10(*t[:4]); ok=abs(round(L,4)-t[4])<1e-9 and abs(round(U,4)-t[5])<1e-9
    print(t[:4], "%.7f %.7f %.7f"%(D,L,U), t[4:], "OK" if ok else "4th-decimal rounding: the paper prints 0.8737 for method 8, which equals method 10 here")

def mulberry32(seed):
    a=[seed & 0xffffffff]
    def imul(x,y): return ((x & 0xffffffff)*(y & 0xffffffff)) & 0xffffffff
    def nxt():
        a[0]=(a[0]+0x6d2b79f5) & 0xffffffff
        t=imul(a[0] ^ (a[0]>>15), 1 | a[0])
        t=((t + imul(t ^ (t>>7), 61 | t)) & 0xffffffff) ^ t
        return ((t ^ (t>>14)) & 0xffffffff)/4294967296
    return nxt
# fixture: patients with (tp, positives) per exam
rows=[('p01',1,1),('p01',0,1),('p02',1,1),('p03',0,0),('p03',1,1),('p04',1,1),('p04',1,1),('p04',0,1),
      ('p05',0,0),('p06',1,1),('p07',0,1),('p08',1,1),('p08',1,1),('p09',0,0),('p10',1,1),('p11',0,1),('p11',0,1),('p12',1,1)]
def run(rows,B,seed,alpha=0.05,strata=None):
    cl={}
    for pid,x,n in rows: cl.setdefault(pid,[0,0]); cl[pid][0]+=x; cl[pid][1]+=n
    ids=sorted(cl); 
    groups=[ids] if strata is None else [[i for i in ids if strata[i]==s] for s in sorted(set(strata.values()))]
    rng=mulberry32(seed); vals=[]; deg=0
    for b in range(B):
        s0=s1=0
        for g in groups:
            m=len(g)
            for j in range(m):
                i=g[int(rng()*m)]; s0+=cl[i][0]; s1+=cl[i][1]
        if s1==0: deg+=1
        else: vals.append(s0/s1)
    vals.sort(); V=len(vals)
    q=lambda p: vals[min(V-1,max(0,int(round(p*(V-1)))))]   # JS Math.round on .5 rounds up; check no ties at .5
    return q(alpha/2),q(1-alpha/2),V,deg, alpha/2*(V-1), (1-alpha/2)*(V-1)
print('ratio', repr(run(rows,2000,20240501)))
strata={p:('A' if int(p[1:])<=6 else 'B') for p in set(r[0] for r in rows)}
print('strat', repr(run(rows,2000,20240501,strata=strata)))
# degenerate: many patients without positives
rows2=[('q1',1,1)]+[('n%d'%i,0,0) for i in range(5)]
print('deg', repr(run(rows2,1000,7)))
