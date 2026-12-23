import {describe,expect,it} from "vitest";
import {accessInput,proof,sessionDigest} from "@/modules/portal/security";

describe("Portal sin cuenta",()=>{
  it("normaliza el par sin admitir DNI, referencias o campos de identidad inválidos",()=>{
    const pair={dni:"12.345.678",email:" TEST@example.com "};
    expect(accessInput.parse(pair)).toEqual({dni:"12345678",email:"test@example.com"});
    for(const extra of [{identity:"2"},{reference:"xyz"},{dni:"0001"},{email:"fuera"}])
      expect(accessInput.safeParse({...pair,...extra}).success).toBe(false);
  });
  it("separa OTP por propósito, par, referencia, código y desafío",()=>{
    const value=proof("a","scope","012345");
    expect(value).toMatch(/^[0-9a-f]{64}$/);
    expect(new Set([value,proof("b","scope","012345"),proof("a","other","012345"),
      proof("a","scope","654321"),sessionDigest("012345")]).size).toBe(5);
  });
});
