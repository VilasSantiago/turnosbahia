import { dailyAvailability, type Busy } from "@/modules/availability/engine";
import type { Workspace } from "./repo";

export function offeredServices(view: Workspace) {
  return view.services.filter(s=>s.active && view.assignments.some(a=>a.active && a.serviceId===s.id));
}

/** Usa reservas y retenciones de la misma instantánea que la agenda. */
export function previewDay(view:Workspace, date:string, serviceId:string, addonIds:string[], now:number, bookings:Busy[] = view.busy) {
  const service = offeredServices(view).find(s=>s.publicId===serviceId);
  if (!service || new Set(addonIds).size !== addonIds.length) return null;
  const selected = new Set(addonIds);
  const addons = view.addons.filter(a=>a.active && (a.serviceId===null || a.serviceId===service.id)
    && selected.has(String(a.id)));
  if (addons.length !== addonIds.length) return null;
  const assignment = view.assignments.find(a=>a.serviceId===service.id && a.active);
  const special = view.exceptions.find(x=>x.date===date);
  const time = (r:{start:string;end:string}) => ({start:r.start.slice(0,5),end:r.end.slice(0,5)});
  return dailyAvailability({
    date,now,timezone:view.shop.timezone,notice:view.shop.minBookingNoticeMinutes,
    advance:view.shop.maxBookingAdvanceDays,interval:view.shop.slotIntervalMinutes,
    service:{ ...service,deposit: view.canDeposit && service.depositEnabled && service.depositType && service.deposit
      ? {type:service.depositType,value:service.deposit} : null },
    override:assignment,addons,
    weekly:view.weekly.map(r=>({ ...time(r),day:r.day })),
    exception:special ? (special.isClosed ? [] : special.ranges.map(time)) : undefined,
    busy:[...bookings,...view.blocks.map(b=>({start:b.startsAt.getTime(),end:b.endsAt.getTime()}))],
  });
}
