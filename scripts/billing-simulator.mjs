// Exclusivo de desarrollo. Los cobros solo se simulan desde la terminal local.
import { createHmac, randomUUID, randomInt } from "node:crypto";
import { createServer } from "node:http";
import { createInterface } from "node:readline";

const key=process.env.BILLING_TEST_SECRET;
const origin=new URL(process.env.APP_URL);
if(process.env.LOCAL_BILLING_SANDBOX!=="1" || !/^[a-f0-9]{64}$/.test(key??"") ||
  process.env.VERCEL || process.env.NODE_ENV==="production" || process.env.PILOT_PASSWORD ||
  !["127.0.0.1","localhost"].includes(origin.hostname) || origin.protocol!=="http:" ||
  origin.username || origin.password)throw new Error("Se requiere configuración local de prueba");
const sign=value=>createHmac("sha256",key).update(value).digest("hex");
const agreements=new Map(), invoices=new Map(), payments=new Map();
const server=createServer(async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  res.setHeader("Content-Type","application/json");
  const fail=()=>{res.writeHead(400);res.end("{}");};
  const send=data=>data?res.end(JSON.stringify(data)):fail();
  try {
    if(req.headers.host!=="127.0.0.1:41982")return fail();
    const id=req.url.split("/").at(-1);
    const sub=agreements.get(id);
    if(req.method==="GET" && req.url==="/checkout/"+id && sub){
      res.setHeader("Content-Type","text/html; charset=utf-8");
      res.setHeader("Content-Security-Policy","default-src 'none'; frame-ancestors 'none'");
      res.setHeader("Referrer-Policy","no-referrer");
      return res.end(`<!DOCTYPE html><html lang="es"><title>Prueba de suscripción</title>
        <h1>Simulación local de suscripción</h1><p>ARS ${sub.auto_recurring.transaction_amount} por mes. Sin cargos reales.</p>
        <p>Simulá el pago desde la terminal del emulador y volvé al panel.</p>
        <a href="${origin.origin}/cuenta/establecimientos">Mis establecimientos</a></html>`);
    }
    if(req.headers.authorization!=="Bearer "+sign("billing-simulator"))return fail();
    if(req.method==="GET"){
      if(req.url==="/health")return send({ready:true});
      if(req.url==="/preapproval/"+id)return send(sub);
      if(req.url==="/authorized_payments/"+id)return send(invoices.get(id));
      if(req.url==="/v1/payments/"+id)return send(payments.get(id));
      return fail();
    }
    let raw="";
    for await(const chunk of req){raw+=chunk;if(raw.length>4096)return fail();}
    const body=JSON.parse(raw);
    if(req.method==="POST" && req.url==="/preapproval"){
      const ref=body.external_reference;
      if(!/^[a-f0-9-]{36}$/.test(ref) || !Number.isSafeInteger(body.auto_recurring?.transaction_amount))return fail();
      // La referencia ya aceptada identifica un único checkout, incluso al reintentar.
      const code=sign("preapproval:"+ref);
      const existing=agreements.get(code);
      if(existing){
        if(existing.auto_recurring.transaction_amount!==body.auto_recurring.transaction_amount ||
            existing.status==="cancelled")return fail();
        return send(existing);
      }
      const data={id:code,status:"pending",collector_id:1,external_reference:ref,
        auto_recurring:body.auto_recurring,init_point:"http://127.0.0.1:41982/checkout/"+code};
      agreements.set(code,data);
      console.log("Para simular el primer pago escribí pagar",code);
      return send(data);
    }
    if(req.method==="PUT" && req.url==="/preapproval/"+id && sub && body.status==="cancelled"){
      sub.cancelled_at??=new Date().toISOString();
      sub.status="cancelled";
      return send(sub);
    }
    fail();
  }catch{fail();}
});
server.listen(41982,"127.0.0.1",()=>console.log("Emulador local disponible en 127.0.0.1:41982"));
const cli=createInterface({input:process.stdin});
cli.on("line",async line=>{
  const [op,id]=line.trim().split(/\s+/);
  let invoice=id;
  if(op==="pagar"){
    const sub=agreements.get(id);
    if(!sub || sub.status!=="pending")return console.log("Se requiere un alta pendiente.");
    sub.status="authorized";
    invoice=String(randomInt(1,2**46));
    const payment=String(randomInt(1,2**46));
    const details={external_reference:sub.external_reference,currency_id:"ARS",transaction_amount:sub.auto_recurring.transaction_amount};
    const approvedAt=new Date().toISOString();
    invoices.set(invoice,{...details,id:invoice,preapproval_id:id,debit_date:approvedAt,
      payment:{id:payment,status:"approved"},status:"processed"});
    payments.set(payment,{...details,id:payment,collector_id:1,transaction_amount_refunded:0,
      status:"approved",date_approved:approvedAt,live_mode:false});
    console.log("Para reenviar el mismo evento escribí repetir",invoice);
  }else if(op!=="repetir" || !invoices.has(invoice))return console.log("Usá pagar o repetir con el identificador indicado.");
  const ts=Date.now(),rid=randomUUID();
  const mac=sign(`id:${invoice};request-id:${rid};ts:${ts};`);
  try{
    const response=await fetch(origin.origin+"/api/billing/webhook?data.id="+invoice,{
      method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
      headers:{"x-signature":`ts=${ts},v1=${mac}`,"x-request-id":rid,"Content-Type":"application/json"},
      body:JSON.stringify({id:invoice,data:{id:invoice},type:"subscription_authorized_payment",user_id:1,live_mode:false})});
    console.log("Responde la aplicación",response.status);
  }catch{console.log("No se pudo entregar la notificación.");}
});
