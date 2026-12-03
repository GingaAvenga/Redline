import {TIER,LIV,DRIVERS} from '../js/data.js';
import {TRACKS} from '../js/tracks.js';
import {newRace,grid,step,standings} from '../js/sim.js';
let seed=1;const rng=()=>(seed=(seed*16807)%2147483647)/2147483647;
function run(tierId,trackId,strat,N=300){
  const t=TIER[tierId],tr=TRACKS[trackId];let posSum=0,inc=0,meInc=0,stops=0,timeSum=0;
  for(let k=0;k<N;k++){
    const ai=LIV[t.liv].slice(0,9).map((l,i)=>({name:DRIVERS[i],num:i+2,c1:l[0],c2:l[1],team:l[2]}));
    const R=newRace(t,tr,{name:'Me',num:7,c1:'#f00',c2:'#fff',team:'X'},ai,rng);
    const me=R.cars[0];me.r=1;me.stop=3;Object.assign(me,strat);
    grid(R,rng);R.state='racing';
    while(R.state==='racing'){for(const e of step(R,.05,rng)){if(e.type==='contact'||e.type==='spin'){inc++;if(e.c?.me||e.a?.me||e.b?.me)meInc++}}}
    posSum+=standings(R).indexOf(me)+1;stops+=me.stops;timeSum+=me.finT;
  }
  console.log(tierId,trackId,JSON.stringify(strat).padEnd(40),'avgPos',(posSum/N).toFixed(2),'time',(timeSum/N).toFixed(1),'stops',(stops/N).toFixed(2),'incidents/race',(inc/N).toFixed(2),'mine',(meInc/N).toFixed(2));
}
for(const s of [{mode:'normal'},{mode:'conserve'},{mode:'push'},{mode:'normal',auto:true,thr:.6},{mode:'normal',auto:true,thr:.5},{mode:'push',auto:true,thr:.55}]) run('f4','silverstone',s);
run('kart','riverside',{mode:'normal'});
run('cup','talladega',{mode:'normal',auto:true,thr:.6});
run('gp','monaco',{mode:'normal',auto:true,thr:.6});
