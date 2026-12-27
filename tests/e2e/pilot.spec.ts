import {expect,test} from "@playwright/test";

test("el servidor aislado protege el portal y no habilita Mercado Pago",async({request,baseURL})=>{
  expect(["127.0.0.1","localhost"]).toContain(new URL(baseURL!).hostname);
  const portal=await request.get("/mi-turno");
  expect(portal.status()).toBe(200);
  expect(portal.headers()["cache-control"]).toContain("no-store");
  const policy=portal.headers()["content-security-policy"];
  expect(policy).toContain("frame-ancestors 'none'");
  if(!process.env.F5B_UI)expect(policy).not.toContain("'unsafe-eval'");
  expect(await portal.text()).toContain("El envío de correos está desactivado");
  for(const [method,path] of [["POST","/api/mp"],["GET","/api/mp/callback"],
    ["POST","/api/webhooks/mercadopago"],["POST","/api/internal/cron/payments"]] as const){
    const response=await request.fetch(path,{method,maxRedirects:0});
    expect(response.status(),path).toBe(404);
    expect(response.headers()["cache-control"],path).toContain("no-store");
  }
});

test("teclado, campos identificados y contenido sin desborde",async({page,isMobile})=>{
  for(const route of ["/","/mi-turno","/login","/registro"]){
    await page.goto(route);
    await expect(page.getByRole("heading",{level:1})).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("link",{name:"Ir al contenido principal"})).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("main")).toBeFocused();
    for(const field of await page.locator("input:visible,select:visible,textarea:visible").all()){
      await expect(field).toHaveAccessibleName(/\S/);
    }
    for(const colorScheme of ["light","dark"] as const){
      await page.emulateMedia({colorScheme,reducedMotion:"reduce"});
      for(const width of isMobile?[390,360,430]:[1280]){
        await page.setViewportSize({width,height:isMobile?844:720});
        const overflow=await page.evaluate(async()=>{
          await document.fonts.ready;
          return document.documentElement.scrollWidth-document.documentElement.clientWidth;
        });
        expect(overflow,route+" "+colorScheme+" "+width).toBeLessThanOrEqual(0);
      }
    }
  }
});


test("la portada muestra los planes y habilita ubicación solo en el directorio",async({request})=>{
  const home=await request.get("/");
  const content=await home.text();
  expect(home.status()).toBe(200);
  for(const section of ["directorio","como-funciona","aranceles","preguntas"]){
    expect(content).toContain(`id="${section}"`);
  }
  for(const code of ["free","pro","unlimited"])expect(content).toContain(`data-plan="${code}"`);
  for(const text of ["Gratis","USD 10","USD 35","15 turnos al mes","300 turnos al mes",
    "Turnos ilimitados","pesos argentinos","Mercado Pago","WhatsApp","API"])expect(content).toContain(text);
  expect(content).not.toContain("A confirmar");
  expect(home.headers()["permissions-policy"]).toContain("geolocation=(self)");
  expect((await request.get("/mi-turno")).headers()["permissions-policy"]).toContain("geolocation=()");
});

test("la sugerencia de barrio usa GPS sintético y espera confirmación antes de buscar",async({page,context,baseURL,isMobile})=>{
  await context.grantPermissions(["geolocation"],{origin:baseURL!});
  await context.setGeolocation({latitude:-38.7183,longitude:-62.2663});
  await page.goto("/");
  await page.getByRole("button",{name:"Cerca de mí"}).click();
  await expect(page.getByLabel("Barrio",{exact:true})).toHaveValue("Centro");
  expect(new URL(page.url()).search).toBe("");
  await page.getByRole("button",{name:"Buscar",exact:true}).click();
  await expect(page).toHaveURL(/area=Centro/);
  expect(page.url()).not.toMatch(/38\.7183|62\.2663/);
  await page.emulateMedia({reducedMotion:"no-preference"});
  await expect(page.locator("html")).toHaveCSS("scroll-behavior","smooth");
  if(isMobile)await page.getByRole("button",{name:"Abrir menú"}).click();
  await page.getByRole("link",{name:"Aranceles",exact:true}).click();
  await expect(page.locator("#aranceles h2")).toBeInViewport();
  await expect(page).toHaveURL(/area=Centro.*#aranceles$/);
  await page.emulateMedia({reducedMotion:"reduce"});
  await expect(page.locator("html")).toHaveCSS("scroll-behavior","auto");
});

test("inicio claro, cambio manual y metadatos del dominio de ejecución",async({page,request,baseURL})=>{
  await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
  await page.goto("/terminos",{waitUntil:"networkidle"});
  await expect(page.locator("html")).toHaveCSS("color-scheme","light");
  const button=page.getByRole("button",{name:"Cambiar tema claro u oscuro"});
  await button.click();
  await expect(page.locator("html")).toHaveCSS("color-scheme","dark");
  await page.getByRole("link",{name:"Ver Política de privacidad"}).click();
  await expect(page.locator("html")).toHaveCSS("color-scheme","dark");
  await page.reload();
  await expect(page.locator("html")).toHaveCSS("color-scheme","light");
  for(const path of ["/privacidad","/terminos","/login","/registro"]){
    const text=await (await request.get(path)).text();
    expect(text).toContain(new URL("/api/og",baseURL).href);
  }
  const png=await request.get("/api/og");
  expect(png.headers()["content-type"]).toContain("image/png");
  expect((await png.body()).readUInt32BE(16)).toBe(1200);
  const shop=await request.get("/opengraph-image");
  expect(shop.headers()["content-type"]).toContain("text/html");
});
