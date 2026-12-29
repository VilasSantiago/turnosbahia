import { MutationForm, Submit } from "./forms";
import { formatDate, planNames } from "./bahia";
import type { current, Price } from "@/modules/subscriptions/billing.repo";
import { publishPrice, subscribe, unsubscribe } from "@/modules/subscriptions/actions";

const pesos=(n:number)=>"ARS "+n.toLocaleString("es-AR");
export function PublishPrices({prices}:{prices:Price[]}){
  return <details className="bh-card">
    <summary>Precios mensuales en pesos · Simulación local</summary>
    <p>Las nuevas tarifas se aplican solo a quienes las acepten. Los contratos vigentes conservan el importe anterior.</p>
    {(["pro","unlimited"] as const).map(plan=>{
      const price=prices.find(p=>p.plan===plan);
      return <MutationForm key={plan} action={publishPrice}>
        <input type="hidden" name="plan" value={plan}/>
        <input type="hidden" name="revision" value={price?.revision??""}/>
        <label>{planNames[plan]} · {price?pesos(price.ars):"Sin publicar"}
          <input name="ars" required inputMode="numeric" pattern="[1-9][0-9]{0,7}" maxLength={8}
            placeholder="Pesos enteros" aria-label={"Precio mensual de "+planNames[plan]+" en pesos"}/>
        </label>
        <Submit>Publicar {planNames[plan]}</Submit>
      </MutationForm>;
    })}
  </details>;
}

export function Subscription({shop,prices,contract}:{shop:string;prices:Price[];
  contract:Awaited<ReturnType<typeof current>>}){
  if(!contract && !prices.length)return null;
  return <section className="bh-stack">
    <h3>Suscripción mensual</h3>
    <p className="bh-note">Simulación local de Mercado Pago. No se realizan cobros reales.</p>
    {contract ? <>
      <p>{planNames[contract.plan]} · {pesos(contract.ars)} por mes. {{
        creating:"Alta sin completar. Al retomarla conservás el importe y la renovación mensual que aceptaste.",
        pending:"Esperando la confirmación del primer pago.",
        active:"Renovación automática activa.",
        review:"Pago en revisión. Contactá a soporte.",
        cancelled:"Renovación cancelada.",
      }[contract.state]}</p>
      {contract.paid_until && <p>Fin del último período abonado · {formatDate(new Date(contract.paid_until))}</p>}
      {contract.state==="creating" && <MutationForm action={subscribe}>
        <input type="hidden" name="shop" value={shop}/>
        <input type="hidden" name="resume" value={contract.ref}/>
        <Submit>Retomar alta</Submit>
      </MutationForm>}
      {contract.provider_id && contract.state!=="cancelled" && <MutationForm action={unsubscribe}>
        <input type="hidden" name="shop" value={shop}/>
        <input type="hidden" name="ref" value={contract.ref}/>
        <label><input name="confirm" type="checkbox" required value="yes"/> Quiero detener los próximos débitos y conservar el período ya abonado.</label>
        <Submit secondary>Cancelar renovación</Submit>
      </MutationForm>}
    </> : <>
      <p>Elegí el plan de este establecimiento. Se activa con el primer pago confirmado. Podés cancelar la renovación desde acá.</p>
      {prices.map(price=><MutationForm key={price.revision} action={subscribe}>
        <input type="hidden" name="shop" value={shop}/>
        <input type="hidden" name="plan" value={price.plan}/>
        <input type="hidden" name="revision" value={price.revision}/>
        <input type="hidden" name="ars" value={price.ars}/>
        <label><input name="accept" type="checkbox" required value="yes"/> Acepto pagar {pesos(price.ars)} por mes por {planNames[price.plan]} con renovación automática hasta cancelar.</label>
        <Submit>Simular suscripción a {planNames[price.plan]}</Submit>
      </MutationForm>)}
    </>}
  </section>;
}
