import { shiftDay, type Range } from "./summary";
import type { Channel, Landing } from "./source";
import type { Currency, expenseCategories } from "./expenses";

type Volume={day:string;confirmed:number;confirmedValue:number;completed:number;completedValue:number;
  minimum:number;booked:number;gross:number;cancelled:number;absent:number;online:number};
export type EntryCount={day:string;channel:Channel;landing:Landing;hits:number};
export type Cost={id:string;day:string;category:keyof typeof expenseCategories;currency:Currency;cents:number;rate:number|null};
export type Metrics={
  volume:Volume[];activeShops:number;traffic:EntryCount[];firstEntry:string|null;
  expenses:Cost[];expenseCount:number;ars:number;usd:number;converted:number|null;
};
export function aggregate(metrics:Metrics,period:Range,captureEnabled=true){
  const initial={confirmed:0,confirmedValue:0,completed:0,completedValue:0,
    minimum:0,booked:0,gross:0,cancelled:0,absent:0,online:0};
  const now={...initial},previous={...initial};
  for(const row of metrics.volume){
    const target=row.day>=period.start?now:previous;
    for(const key of Object.keys(initial) as (keyof typeof initial)[])target[key]+=row[key];
  }
  const bySource=new Map<Channel,number>(),byPage=new Map<Landing,number>();
  const entries=new Map<string,number>();
  let visits=0,priorVisits=0;
  for(const row of metrics.traffic){
    if(row.day<period.start){priorVisits+=row.hits;continue;}
    visits+=row.hits;
    bySource.set(row.channel,(bySource.get(row.channel)??0)+row.hits);
    byPage.set(row.landing,(byPage.get(row.landing)??0)+row.hits);
    entries.set(row.day,(entries.get(row.day)??0)+row.hits);
  }
  const volume=new Map(metrics.volume.map(v=>[v.day,v]));
  const days=Array.from({length:period.days},(_,i)=>{
    const day=shiftDay(period.start,i);
    const covered=captureEnabled && metrics.firstEntry!==null && day>=metrics.firstEntry;
    return {day,visits:entries.get(day)??(covered?0:null),booked:volume.get(day)?.booked??0};
  });
  return {now,previous,days,visits,priorVisits,
    sources:[...bySource].sort((a,b)=>b[1]-a[1]),pages:[...byPage].sort((a,b)=>b[1]-a[1])};
}
export type Report=ReturnType<typeof aggregate>;
