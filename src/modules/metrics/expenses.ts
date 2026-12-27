export const expenseCategories={
  hosting:"Alojamiento web",database:"Base de datos",email:"Correo",domain:"Dominio",
  fees:"Comisiones de cobro",ads:"Publicidad",other:"Otros gastos",
};
export type Currency="ARS"|"USD";
export type Expense={currency:Currency;amount:string};
export function parseCents(input:string){
  if(!/^\d{1,9}([.,]\d{1,2})?$/.test(input))return null;
  const [whole,part=""]=input.split(/[.,]/);
  return Number(whole)*100+Number(part.padEnd(2,"0"));
}
export function expenseEstimate(items:Expense[],quote:string){
  let ars=0,usd=0;
  for(const item of items){
    const value=parseCents(item.amount);
    if(value===null)return null;
    if(item.currency==="USD")usd+=value;
    else ars+=value;
  }
  const rate=parseCents(quote);
  if(!usd)return {ars,usd,total:ars};
  if(!quote)return {ars,usd,total:null};
  if(!rate)return null;
  const total=ars+Number((BigInt(usd)*BigInt(rate)+50n)/100n);
  return Number.isSafeInteger(total)?{ars,usd,total}:null;
}
