import { afterEach, expect, it, vi } from "vitest";
import { POST } from "@/app/api/metrics/entry/route";
import { consumeRateLimit } from "@/lib/rate-limit";
import { recordEntry } from "@/modules/metrics/traffic.repo";

vi.mock("@/db",()=>({getRuntimeDb:()=>({})}));
vi.mock("@/modules/metrics/traffic.repo",()=>({recordEntry:vi.fn()}));
vi.mock("@/lib/rate-limit",()=>({consumeRateLimit:vi.fn(),extractClientIp:()=>"127.0.0.1"}));
function entry(headers:Record<string,string>={}){
  return new Request("http://localhost:3000/api/metrics/entry",{method:"POST",
    headers:{origin:"http://localhost:3000","x-tb-source":"instagram","x-tb-page":"profile",...headers}});
}
afterEach(()=>{vi.unstubAllEnvs();vi.resetAllMocks();});
it("rechaza etiquetas libres, áreas privadas, robots, otro origen y preferencias de privacidad",async()=>{
  vi.stubEnv("SITE_METRICS_ENABLED","1");
  const invalid:Record<string,string>[]=[{"x-tb-source":"usuario@dominio"},{"x-tb-page":"admin"},{origin:"https://otro.invalid"},
    {"user-agent":"Googlebot"},{dnt:"1"},{"sec-gpc":"1"},{"sec-fetch-site":"cross-site"}];
  for(const headers of invalid){
    await POST(entry(headers));
  }
  expect(consumeRateLimit).not.toHaveBeenCalled();
  expect(recordEntry).not.toHaveBeenCalled();
});
it("desactivado no escribe, aplica el límite y registra solo canal y tipo de página",async()=>{
  vi.stubEnv("SITE_METRICS_ENABLED","0");
  expect((await POST(entry())).status).toBe(404);
  expect(consumeRateLimit).not.toHaveBeenCalled();
  vi.stubEnv("SITE_METRICS_ENABLED","1");
  const limit={resetAt:new Date(),currentAttempts:1,remaining:0,retryAfterSeconds:20};
  vi.mocked(consumeRateLimit).mockResolvedValueOnce({...limit,allowed:false}).mockResolvedValueOnce({...limit,allowed:true});
  expect((await POST(entry())).status).toBe(429);
  expect((await POST(entry())).status).toBe(204);
  expect(recordEntry).toHaveBeenCalledExactlyOnceWith("instagram","profile");
});

it("admite el stream vacío de Next y rechaza cuerpos no vacíos",async()=>{
  vi.stubEnv("SITE_METRICS_ENABLED","1");
  vi.mocked(consumeRateLimit).mockResolvedValue({resetAt:new Date(),currentAttempts:1,remaining:1,retryAfterSeconds:0,allowed:true});
  expect((await POST(new Request(entry(),{body:""}))).status).toBe(204);
  expect((await POST(new Request(entry(),{body:"extra"}))).status).toBe(400);
  expect(recordEntry).toHaveBeenCalledTimes(1);
});
