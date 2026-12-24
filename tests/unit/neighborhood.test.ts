import {expect,it} from "vitest";
import {locateArea} from "@/modules/bookings/neighborhood";

it("identifica zonas de Bahía Blanca sin atribuir un barrio a puntos fuera de cobertura",()=>{
  expect(locateArea(-38.7183,-62.2663)).toBe("Centro");
  expect(locateArea(-38.7,-62.32)).not.toBe("Centro");
  expect(locateArea(0,0)).toBeNull();
  expect(locateArea(NaN,-62.26)).toBeNull();
});
