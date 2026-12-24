import {test,expect} from "@playwright/test";

test("portal · respuestas uniformes, rechazo CSRF, privacidad y verificación inválida",async({page,request,baseURL})=>{
  const data={action:"request",dni:"12551471",email:"nobody@example.test"};
  const denied=await request.post("/api/portal",{headers:{origin:"https://example.org"},data});
  expect(denied.status()).toBe(403);
  const result=await request.post("/api/portal",{headers:{origin:baseURL!},data});
  expect(result.status()).toBe(200);
  expect(result.headers()["cache-control"]).toContain("no-store");
  const safe=await result.json();
  expect(Object.keys(safe)).toEqual(["message"]);
  await page.goto("/");
  await page.getByRole("link",{name:"Mis turnos",exact:true}).click();
  await expect(page).toHaveURL(/\/mi-turno$/);
  await page.getByLabel("DNI",{exact:true}).fill(data.dni);
  await page.getByLabel("Correo electrónico",{exact:true}).fill(data.email);
  await page.getByRole("button",{name:"Enviar código"}).click();
  await expect(page.getByRole("status").filter({hasText:safe.message})).toHaveText(safe.message);
  await expect(page.getByLabel("Código de 6 dígitos")).toBeFocused();
  await page.getByLabel("Código de 6 dígitos").fill("123456");
  await page.getByRole("button",{name:"Verificar código"}).click();
  await expect(page.getByText("El código no es válido o venció.")).toBeVisible();
  expect(page.url()).not.toContain(data.dni);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBe(true);
});
