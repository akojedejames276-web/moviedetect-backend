import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { getUser } from './accounts.js';
import { db } from './database.js';
import { plans, prices } from './catalog.js';
import { baseUrl, stripeReady, stripeTestMode } from './integrations.js';

const stripe=stripeReady?new Stripe(process.env.STRIPE_SECRET_KEY,{timeout:12000,maxNetworkRetries:1}):null;
const checkoutIdentifier='hosted_web_0001';
const planKeys=['free','movies','live','all','movies','all'];
const subscriptionTiers=[{id:4,name:'Standard',usd:399,regionalIndex:1},{id:5,name:'Premium',usd:699,regionalIndex:3}];
const billingTerms=[{months:1,discount:0},{months:3,discount:10},{months:12,discount:20}];
const memberWithPause=`SELECT m.*,p.paused_at,
 EXISTS(SELECT 1 FROM membership_payments mp WHERE mp.membership_id=m.id AND mp.provider_id LIKE 'sandbox:%') AS simulated,
 EXISTS(SELECT 1 FROM checkout_sessions cs WHERE cs.membership_id=m.id) AS hosted
 FROM memberships m LEFT JOIN membership_pauses p ON p.membership_id=m.id`;
const memberById=db.prepare(memberWithPause+' WHERE m.id=?');
const memberByUser=db.prepare(memberWithPause+' WHERE m.user_id=? ORDER BY m.started DESC');
const sessionByStep=db.prepare('SELECT session_id FROM checkout_sessions WHERE membership_id=? AND step=?');
const saveSession=db.prepare('INSERT INTO checkout_sessions VALUES (?,?,?) ON CONFLICT(membership_id,step) DO UPDATE SET session_id=excluded.session_id');

export function validPlan(plan,currency,split,term=3) {
  if(subscriptionTiers.some(tier=>tier.id===plan))return billingTerms.some(option=>option.months===term)&&
    typeof currency==='string'&&Object.hasOwn(prices,currency)&&typeof split==='boolean'&&(!split||term>1);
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
  const tier=subscriptionTiers.find(item=>item.id===plan);
  if(tier){
    const monthly=currency==='USD'?tier.usd:prices[currency][tier.regionalIndex];
    const {discount}=billingTerms.find(option=>option.months===term);
    return Math.round(monthly*(100-discount)/100*(term===3?1:term));
  }
  if(term===12)return currency==='USD'?9999:prices[currency][plan]*10;
  return prices[currency][plan];
}
export const premiumPrices=Object.fromEntries(Object.keys(prices).map(currency=>[
  currency,{monthly:storedAmount(3,currency,1),yearly:storedAmount(3,currency,12)}
]));
function membershipName(plan,term){
  const tier=subscriptionTiers.find(item=>item.id===plan);
  if(tier)return tier.name;
  return term===1?'Premium Monthly':term===12?'Premium Yearly':plans[plan];
}
function totalAmount({amount,term}){return term===3?amount*3:amount;}
function stepAmount(order,step){
  const total=totalAmount(order);
  if(!order.split)return total;
  return Math.floor(total/3)+(step<total%3?1:0);
}
export const subscriptionPrices=Object.fromEntries(Object.keys(prices).map(currency=>[currency,
  subscriptionTiers.map(tier=>({id:tier.id,name:tier.name,terms:billingTerms.map(({months,discount})=>({
    months,discount,total:totalAmount({term:months,amount:storedAmount(tier.id,currency,months)})
  }))}))
]));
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
export async function changeMembershipPause(id,paused,{ownerId=null,onChange}={}){
  return db.transaction(async tx=>{
    const order=await tx.prepare(memberWithPause+' WHERE m.id=?').get(id);
    if(!order||(ownerId!==null&&Number(order.user_id)!==Number(ownerId)))return {status:404,error:'Membership not found.'};
    if(!describe(order).canPause)return {status:409,error:'This membership has ended or has no paid access.'};
    if(paused)await tx.prepare('INSERT INTO membership_pauses VALUES (?,?) ON CONFLICT DO NOTHING').run(id,new Date().toISOString());
    else await tx.prepare('DELETE FROM membership_pauses WHERE membership_id=?').run(id);
    if(onChange)await onChange(tx);
    return {status:200,membership:describe(await tx.prepare(memberWithPause+' WHERE m.id=?').get(id))};
  });
}
export async function accessGranted(user,required){
  if(required==='free') return true;
  return Boolean(user && (await memberByUser.all(user.id)).some(order=>{
    const state=describe(order);
    return state.active && !state.sandbox && [required,'all'].includes(state.planKey);
  }));
}
const pending = new Map();
async function stripeSession(order,user){
  const step=order.paid;
  const key=order.id+':'+step;
  if(pending.has(key)) return pending.get(key);
  const fn=(async()=>{
    const previous=(await sessionByStep.get(order.id,step))?.session_id;
    if(previous){
      const session=await stripe.checkout.sessions.retrieve(previous,{expand:['payment_intent']});
      if(session.status==='open' && session.url) return session.url;
      if(session.status==='complete'&&!['requires_payment_method','canceled'].includes(session.payment_intent?.status))return null;
    }
    const customer=await db.prepare('SELECT stripe_customer_id FROM billing_customers WHERE user_id=? AND sandbox=?').get(user.id,order.sandbox);
    const session=await stripe.checkout.sessions.create({
      mode:'payment',ui_mode:'hosted_page',integration_identifier:checkoutIdentifier,
      ...(customer?{customer:customer.stripe_customer_id}:{customer_email:user.email}),
      success_url:baseUrl+'/profile?payment=return',cancel_url:baseUrl+'/profile?payment=cancel',
      metadata:{membership:order.id,step:String(step)},
      line_items:[{quantity:1,price_data:{
        currency:order.currency.toLowerCase(),unit_amount:stepAmount(order,step),
        product_data:{name:'MovieDetect '+membershipName(order.plan,order.term)+(order.split?' · installment '+(step+1):' · '+order.term+' month access')}
      }}]
    },{idempotencyKey:key+':'+(previous||'initial')});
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
        const paidAt=new Date().toISOString();
        await tx.prepare('UPDATE memberships SET paid=paid+1,started=? WHERE id=? AND paid=?').run(step===0?paidAt:fresh.started,order.id,step);
        await tx.prepare('INSERT INTO payment_record_dates VALUES (?,?,?)').run(order.id,step,paidAt);
      }
    }
    return describe(await tx.prepare(memberWithPause+' WHERE m.id=?').get(order.id));
  });
}
export async function billingApi(req,res,path,readBody,readRaw,json){
  if(path==='/api/billing/webhook'&&req.method==='POST'){
    if(!stripeReady)return json(res,503,{error:'Payment provider is not configured.'});
    const raw=await readRaw(req,1048576);
    let event;
    try{event=stripe.webhooks.constructEvent(raw,req.headers['stripe-signature'],process.env.STRIPE_WEBHOOK_SECRET);}
    catch{return json(res,400,{error:'Invalid webhook signature.'});}
    if(['checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type)){
      const session=event.data.object;
      const order=await memberById.get(String(session.metadata?.membership||''));
      const step=Number(session.metadata?.step);
      if(order && Boolean(order.sandbox)===!session.livemode && Number.isInteger(step) && step>=0 && step<(order.split?3:1) &&
         session.payment_status==='paid' && session.amount_total===stepAmount(order,step) &&
         session.currency===order.currency.toLowerCase()){
        const checkout=await sessionByStep.get(order.id,step);
        if(!checkout)return json(res,503,{error:'Checkout is still being recorded.'});
        if(checkout.session_id===session.id)await settle(order,step,session.id);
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
        receipt:stripeReady&&Boolean(order.sandbox)===stripeTestMode&&record.provider_id.startsWith(stripeTestMode?'cs_test_':'cs_live_')?
          '/api/billing/receipt?id='+encodeURIComponent(order.id)+'&step='+record.step:null,
        paidAt:record.paid_at, amount:stepAmount(order,record.step),currency:order.currency,sandbox:Boolean(order.sandbox)};
    });
    return json(res,200,{memberships,payments});
  }
  if(path==='/api/billing/pause'&&req.method==='POST'){
    const {id,paused}=await readBody(req);
    if(typeof id!=='string'||typeof paused!=='boolean')return json(res,400,{error:'Choose a membership and pause or resume.'});
    const {status,...result}=await changeMembershipPause(id,paused,{ownerId:user.id});
    return json(res,status,result);
  }
  if(path==='/api/billing/payment-method'&&req.method==='POST'){
    if(!stripeReady)return json(res,503,{error:'Stripe payment settings are not available yet.'});
    const {currency='USD'}=await readBody(req);
    if(typeof currency!=='string'||!Object.hasOwn(prices,currency))return json(res,400,{error:'Choose a supported currency.'});
    try{
      const sandbox=Number(stripeTestMode);
      let customer=await db.prepare('SELECT stripe_customer_id FROM billing_customers WHERE user_id=? AND sandbox=?').get(user.id,sandbox);
      if(!customer){
        const created=await stripe.customers.create({email:user.email},{idempotencyKey:'moviedetect-customer-'+user.id+'-'+sandbox});
        await db.prepare('INSERT INTO billing_customers VALUES (?,?,?) ON CONFLICT DO NOTHING').run(user.id,sandbox,created.id);
        customer=await db.prepare('SELECT stripe_customer_id FROM billing_customers WHERE user_id=? AND sandbox=?').get(user.id,sandbox);
      }
      const session=await stripe.checkout.sessions.create({
        mode:'setup',ui_mode:'hosted_page',integration_identifier:checkoutIdentifier,
        customer:customer.stripe_customer_id,currency:currency.toLowerCase(),
        success_url:baseUrl+'/profile?payment=method-return',cancel_url:baseUrl+'/profile?payment=cancel'
      });
      return json(res,200,{url:session.url});
    }catch(error){
      console.warn('Stripe card setup failed',error.code||error.type||error.name,error.param||'');
      return json(res,502,{error:'Stripe payment settings are temporarily unavailable.'});
    }
  }
  if(path==='/api/billing/receipt'&&req.method==='GET'){
    if(!stripeReady)return json(res,503,{error:'Stripe receipts are unavailable.'});
    const params=new URL(req.url,'http://localhost').searchParams;
    const row=await db.prepare(`SELECT p.provider_id FROM membership_payments p JOIN memberships m ON m.id=p.membership_id
      WHERE m.user_id=? AND m.sandbox=? AND m.id=? AND p.step=?`)
      .get(user.id,Number(stripeTestMode),params.get('id'),['0','1','2'].indexOf(params.get('step')));
    if(!row?.provider_id.startsWith(stripeTestMode?'cs_test_':'cs_live_'))return json(res,404,{error:'Receipt not found.'});
    try{
      const session=await stripe.checkout.sessions.retrieve(row.provider_id,{expand:['payment_intent.latest_charge']});
      const url=new URL(session.payment_intent?.latest_charge?.receipt_url);
      if(url.protocol!=='https:'||url.hostname!=='pay.stripe.com')throw new Error('Unexpected receipt URL');
      return json(res,200,{url:url.href});
    }catch{return json(res,502,{error:'The receipt is temporarily unavailable.'});}
  }
  if(path!=='/api/billing/checkout'||req.method!=='POST')return json(res,404,{error:'Not found'});
  if(!user.verified_at)return json(res,428,{code:'EMAIL_VERIFICATION_REQUIRED',error:'Verify your email before paying for a MovieDetect membership.'});
  const {id,plan,currency,split,term=3}=await readBody(req);
  let order;
  if(typeof id==='string'){
    order=await memberById.get(id);
    if(!order||order.user_id!==user.id)return json(res,404,{error:'Membership not found.'});
  }else{
    if(!validPlan(plan,currency,split,term))return json(res,400,{error:'Select a valid plan and currency.'});
    const sandbox=Number(!stripeReady||stripeTestMode);
    order=await db.transaction(async tx=>{
      await tx.prepare('UPDATE users SET id=id WHERE id=?').run(user.id);
      const orders=await tx.prepare(memberWithPause+' WHERE m.user_id=? ORDER BY m.started DESC').all(user.id);
      const existing=orders.find(item=>{
        const status=describe(item);
        return item.plan===plan&&item.term===term&&item.currency===currency&&item.split===Number(split)&&item.sandbox===sandbox&&
          !(stripeReady&&item.simulated)&&!(!stripeReady&&item.hosted)&&
          (status.canPay||status.active||status.paused&&!status.expired);
      });
      if(existing)return existing;
      const key=randomUUID();
      await tx.prepare('INSERT INTO memberships (id,user_id,plan,currency,amount,split,started,sandbox,term) VALUES (?,?,?,?,?,?,?,?,?)')
        .run(key,user.id,plan,currency,storedAmount(plan,currency,term),Number(split),new Date().toISOString(),sandbox,term);
      return tx.prepare(memberWithPause+' WHERE m.id=?').get(key);
    });
  }
  if(order.paused_at)return json(res,409,{error:'Resume this membership before paying an installment.'});
  if(!describe(order).canPay) return json(res,409,{error:'No installment is due for this membership.'});
  if(stripeReady && Boolean(order.sandbox)===stripeTestMode&&!order.simulated){
    try {
      const url=await stripeSession(order,user);
      return url ? json(res,200,{url}) : json(res,200,{membership:describe(order),pending:true});
    }catch(error){
      console.warn('Stripe Checkout failed',error.code||error.type||error.name,error.param||'');
      return json(res,502,{error:'Checkout is temporarily unavailable.'});
    }
  }
  if(!order.sandbox||order.hosted)return json(res,503,{error:'This payment requires its original Stripe environment.'});
  if(stripeReady)return json(res,409,{error:'Start a new checkout to use Stripe. This is a simulated order.'});
  return json(res,200,{membership:await settle(order,order.paid,'sandbox:'+order.id+':'+order.paid)});
}
