// Career simulator: plays a series race by race with the real physics, buying the cheapest
// available upgrade after each race, until the garage is maxed. Reports time and results.
import {TIER,LIV,DRIVERS,PTS} from '../js/data.js';
import {TRACKS} from '../js/tracks.js';
import {newRace,grid,step,standings,raceLaps} from '../js/sim.js';
import {playerStats,aiStats,treeFor,reqMet,treeProgress} from '../js/skills.js';
import {nodeCost,lapMoney,finishMoney} from '../js/economy.js';
let seed=11;const rng=()=>(seed=(seed*16807)%2147483647)/2147483647;
const OVERHEAD=25; // grid, lights and results screen, seconds per race
export function career(tid,{fame0=0,log=false}={}){
  const t=TIER[tid];let money=0,fame=fame0,tf=0,lv={},races=0,secs=0,wins=0,pods=0,dnf=0,best=99,sumPos=0,mile={};
  while(!treeProgress(tid,lv).done&&races<2000){
    const tr=TRACKS[t.tracks[races%t.tracks.length]],st=playerStats(t,lv),fan=1+Math.log10(1+fame/50)*.35,mult=st.prize*fan;
    const ai=LIV[t.liv].slice(0,9).map((l,i)=>({name:DRIVERS[i],num:i+2,c1:l[0],c2:l[1],team:l[2],st:aiStats(t,rng,i)}));
    const R=newRace(t,tr,{name:'Me',num:7,c1:'#f00',c2:'#fff',team:'X',st,auto:true,thr:.62},ai,rng);grid(R,rng);R.state='racing';
    let laps=0;while(R.state==='racing'&&R.t<3000){for(const e of step(R,.1,rng))if(e.type==='lap'&&e.c.me)laps++}
    const me=R.cars[0],pos=standings(R).indexOf(me)+1,pts=me.out?0:(PTS[pos-1]||0);
    money+=laps*lapMoney(t,R.laps,mult)+finishMoney(t,pos,me.out,mult);
    const fm=Math.round(pts*3**t.depth);fame+=fm;tf+=fm;
    races++;secs+=R.t+OVERHEAD;sumPos+=pos;if(me.out)dnf++;else{if(pos===1)wins++;if(pos<=3)pods++;}
    best=Math.min(best,me.out?99:pos);
    for(const m of [3,1])if(best<=m&&!mile[m])mile[m]=races;
    for(;;){const opts=treeFor(tid).filter(n=>(lv[n.key]||0)<n.max&&reqMet(n,lv)).map(n=>({n,c:nodeCost(t,n,lv[n.key]||0)})).sort((a,b)=>a.c-b.c);
      if(!opts.length||opts[0].c>money)break;money-=opts[0].c;lv[opts[0].n.key]=(lv[opts[0].n.key]||0)+1;}
    if(log&&races%10===0)console.log(races,treeProgress(tid,lv).have,Math.round(money),'avgPos',(sumPos/races).toFixed(1));
  }
  return {tid,races,hours:secs/3600,tf,wins,pods,dnf,firstPodium:mile[3],firstWin:mile[1],left:money};
}
if(process.argv[1].endsWith('progression.mjs')){
  const ids=process.argv.slice(2);for(const id of (ids.length?ids:['kart','f4','late','gt4'])){const r=career(id);
  console.log(`${r.tid.padEnd(6)} races ${String(r.races).padStart(4)}  active ${r.hours.toFixed(1)}h  series fame ${r.tf}  wins ${r.wins} podiums ${r.pods} DNFs ${r.dnf}  first podium race ${r.firstPodium} first win race ${r.firstWin}`)}}
