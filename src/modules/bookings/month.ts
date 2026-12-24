import {available,type Offer,type Day} from "./market";

export const moveDay=(date:string,days:number)=>new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);

// Las fechas civiles ya están expresadas en la zona del local.
export function calendarMonth(date:string,min:string,max:string){
  const first=date.slice(0,7)+"-01";
  const next=new Date(first);
  next.setUTCMonth(next.getUTCMonth()+1);
  const last=moveDay(next.toISOString(),-1);
  return {
    days:Array.from({length:Number(last.slice(-2))},(_,index)=>moveDay(first,index)),
    padding:(new Date(first).getUTCDay()+6)%7,
    start:first<min?min:first,end:last>max?max:last,
    previous:first>min?moveDay(first,-1):null,next:last<max?moveDay(last,1):null,
  };
}

export function monthSlots(rules:Parameters<typeof available>[0],offer:Offer,
  rows:{date:string;day:Day|null}[],extras:string[]){
  return Object.fromEntries(rows.map(({date,day})=>[date,day?available(rules,offer,day,date,extras).slots.length:0]));
}
