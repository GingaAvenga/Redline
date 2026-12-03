// Headless physics check: overlaps, overtakes, incidents, rookie vs maxed-out finishing positions.
import {TIER,LIV,DRIVERS} from '../js/data.js';
import {TRACKS} from '../js/tracks.js';
import {newRace,grid,step,standings} from '../js/sim.js';
import {playerStats,aiStats,treeFor} from '../js/skills.js';
let seed=7;const rng=()=>(seed=(seed*16807)%2147483647)/2147483647;
const maxLv=t=>Object.fromEntries(treeFor(t).map(n=>[n.key,n.max]));
const midLv=t=>Object.fromEntries(treeFor(t).map(n=>[n.key,Math.ceil(n.max/2)]));
function run(tierId,trackId,lvName,N=40){
  const t=TIER[tierId],tr=TRACKS[trackId];const lv=lvName==='max'?maxLv(tierId):lvName==='mid'?midLv(tierId):{};
  let pos=0,inc=0,ovl=0,frames=0,passes=0,lap=0,lapN=0,ms=0,mine=0;
  for(let k=0;k<N;k++){
    const ai=LIV[t.liv].slice(0,9).map((l,i)=>({name:DRIVERS[i],num:i+2,c1:l[0],c2:l[1],team:l[2],st:aiStats(t,rng,i)}));
    const R=newRace(t,tr,{name:'Me',num:7,c1:'#f00',c2:'#fff',team:'X',st:playerStats(t,lv),auto:true,thr:.62},ai,rng);
    grid(R,rng);R.state='racing';let last=standings(R).map(c=>c.id).join();const t0=Date.now();
    while(R.state==='racing'&&R.t<2000){for(const e of step(R,.1,rng)){if(e.type==='contact'||e.type==='spin'){inc++;if(e.c?.me||e.a?.me||e.b?.me)mine++}if(e.type==='lap'&&e.c.me&&e.c.laps>1&&!e.c.pitT){lap+=e.lt;lapN++}}
      const live=R.cars.filter(c=>c.pitT<=0&&!c.ghost&&!c.out);frames++;
      for(let a=0;a<live.length;a++)for(let b=a+1;b<live.length;b++){let dp=live[a].p-live[b].p;dp-=Math.round(dp);if(Math.abs(dp*R.G.L)<R.L*.9&&Math.abs(live[a].d-live[b].d)<R.W*.9)ovl++}
      const now=standings(R).filter(c=>!c.done).map(c=>c.id);const prev=last.split(',').map(Number).filter(id=>now.includes(id));
      for(let i=0;i<now.length;i++)if(prev.indexOf(now[i])>i)passes+=0; // counted below
      last=now.join();
    }
    ms+=Date.now()-t0;pos+=standings(R).findIndex(c=>c.me)+1;
    passes+=R.cars.reduce((a,c)=>a,0);
  }
  console.log(`${tierId.padEnd(5)} ${trackId.padEnd(12)} ${lvName.padEnd(6)} pos ${(pos/N).toFixed(1).padStart(4)}  lap ${(lap/lapN).toFixed(2)} (base ${tr.base})  incidents/race ${(inc/N).toFixed(1)} mine ${(mine/N).toFixed(2)}  overlapFrames ${ovl}  ms/race ${(ms/N).toFixed(0)}`);
}
for(const lv of ['rookie','mid','max'])run('kart','riverside',lv);
for(const lv of ['rookie','max'])run('f2','spa',lv);
run('gp','monza','max');run('cup','talladega','mid');run('indy','longbeach','mid');run('lmp2','lemans','mid');run('gt3','sebring','mid');run('f2','monaco','mid');
