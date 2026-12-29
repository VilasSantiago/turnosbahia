import { randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { subscribe } from "@/modules/subscriptions/actions";

const mock=vi.hoisted(()=>({start:vi.fn(),resume:vi.fn(),link:vi.fn(),create:vi.fn(),ready:vi.fn()}));
vi.mock("@/db",()=>({getRuntimeDb:()=>({})}));
vi.mock("@/lib/rate-limit",()=>({consumeRateLimit:async()=>({allowed:true})}));
vi.mock("@/modules/identity/session",()=>({
  requireAuthenticatedActor:async()=>({userId:"owner",platformRole:"user",emailConfirmedAt:"2026-01-01"}),
}));
vi.mock("@/modules/subscriptions/billing.repo",()=>mock);
vi.mock("@/modules/subscriptions/billing",async original=>({
  ...await original<typeof import("@/modules/subscriptions/billing")>(),
  gateway:()=>mock,billingConfig:()=>({}),
}));
vi.mock("next/cache",()=>({revalidatePath:vi.fn()}));
vi.mock("next/navigation",()=>({redirect:(url:string)=>{throw new Error("redirect "+url);}}));
afterEach(()=>vi.resetAllMocks());

it.each(["before","lost-response","link"])("recupera el mismo consentimiento tras una interrupción %s",async phase=>{
  const ref=randomUUID(),id=randomUUID(),url="http://127.0.0.1:41982/checkout/"+id;
  const form=new FormData();
  for(const [k,v] of Object.entries({shop:"5",plan:"pro",ars:"12500",revision:randomUUID(),accept:"yes"}))form.set(k,v);
  mock.start.mockResolvedValue(ref);
  mock.resume.mockResolvedValue({plan:"pro",ars:12500});
  const agreements=new Map<string,string>();
  mock.create.mockImplementation(async(reference:string)=>{
    const initial=agreements.size===0;
    if(initial && phase==="before" && mock.create.mock.calls.length===1)throw new Error("offline");
    agreements.set(reference,id);
    if(initial && phase==="lost-response")throw new Error("timeout");
    return {id,url};
  });
  if(phase==="link")mock.link.mockRejectedValueOnce(new Error("db"));
  expect((await subscribe({},form)).error).toContain("retomarla");
  const retry=new FormData();
  retry.set("shop","5");retry.set("resume",ref);
  retry.set("plan","unlimited");retry.set("ars","1");
  await expect(subscribe({},retry)).rejects.toThrow("redirect "+url);
  expect(mock.start).toHaveBeenCalledTimes(1);
  expect(mock.resume).toHaveBeenCalledWith({},expect.objectContaining({userId:"owner"}),"5",ref);
  expect(mock.create).toHaveBeenLastCalledWith(ref,"pro",12500,"titular@example.test");
  expect([...agreements.keys()]).toEqual([ref]);
  expect(mock.link).toHaveBeenLastCalledWith({},ref,id);
});
