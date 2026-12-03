// How often does a car that is NOT the fastest still win or podium? Rookie / half / near-max garages.
import {TIER,LIV,DRIVERS} from '../js/data.js';
import {TRACKS} from '../js/tracks.js';
import {newRace,grid,step,standings} from '../js/sim.js';
import {playerStats,aiStats,treeFor} from '../js/skills.js';
let seed=5;const rng=()=>(seed=(seed*16807)%2147483647)/2147483647;
const lvAt=(t,f)=>Object.fromEntries(treeFor(t).map(n=>[n.key,Math.round(n.max*f)]));
function run(tid,f,N=150){const t=TIER[tid];let w=0,p=0,d=0,sc=0,dnfs=0,pos=0,t6=0;
 for(let k=0;k<N;k++){const tr=TRACKS[t.tracks[k%t.tracks.length]];
  const ai=LIV[t.liv].slice(0,9).map((l,i)=>({name:DRIVERS[i],num:i+2,c1:l[0],c2:l[1],team:l[2],st:aiStats(t,rng,i)}));
  const R=newRace(t,tr,{name:'Me',num:7,c1:'#f00',c2:'#fff',team:'X',st:playerStats(t,lvAt(tid,f)),auto:true,thr:.62},ai,rng);grid(R,rng);R.state='racing';
  while(R.state==='racing'&&R.t<3000)for(const e of step(R,.1,rng)){if(e.type==='sc')sc++;if(e.type==='dnf')dnfs++}
  const me=R.cars[0],q=standings(R).indexOf(me)+1;if(me.out)d++;else{pos+=q;if(q===1)w++;if(q<=3)p++;if(q<=6)t6++}}
 console.log(`${tid.padEnd(5)} garage ${String(Math.round(f*100)).padStart(3)}%  win ${(w/N*100).toFixed(1).padStart(4)}%  podium ${(p/N*100).toFixed(1).padStart(4)}%  top-6 ${(t6/N*100).toFixed(0).padStart(3)}%  own DNF ${(d/N*100).toFixed(0).padStart(2)}%  avg finish ${(pos/(N-d)).toFixed(1)}  safety cars/race ${(sc/N).toFixed(2)}  DNFs/race ${(dnfs/N).toFixed(2)}`)}
for(const tid of (process.argv[2]?process.argv.slice(2):['kart','f2','cup']))for(const f of [0,.25,.5,.75,1])run(tid,f,100);
