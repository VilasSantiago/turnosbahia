import {describe,it,expect} from "vitest";
import {enabled,issue,open,hashCode} from "@/modules/credits/security";
import {depositInput} from "@/modules/credits/input";

const config={NODE_ENV:"development",LOCAL_CREDIT_SANDBOX:"1",APP_URL:"http://localhost:3000",
  DATABASE_URL:"postgresql://127.0.0.1/test",NEXT_PUBLIC_SUPABASE_URL:"http://localhost:54321"};
const scope={identity:"11",establishment:"12",credit:"13"};
const keys={ENCRYPTION_KEY:"ab".repeat(32),ENCRYPTION_KEY_VERSION:1,CREDIT_PEPPER:"ff".repeat(32)};
describe("Créditos simulados",()=>{
  it("exige activación explícita y recursos locales sin transporte externo",()=>{
    expect(enabled(config)).toBe(true);
    for(const patch of [{NODE_ENV:"production"},{LOCAL_CREDIT_SANDBOX:""},{RESEND_API_KEY:"test"},
      {APP_URL:"https://localhost.example.org"},{DATABASE_URL:"postgresql://db.example.org"},
      {NEXT_PUBLIC_SUPABASE_URL:"https://remote.example.org"}])expect(enabled({...config,...patch})).toBe(false);
  });
  it("vincula el sobre al derecho, al local, al titular y a la versión",()=>{
    const sealed=issue(scope,keys);
    expect(sealed.code).toMatch(/^TB-[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
    expect(sealed.hash).toBe(hashCode(sealed.code,keys));
    expect(open(sealed.envelope,scope,keys)).toBe(sealed.code);
    for(const field of Object.keys(scope))expect(()=>open(sealed.envelope,{...scope,[field]:"99"},keys)).toThrow();
    expect(()=>open(sealed.envelope,scope,{...keys,ENCRYPTION_KEY_VERSION:2})).toThrow();
    expect(()=>open({...sealed.envelope,authTag:"00".repeat(16)},scope,keys)).toThrow();
  });
  it("no permite un canje vacío, sin consentimiento ni con decimales en centavos",()=>{
    expect(depositInput.shape.code.safeParse("").success).toBe(false);
    expect(depositInput.shape.consent.safeParse(undefined).success).toBe(false);
    expect(depositInput.shape.deposit.safeParse(1.5).success).toBe(false);
  });
});
