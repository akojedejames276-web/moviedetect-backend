import { randomUUID, createHmac, timingSafeEqual } from 'node:crypto';
import { getUser } from './accounts.js';
import { db } from './database.js';
import { plans, prices } from './catalog.js';
import { baseUrl, stripeReady, stripeTestMode } from './integrations.js';

const planKeys=['free','movies','live','all'];
const memberWithPause='SELECT m.*,p.paused_at FROM memberships m LEFT JOIN membership_pauses p ON p.membership_id=m.id';
const memberById=db.prepare(memberWithPause+' WHERE m.id=?');
const memberByUser=db.prepare(memberWithPause+' WHERE m.user_id=? ORDER BY m.started DESC');
const sessionByStep=db.prepare('SELECT session_id FROM checkout_sessions WHERE membership_id=? AND step=?');
const saveSession=db.prepare('INSERT INTO checkout_sessions VALUES (?,?,?) ON CONFLICT(membership_id,step) DO UPDATE SET session_id=excluded.session_id');

export function validPlan(plan,currency,split,term=3) {
  if(![1,3,12].includes(term)||(term!==3&&plan!==3)||(term===1&&split))return false;
  return Number.isInteger(plan)&&plan>0&&plan<plans.length&&typeof currency==='string'&&Object.hasOwn(prices,currency)&&typeof split==='boolean';
}
function monthAfter(value,months) {
  const date=new Date(value);
  const day=date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth()+months);
  const last=new Date(Date.UTC(date.getUTCFullYear(),date.getUTCMonth()+1,0)).getUTCDate();
  date.setUTCDate(Math.min(day,last));
  return date.toISOString();
}
function storedAmount(plan,currency,term){
  if(term===12)return currency==='USD'?9999:prices[currency][plan]*10;
  return prices[currency][plan];
}
export const premiumPrices=Object.fromEntries(Object.keys(prices).map(currency=>[
  currency,{monthly:storedAmount(3,currency,1),yearly:storedAmount(3,currency,12)}
]));
function membershipName(plan,term){
  return term===1?'Premium Monthly':term===12?'Premium Yearly':plans[plan];
}
function totalAmount({amount,term}){return term===3?amount*3:amount;}
function stepAmount(order,step){
  const total=totalAmount(order);
  if(!order.split)return total;
  return Math.floor(total/3)+(step<total%3?1:0);
}
export function getQuote(plan,currency,split,term=3,started=new Date().toISOString()){
  const order={amount:storedAmount(plan,currency,term),term,split};
  const interval=split?term/3:term;
  return {plan:membershipName(plan,term),currency,term,total:totalAmount(order),start:started,
    payments:(split?[0,1,2]:[0]).map(step=>({
      amount:stepAmount(order,step),offsetMonths:step*interval,due:monthAfter(started,step*interval)
    })),sandbox:!stripeReady||stripeTestMode,hosted:stripeReady};
}
function periodDate(order,months){
  return order.term===1?new Date(Date.parse(order.started)+months*30*86400000).toISOString():monthAfter(order.started,months);
}
function describe(order,now=new Date().toISOString()){
  const steps=order.split?3:1;
  const interval=order.term/steps;
  const accessUntil=periodDate(order,order.paid*interval);
  const nextDue=order.paid<steps?periodDate(order,order.paid*interval):null;
  const termOpen=now<periodDate(order,order.term);
  const paused=Boolean(order.paused_at);
  return {
    id:order.id,plan:membershipName(order.plan,order.term),currency:order.currency,term:order.term,
    planKey:planKeys[order.plan],paid:order.paid,steps,sandbox:Boolean(order.sandbox),
    active:!paused&&order.paid>0&&now<accessUntil,paused,canPause:order.paid>0&&termOpen,expired:!termOpen,accessUntil,nextDue,
    canPay:!paused&&nextDue!==null&&now>=nextDue&&termOpen,
    amountDue:nextDue?stepAmount(order,order.paid):0
  };
}
export async function accessGranted(user,required){
  if(required==='free') return true;
  return Boolean(user && (await memberByUser.all(user.id)).some(order=>{
    const state=describe(order);
    return state.active && !state.sandbox && [required,'all'].includes(state.planKey);
  }));
}
const pending = new Map();
async function stripe(path,params,key) {
  const response=await fetch('https://api.stripe.com/v1/'+path,{
    method:params?'POST':'GET',
    headers:{Authorization:'Bearer '+process.env.STRIPE_SECRET_KEY,...(params?{'Content-Type':'application/x-www-form-urlencoded','Idempotency-Key':key}:{})},
    body:params?new URLSearchParams(params):undefined,signal:AbortSignal.timeout(12000)
  });
  if(!response.ok) throw new Error('Payment provider unavailable');
  return response.json();
}
async function stripeSession(order,user){
  const step=order.paid;
  const key=order.id+':'+step;
  if(pending.has(key)) return pending.get(key);
  const fn=(async()=>{
    const previous=(await sessionByStep.get(order.id,step))?.session_id;
    if(previous){
      const session=await stripe('checkout/sessions/'+encodeURIComponent(previous));
      if(session.status==='open' && session.url) return session.url;
      if(session.status==='complete') return null;
    }
    const customer=await db.prepare('SELECT stripe_customer_id FROM billing_customers WHERE user_id=? AND sandbox=?').get(user.id,order.sandbox);
    const session=await stripe('checkout/sessions',{
      mode:'payment',...(customer?{customer:customer.stripe_customer_id}:{customer_email:user.email}),success_url:baseUrl+'/profile?payment=return',cancel_url:baseUrl+'/profile?payment=cancel',
      'metadata[membership]':order.id,'metadata[step]':String(step),
      'line_items[0][quantity]':'1','line_items[0][price_data][currency]':order.currency.toLowerCase(),
      'line_items[0][price_data][unit_amount]':String(stepAmount(order,step)),
      'line_items[0][price_data][product_data][name]':'MovieDetect '+membershipName(order.plan,order.term)+(order.split?' · installment '+(step+1):' · '+order.term+' month access')
    },key+':'+(previous||'initial'));
    await saveSession.run(order.id,step,session.id);
    return session.url;
  })();
  pending.set(key,fn);
  try{return await fn;}finally{pending.delete(key);}
}
async function settle(order,step,providerId){
  return db.transaction(async tx=>{
    const fresh=await tx.prepare('SELECT * FROM memberships WHERE id=?').get(order.id);
    if(fresh?.paid===step){
      const inserted=await tx.prepare('INSERT INTO membership_payments VALUES (?,?,?) ON CONFLICT DO NOTHING RETURNING step').get(order.id,step,providerId);
      if(inserted){
        await tx.prepare('UPDATE memberships SET paid=paid+1 WHERE id=? AND paid=?').run(order.id,step);
        await tx.prepare('INSERT INTO payment_record_dates VALUES (?,?,?)').run(order.id,step,new Date().toISOString());
      }
    }
    return describe(await tx.prepare(memberWithPause+' WHERE m.id=?').get(order.id));
  });
}
function verifiedWebhook(raw,signature){
  const pairs=String(signature||'').split(',').map(item=>item.split('='));
  const timestamp=pairs.find(([key])=>key==='t')?.[1];
  if(!/^\d+$/.test(timestamp||'') || Math.abs(Date.now()/1000-Number(timestamp))>300)return false;
  const expected=createHmac('sha256',process.env.STRIPE_WEBHOOK_SECRET).update(timestamp+'.').update(raw).digest();
  return pairs.filter(([key,value])=>key==='v1'&&/^[a-f0-9]{64}$/.test(value||'')).some(([,value])=>timingSafeEqual(expected,Buffer.from(value,'hex')));
}
export async function billingApi(req,res,path,readBody,readRaw,json){
  if(path==='/api/billing/webhook'&&req.method==='POST'){
    if(!stripeReady)return json(res,503,{error:'Payment provider is not configured.'});
    const raw=await readRaw(req,1048576);
    if(!verifiedWebhook(raw,req.headers['stripe-signature']))return json(res,400,{error:'Invalid webhook signature.'});
    const event=JSON.parse(raw.toString('utf8'));
    if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)){
      const session=event.data.object;
      const order=await memberById.get(String(session.metadata?.membership||''));
      const step=Number(session.metadata?.step);
      if(order && Boolean(order.sandbox)===!session.livemode && Number.isInteger(step) && step>=0 && step<(order.split?3:1) &&
         session.payment_status==='paid' && session.amount_total===stepAmount(order,step) &&
         session.currency===order.currency.toLowerCase() && (await sessionByStep.get(order.id,step))?.session_id===session.id){
        await settle(order,step,session.id);
      }
    }
    return json(res,200,{received:true});
  }
  const user=await getUser(req);
  if(!user)return json(res,401,{error:'Sign in to manage a membership.'});
  if(path==='/api/billing/memberships'&&req.method==='GET'){
    const orders=await memberByUser.all(user.id);
    const memberships=orders.map(order=>describe(order));
    const records=await db.prepare(`SELECT p.membership_id,p.step,p.provider_id,d.paid_at FROM membership_payments p
      JOIN memberships m ON m.id=p.membership_id
      LEFT JOIN payment_record_dates d ON d.membership_id=p.membership_id AND d.step=p.step
      WHERE m.user_id=? ORDER BY COALESCE(d.paid_at,m.started) DESC,p.step DESC`).all(user.id);
    const byId=new Map(orders.map(order=>[order.id,order]));
    const payments=records.map(record=>{
      const order=byId.get(record.membership_id);
      return {plan:membershipName(order.plan,order.term), installment:order.split?record.step+1:null,
        receipt:!order.sandbox&&stripeReady&&!stripeTestMode&&record.provider_id.startsWith('cs_live_')?
          '/api/billing/receipt?id='+encodeURIComponent(order.id)+'&step='+record.step:null,
        paidAt:record.paid_at, amount:stepAmount(order,record.step),currency:order.currency,sandbox:Boolean(order.sandbox)};
    });
    return json(res,200,{memberships,payments});
  }
  if(path==='/api/billing/pause'&&req.method==='POST'){
    const {id,paused}=await readBody(req);
    if(typeof id!=='string'||typeof paused!=='boolean')return json(res,400,{error:'Choose a membership and pause or resume.'});
    const order=await memberById.get(id);
    if(!order||order.user_id!==user.id)return json(res,404,{error:'Membership not found.'});
    if(!describe(order).canPause)return json(res,409,{error:'This membership has ended or has no paid access.'});
    if(paused)await db.prepare('INSERT INTO membership_pauses VALUES (?,?) ON CONFLICT DO NOTHING').run(id,new Date().toISOString());
    else await db.prepare('DELETE FROM membership_pauses WHERE membership_id=?').run(id);
    return json(res,200,{membership:describe(await memberById.get(id))});
  }
  if(path==='/api/billing/payment-method'&&req.method==='POST'){
    if(!stripeReady)return json(res,503,{error:'Stripe payment settings are not available yet.'});
    try{
      const sandbox=Number(stripeTestMode);
      let customer=await db.prepare('SELECT stripe_customer_id FROM billing_customers WHERE user_id=? AND sandbox=?').get(user.id,sandbox);
      if(!customer){
        const created=await stripe('customers',{email:user.email},'moviedetect-customer-'+user.id+'-'+sandbox);
        await db.prepare('INSERT INTO billing_customers VALUES (?,?,?) ON CONFLICT DO NOTHING').run(user.id,sandbox,created.id);
        customer=await db.prepare('SELECT stripe_customer_id FROM billing_customers WHERE user_id=? AND sandbox=?').get(user.id,sandbox);
      }
      const session=await stripe('checkout/sessions',{
        mode:'setup',customer:customer.stripe_customer_id,'payment_method_types[0]':'card',
        success_url:baseUrl+'/profile?payment=method-return',cancel_url:baseUrl+'/profile?payment=cancel'
      },randomUUID());
      return json(res,200,{url:session.url});
    }catch{return json(res,502,{error:'Stripe payment settings are temporarily unavailable.'});}
  }
  if(path==='/api/billing/receipt'&&req.method==='GET'){
    if(!stripeReady||stripeTestMode)return json(res,503,{error:'Live receipts are unavailable.'});
    const params=new URL(req.url,'http://localhost').searchParams;
    const row=await db.prepare(`SELECT p.provider_id FROM membership_payments p JOIN memberships m ON m.id=p.membership_id
      WHERE m.user_id=? AND m.sandbox=0 AND m.id=? AND p.step=?`)
      .get(user.id,params.get('id'),['0','1','2'].indexOf(params.get('step')));
    if(!row?.provider_id.startsWith('cs_live_'))return json(res,404,{error:'Receipt not found.'});
    try{
      const session=await stripe('checkout/sessions/'+encodeURIComponent(row.provider_id)+'?expand%5B%5D=payment_intent.latest_charge');
      const url=new URL(session.payment_intent?.latest_charge?.receipt_url);
      if(url.protocol!=='https:'||url.hostname!=='pay.stripe.com')throw new Error('Unexpected receipt URL');
      return json(res,200,{url:url.href});
    }catch{return json(res,502,{error:'The receipt is temporarily unavailable.'});}
  }
  if(path!=='/api/billing/checkout'||req.method!=='POST')return json(res,404,{error:'Not found'});
  const {id,plan,currency,split,term=3}=await readBody(req);
  let order;
  if(typeof id==='string'){
    order=await memberById.get(id);
    if(!order||order.user_id!==user.id)return json(res,404,{error:'Membership not found.'});
  }else{
    if(!validPlan(plan,currency,split,term))return json(res,400,{error:'Select a valid plan and currency.'});
    const sandbox=Number(!stripeReady||stripeTestMode);
    order=(await memberByUser.all(user.id)).find(item=>item.plan===plan&&item.term===term&&item.currency===currency&&item.split===Number(split)&&item.sandbox===sandbox&&(describe(item).canPay||describe(item).active||(describe(item).paused&&!describe(item).expired)));
    if(!order){
      const key=randomUUID();
      await db.prepare('INSERT INTO memberships (id,user_id,plan,currency,amount,split,started,sandbox,term) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(key,user.id,plan,currency,storedAmount(plan,currency,term),Number(split),new Date().toISOString(),sandbox,term);
      order=await memberById.get(key);
    }
  }
  if(order.paused_at)return json(res,409,{error:'Resume this membership before paying an installment.'});
  if(!describe(order).canPay) return json(res,409,{error:'No installment is due for this membership.'});
  if(stripeReady && Boolean(order.sandbox)===stripeTestMode){
    try {
      const url=await stripeSession(order,user);
      return url ? json(res,200,{url}) : json(res,200,{membership:describe(order),pending:true});
    } catch{return json(res,502,{error:'Checkout is temporarily unavailable.'});}
  }
  if(!order.sandbox)return json(res,503,{error:'The payment provider is not configured.'});
  return json(res,200,{membership:await settle(order,order.paid,'sandbox:'+order.id+':'+order.paid)});
}
