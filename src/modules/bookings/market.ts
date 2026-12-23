import { dailyAvailability, type Busy, type Shift, type DayInput } from "@/modules/availability/engine";

export interface Extra {id:string; name:string; price:string; duration:number}
export interface Offer {
  professional:string; service:string; person:string; name:string; description:string|null;
  pricing:"fixed"|"starting_from"; price:string; duration:number; buffer:number; extras:Extra[];
  weekly:(Shift & {day:number})[];
}
type Rules = {timezone:string; advance:number; notice:number; interval:number};
export interface Profile extends Rules {
  slug:string; name:string; category:string; city:string; area:string|null; address:string|null;
  whatsapp:string|null; description:string|null; cancellation:number; offers:Offer[];
}
export type Day = { now:number; special:Shift[]|null; busy:Busy[] };
export function available(rules:Rules, offer:Offer, day:Day, date:string, extras:string[],
  source:"online"|"manual_walkin"="online",deposit:DayInput["service"]["deposit"]=null) {
  const addons = offer.extras.filter(a=>extras.includes(a.id));
  if (addons.length!==extras.length) throw new RangeError("Revisá los adicionales.");
  return dailyAvailability({
    timezone:rules.timezone,notice:source==="manual_walkin"?0:rules.notice,advance:rules.advance,interval:rules.interval,
    date, weekly:offer.weekly, exception:day.special ?? undefined, now:day.now, busy:day.busy,
    service:{duration:offer.duration, buffer:offer.buffer, pricing:offer.pricing, price:offer.price, deposit},addons,
  });
}
