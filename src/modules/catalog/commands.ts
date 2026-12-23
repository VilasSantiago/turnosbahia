import { z } from "zod";
import { cents } from "@/modules/availability/engine";
import { updateEstablishmentProfileSchema } from "@/modules/establishments/schemas";

const id = z.string().regex(/^[1-9]\d{0,18}$/).transform(BigInt).refine(n=>n<=9223372036854775807n);
const version = z.string().regex(/^\d{1,10}$/);
const scope = { establishmentId:id, professionalId:id };
const editable = { ...scope, id:id.optional(), version:version.optional() };
const target = { ...scope, id };
const name = z.string().trim().min(2).max(100);
const money = z.string().trim().regex(/^\d{1,10}([.,]\d{1,2})?$/).transform(v=>v.replace(",","."));
const digits = z.string().regex(/^\d{1,6}$/).transform(Number);
const number = (min:number,max:number) => digits.pipe(z.int().min(min).max(max));
const rules = updateEstablishmentProfileSchema.shape;
const duration = number(1,1440);
const active = z.enum(["true","false"]).transform(v=>v==="true");
const reason = z.string().trim().max(240).optional();
const start = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const end = z.union([start,z.literal("24:00")]);
const ranges = z.array(z.strictObject({start,end})).max(1440)
  .transform(rows => rows.sort((a,b)=>a.start.localeCompare(b.start)))
  .refine(rows=>rows.every((r,i)=>r.start < r.end && (!i || rows[i-1]!.end <= r.start)),
    "Las franjas deben terminar después del inicio y no pueden superponerse.");
const local = z.iso.datetime({local:true,precision:-1}).refine(v => v.length===16);

export const commandSchema = z.discriminatedUnion("op",[
  z.strictObject({...editable,op:z.literal("service"), name, description:z.string().trim().max(1000).optional(),
    price:money, duration, buffer:number(0,1439), active, pricing:z.enum(["fixed","starting_from"]),
    depositType:z.enum(["none","fixed","percentage"]),deposit:money.or(z.literal("")).optional(),
    consent:z.literal("yes").optional() }),
  z.strictObject({...editable,op:z.literal("addon"),name,price:money,duration:number(0,1440),
    serviceId:id.or(z.literal("")).transform(v=>v || null),active}),
  z.strictObject({...scope,op:z.literal("assignment"),serviceId:id,version:version.optional(),active,
    price:money.or(z.literal("")).optional().transform(v=>v || null),
    duration:duration.or(z.literal("")).optional().transform(v=>v || null)}),
  z.strictObject({...editable,op:z.literal("shift"),day:number(0,6),start,end}),
  z.strictObject({...target,version,op:z.literal("removeShift")}),
  z.strictObject({...editable,op:z.literal("exception"),date:z.iso.date(),ranges,reason}),
  z.strictObject({...target,version,op:z.literal("removeException")}),
  z.strictObject({...scope,op:z.literal("block"),start:local,end:local,reason}),
  z.strictObject({...target,op:z.literal("removeBlock")}),
  z.strictObject({...scope,op:z.literal("settings"),version,
    notice:digits.pipe(rules.minBookingNoticeMinutes.unwrap()),
    advance:digits.pipe(rules.maxBookingAdvanceDays.unwrap()),
    interval:digits.pipe(rules.slotIntervalMinutes.unwrap())}),
  z.strictObject({...scope,op:z.literal("professional"),name}),
]).superRefine((cmd,ctx)=>{
  function invalid(message:string) { ctx.addIssue({code:"custom",message}); }
  if ("id" in cmd && "version" in cmd && (!!cmd.id !== !!cmd.version)) invalid("Revisá la versión del registro.");
  if (["service","addon","shift","exception"].includes(cmd.op) && ("id" in cmd) !== ("version" in cmd))
    invalid("Actualizá el registro antes de guardar.");
  if (cmd.op==="service") {
    if (cmd.duration+cmd.buffer>1440) invalid("La duración y el margen deben caber en un día.");
    if (cmd.depositType!=="none") {
      if (!cmd.deposit || !cmd.consent) invalid("Indicá la seña y aceptá la política para configurarla.");
      else {
        const amount=cents(cmd.deposit), price=cents(cmd.price);
        if (!price || !amount || amount > (cmd.depositType==="fixed" ? price : 10000) ||
          (cmd.depositType==="percentage" && amount * price < 5000)) invalid("Revisá el valor de la seña y el precio.");
      }
    }
  }
  if ((cmd.op==="shift" || cmd.op==="block") && cmd.end<=cmd.start)
    invalid("El fin debe ser posterior al inicio.");
});

export type Command = z.output<typeof commandSchema>;
export function parseCatalogForm(form: FormData) {
  const data = Object.fromEntries([...form.entries()].filter(([k])=>!k.startsWith("$ACTION_")));
  if (data.op !== "exception") return commandSchema.parse(data);
  const starts = form.getAll("start"), ends = form.getAll("end");
  const {mode, ...values} = data;
  delete values.start;
  delete values.end;
  if (starts.length!==ends.length || (mode==="closed" ? starts.length>0 : mode!=="special" || !starts.length)) {
    throw new RangeError("Ingresá al menos una franja para el horario especial.");
  }
  return commandSchema.parse({...values,ranges:starts.map((start,i)=>({start,end:ends[i]}))});
}
