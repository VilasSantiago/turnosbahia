import "server-only";

type Config=Record<string,string|undefined>;
export function enabled(env:Config=process.env){
  if(env.LOCAL_CREDIT_SANDBOX!=="1" || !["test","development"].includes(env.NODE_ENV??"") || env.RESEND_API_KEY || env.EMAIL_TRANSPORT_MODE==="resend")return false;
  try{
    return [env.APP_URL,env.DATABASE_URL,env.NEXT_PUBLIC_SUPABASE_URL].every(value=>
      !!value && ["127.0.0.1","localhost","[::1]"].includes(new URL(value).hostname));
  }catch{return false;}
}
