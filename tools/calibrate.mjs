// Finds each series' race purse so that fully building its garage takes the target active time.
import {TIER} from '../js/data.js';
import {career} from './progression.mjs';
const TARGET=[1.5,2,2.5,3,3.5]; // hours of active play by series depth
const nice=x=>{const p=10**Math.max(0,Math.floor(Math.log10(x))-1);return Math.round(x/p)*p};
for(const id of process.argv.slice(2)){
  const t=TIER[id];let r;
  for(let it=0;it<3;it++){r=career(id);const ratio=r.hours/TARGET[t.depth];if(Math.abs(ratio-1)<.07)break;t.purse=nice(t.purse*Math.pow(ratio,1.15));}
  r=career(id);
  console.log(`${id.padEnd(6)} purse ${String(t.purse).padStart(10)}  races ${String(r.races).padStart(3)}  active ${r.hours.toFixed(2)}h (target ${TARGET[t.depth]})  fame earned ${r.tf} (unlock needs ${Object.values(TIER).filter(x=>x.parent===id).map(x=>x.unlock).join('/')||'—'})  wins ${r.wins} podiums ${r.pods}`);
}
