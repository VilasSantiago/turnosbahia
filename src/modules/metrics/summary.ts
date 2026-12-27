import { utcToLocalParts } from "@/lib/time";

export const periods=[1,7,30,90] as const;
export function shiftDay(iso:string,days:number){
  const d=new Date(iso+"T00:00:00Z");
  d.setUTCDate(d.getUTCDate()+days);
  return d.toISOString().slice(0,10);
}
export function validDay(day:string,today:string){
  return /^20\d\d-\d\d-\d\d$/.test(day) && day<=today &&
    Number.isFinite(Date.parse(day)) && shiftDay(day,0)===day;
}
export function reportRange(raw?:string,until?:string,now=new Date()){
  const today=utcToLocalParts(now).date;
  const end=until && validDay(until,today)?until:today;
  const days=periods.find(p=>String(p)===raw)??30;
  return {start:shiftDay(end,1-days),end,previous:shiftDay(end,1-days*2),days,today};
}
export type Range=ReturnType<typeof reportRange>;
export function percentage(part:number,total:number){
  return total>0?Math.round(part*1000/total)/10:null;
}
export function comparison(now:number,before:number){
  return percentage(now-before,before);
}
export const plans=["free","pro","unlimited"] as const;
export type Counts=Record<typeof plans[number],number>;
export function planMix(data:Counts){
  const total=data.free+data.pro+data.unlimited;
  return plans.map(code=>({code,count:data[code],share:percentage(data[code],total)}));
}

const zero={online:0,manual:0,completed:0,clientCancelled:0,shopCancelled:0,absent:0,
  rescheduled:0,testRevenue:0,testPayments:0};
export type Activity=typeof zero & {day:string};
export type Day=Activity & {signups:number;created:number};

export function dailySeries(period:Range,registrations:{day:string;count:number}[],events:Activity[]){
  const signups=new Map(registrations.map(r=>[r.day,r.count]));
  const daily=new Map(events.map(e=>[e.day,e]));
  const series=Array.from({length:2*period.days},(_,i)=>{
    const day=shiftDay(period.previous,i);
    const activity=daily.get(day)??zero;
    return {...activity,day,signups:signups.get(day)??0,created:activity.online+activity.manual};
  });
  return {recent:series.slice(period.days),prior:series.slice(0,period.days)};
}

export function totals(rows:Day[]){
  const result={...zero,signups:0,created:0};
  const keys=Object.keys(result) as (keyof typeof result)[];
  for(const row of rows)for(const key of keys)result[key]+=row[key];
  return result;
}
