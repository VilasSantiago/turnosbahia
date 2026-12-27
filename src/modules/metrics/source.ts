export const channels={
  google:"Google",bing:"Bing",search:"Otros buscadores",
  instagram:"Instagram",facebook:"Facebook",whatsapp:"WhatsApp",tiktok:"TikTok",
  youtube:"YouTube",linkedin:"LinkedIn",x:"X / Twitter",telegram:"Telegram",
  mail:"Correo",qr:"Código QR",link:"Enlace compartido",ads:"Google Ads",
  campaign:"Otra campaña",referral:"Otro sitio",direct:"Directo o desconocido",
} as const;
export type Channel=keyof typeof channels;

const domains:Partial<Record<Channel,string[]>>={
  google:["google.com","google.com.ar","google.es","google.com.br","google.cl","google.com.uy"],
  bing:["bing.com"],search:["duckduckgo.com","search.yahoo.com","ecosia.org","brave.com"],
  instagram:["instagram.com"],facebook:["facebook.com","fb.com","messenger.com"],
  whatsapp:["whatsapp.com","wa.me"],tiktok:["tiktok.com"],youtube:["youtube.com","youtu.be"],
  linkedin:["linkedin.com","lnkd.in"],x:["x.com","twitter.com","t.co"],
  telegram:["t.me","telegram.me","telegram.org"],mail:["mail.google.com","outlook.live.com","mail.yahoo.com"],
};
const tags=new Map<string,Channel>([["ig","instagram"],["fb","facebook"],["wa","whatsapp"],
  ["email","mail"],["twitter","x"],["googleads","ads"],["google_ads","ads"]]);

// Se ejecuta en el navegador. Solo sale una categoría del vocabulario cerrado.
export function classifyEntry(origin:string,referrer:string,query:URLSearchParams):Channel|null{
  let host="";
  try{
    const ref=new URL(referrer);
    if(ref.origin===origin)return null;
    if(["https:","http:"].includes(ref.protocol))host=ref.hostname;
  }catch{/* Algunos navegadores omiten el origen. */}
  const tag=query.get("utm_source")?.toLowerCase().trim();
  if(tag==="google" && ["cpc","ppc","paidsearch"].includes(query.get("utm_medium")?.toLowerCase()??""))return "ads";
  if(tag && tag!=="link"){
    if(tags.has(tag))return tags.get(tag)!;
    return Object.hasOwn(channels,tag) ? tag as Channel : "campaign";
  }
  if(host){
    let match:Channel="referral",length=0;
    for(const [key,roots] of Object.entries(domains)){
      for(const root of roots){
        if(root.length>length && (host===root || host.endsWith("."+root))){
          match=key as Channel;
          length=root.length;
        }
      }
    }
    if(match!=="referral" || !tag)return match;
  }
  return tag==="link"?"link":"direct";
}

export const campaignChannels=["instagram","whatsapp","facebook","tiktok","linkedin","youtube","mail","qr","link"] as const;
export type CampaignChannel=typeof campaignChannels[number];
export function campaignLink(base:string,channel:CampaignChannel){
  const url=new URL(base);
  url.search="";
  url.hash="";
  url.searchParams.set("utm_source",channel);
  return url.href;
}

export const landings={directory:"Directorio",profile:"Perfil de negocio",registration:"Registro"};
export type Landing=keyof typeof landings;
