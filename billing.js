import { randomUUID } from 'node:crypto';
import { getUser } from './accounts.js';
import { db } from './database.js';
import { plans, prices } from './catalog.js';
import { initializeMonnify,monnifyReady,monnifyTestMode,monnifyTransaction,validMonnifySignature } from './monnify.js';

const planKeys=['free','movies','live','all','movies','all','movies'];
const subscriptionTiers=[{id:6,name:'Basic',usd:155,ngn:150000,regionalIndex:1},{id:4,name:'Standard',usd:399,regionalIndex:1},{id:5,name:'Premium',usd:699,regionalIndex:3}];
const billingTerms=[{months:1,discount:0},{months:3,discount:10},{months:12,discount:20}];
const memberWithPause=`SELECT m.*,p.paused_at,c.manual_reference,c.replaced_at,
 EXISTS(SELECT 1 FROM membership_payments mp WHERE mp.membership_id=m.id AND mp.provider_id LIKE 'sandbox:%') AS simulated,
 EXISTS(SELECT 1 FROM checkout_sessions cs WHERE cs.membership_id=m.id AND cs.step=m.paid AND cs.session_id NOT LIKE 'md-%') AS legacy_checkout
 FROM memberships m LEFT JOIN membership_pauses p ON p.membership_id=m.id
 LEFT JOIN membership_controls c ON c.membership_id=m.id`;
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
    const monthly=currency==='USD'?tier.usd:currency==='NGN'&&tier.ngn?tier.ngn:prices[currency][tier.regionalIndex];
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
    })),sandbox:!monnifyReady||monnifyTestMode,hosted:monnifyReady,checkoutCurrency:'NGN'};
}
function periodDate(order,months){
  return order.term===1?new Date(Date.parse(order.started)+months*30*86400000).toISOString():monthAfter(order.started,months);
}
function supportsMonnify(order){
  return order.currency==='NGN'&&Boolean(order.sandbox)===monnifyTestMode&&!order.simulated&&!order.legacy_checkout;
}
function replacementQuote(order){
  const {plan,term}=order;
  const split=Boolean(order.split);
  return order.paid===0&&validPlan(plan,'NGN',split,term)?{plan,term,split}:null;
}
function describe(order,now=new Date().toISOString()){
  const steps=order.split?3:1;
  const interval=order.term/steps;
  const accessUntil=periodDate(order,order.paid*interval);
  const nextDue=!order.manual_reference&&!order.replaced_at&&order.paid<steps?periodDate(order,order.paid*interval):null;
  const termOpen=now<periodDate(order,order.term);
  const paused=Boolean(order.paused_at);
  const replaced=Boolean(order.replaced_at);
  const manualPending=Boolean(order.manual_reference&&!order.paid&&!replaced);
  const paymentDue=!paused&&nextDue!==null&&now>=nextDue&&termOpen;
  const compatible=supportsMonnify(order);
  const newCheckout=paymentDue&&!compatible&&monnifyReady?replacementQuote(order):null;
  return {
    id:order.id,plan:membershipName(order.plan,order.term),currency:order.currency,term:order.term,
    planKey:planKeys[order.plan],paid:order.paid,steps,sandbox:Boolean(order.sandbox),
    active:!replaced&&!paused&&order.paid>0&&now<accessUntil,paused,replaced,manualPending,
    canPause:!replaced&&order.paid>0&&termOpen,expired:!manualPending&&!termOpen,accessUntil,nextDue,
    paymentDue,canPay:paymentDue&&compatible&&monnifyReady,newCheckout,
    requiresPaymentAssistance:paymentDue&&!compatible&&!newCheckout,
    amountDue:nextDue?stepAmount(order,order.paid):0
  };
}
export function billingReminders(memberships,now=Date.now()){
  const within=(value,days)=>{const time=Date.parse(value)-now;return time>0&&time<=days*86400000;};
  return memberships.flatMap(member=>{
    if(member.sandbox||member.replaced||member.expired||!member.paid)return [];
    const reminders=[];
    if(within(member.accessUntil,10))reminders.push({
      id:'expiry:'+member.id+':'+member.accessUntil,type:'expiry',plan:member.plan,date:member.accessUntil});
    if(!member.paused&&(member.paymentDue||within(member.nextDue,7)))reminders.push({
      id:'installment:'+member.id+':'+member.nextDue,type:'installment',plan:member.plan,date:member.nextDue,
      amount:member.amountDue,currency:member.currency});
    return reminders;
  });
}
export async function expiringMemberships(){
  const orders=await db.prepare(memberWithPause+' WHERE m.paid>0 AND m.sandbox=0 AND c.replaced_at IS NULL').all();
  return orders.flatMap(order=>billingReminders([describe(order)]).filter(alert=>alert.type==='expiry')
    .map(alert=>({...alert,userId:order.user_id}))).sort((a,b)=>a.date.localeCompare(b.date));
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
const adminApprovalPrefix='MD-ADMIN-';
function manualReference(value){
  const reference=typeof value==='string'?value.trim().toUpperCase():'';
  return /^[A-Z0-9][A-Z0-9 ._:/|#-]{2,119}$/.test(reference)&&
    !reference.startsWith(adminApprovalPrefix)&&!/^(?:MD-(?:TEST|LIVE)-|MNFY\|)/.test(reference)?reference:null;
}
const validManualPlan=(plan,currency,term)=>subscriptionTiers.some(tier=>tier.id===plan)&&validPlan(plan,currency,false,term);
const orderFor=(tx,id)=>tx.prepare(memberWithPause+' WHERE m.id=?').get(id);
const lockViewer=(tx,id)=>tx.prepare('SELECT id FROM users WHERE id=?'+(process.env.DATABASE_URL?' FOR NO KEY UPDATE':'')).get(id);

async function createManualOrder(tx,userId,{plan,currency,term,reference}){
  const id=randomUUID();
  await tx.prepare('INSERT INTO memberships (id,user_id,plan,currency,amount,split,started,sandbox,term) VALUES (?,?,?,?,?,0,?,0,?)')
    .run(id,userId,plan,currency,storedAmount(plan,currency,term),new Date().toISOString(),term);
  await tx.prepare('INSERT INTO membership_controls (membership_id,manual_reference) VALUES (?,?)').run(id,reference);
  return orderFor(tx,id);
}

async function requestManualMembership(user,{plan,currency,term,reference:entered}){
  const reference=manualReference(entered);
  if(!reference||!validManualPlan(plan,currency,term))
    return {status:400,error:'Choose a membership and enter a payment reference.'};
  return db.transaction(async tx=>{
    if(!await lockViewer(tx,user.id))return {status:404,error:'Viewer not found.'};
    const previous=await tx.prepare(memberWithPause+' WHERE m.user_id=? AND c.manual_reference=? AND c.replaced_at IS NULL ORDER BY m.started DESC LIMIT 1')
      .get(user.id,reference);
    if(previous){
      if(previous.plan!==plan||previous.currency!==currency||previous.term!==term)
        return {status:409,error:'This reference is already attached to a different membership request.'};
      return {status:200,membership:describe(previous)};
    }
    return {status:201,membership:describe(await createManualOrder(tx,user.id,{plan,currency,term,reference}))};
  });
}

export async function applyManualMembership({id,userId,plan,currency,term,reference:entered,confirmedOffline},onChange){
  const reference=manualReference(entered);
  const approval=typeof id==='string'&&/^[a-f0-9-]{36}$/.test(id);
  const adminConfirmed=approval&&confirmedOffline===true&&entered===undefined;
  const invalidReference={status:400,error:'Enter the reference from a confirmed offline payment. Verify Monnify payments in Billing.'};
  const duplicateReference={status:409,error:'This payment reference has already been recorded. Enter the unique reference from the confirmed receipt.'};
  if(approval){
    if(entered!==undefined&&!reference)return invalidReference;
    const pending=await memberById.get(id);
    if(!pending?.manual_reference)return {status:404,error:'Membership request not found.'};
    userId=pending.user_id;
  }else if(!Number.isSafeInteger(userId)||userId<1||(plan!==0&&!validManualPlan(plan,currency,term))){
    return {status:400,error:'Choose an existing viewer, a plan, and an access period.'};
  }else if(plan!==0&&!reference){
    return invalidReference;
  }
  try{
    return await db.transaction(async tx=>{
      if(!await lockViewer(tx,userId))return {status:404,error:'Viewer not found.'};
      let order=approval?await orderFor(tx,id):null;
      if(approval){
        if(!order?.manual_reference||order.replaced_at)return {status:409,error:'This membership request has been replaced.'};
        if(order.paid){
          if(reference&&reference!==order.manual_reference)return {status:409,error:'This request has already been approved with a different reference.'};
          return {status:200,membership:describe(order)};
        }
      }
      const submittedReference=order?.manual_reference;
      const paidReference=adminConfirmed?adminApprovalPrefix+order.id.toUpperCase():reference||submittedReference;
      if(order||plan!==0){
        const paymentId='manual:'+paidReference;
        const used=await tx.prepare('SELECT membership_id FROM membership_payments WHERE provider_id=?').get(paymentId);
        if(used){
          const existing=await orderFor(tx,used.membership_id);
          if(!approval&&Number(existing?.user_id)===userId&&existing.plan===plan&&existing.currency===currency&&existing.term===term&&
            !existing.replaced_at&&!describe(existing).expired)
            return {status:200,membership:describe(existing)};
          return duplicateReference;
        }
        order??=await createManualOrder(tx,userId,{plan,currency,term,reference:paidReference});
        if(!await recordPayment(tx,order,0,paymentId))
          throw Object.assign(new Error('Payment reference already recorded'),{code:'MANUAL_PAYMENT_CONFLICT'});
        if(submittedReference&&submittedReference!==paidReference)
          await tx.prepare('UPDATE membership_controls SET manual_reference=? WHERE membership_id=?').run(paidReference,order.id);
      }
      const previous=await tx.prepare(memberWithPause+' WHERE m.user_id=? AND m.sandbox=0 AND c.replaced_at IS NULL').all(userId);
      const replace=tx.prepare(`INSERT INTO membership_controls (membership_id,replaced_at) VALUES (?,?)
        ON CONFLICT(membership_id) DO UPDATE SET replaced_at=excluded.replaced_at`);
      const now=new Date().toISOString();
      for(const item of previous){
        if(item.id!==order?.id&&!describe(item,now).expired)await replace.run(item.id,now);
      }
      const result=order?describe(await orderFor(tx,order.id)):null;
      await onChange(tx,approval?'Approved manual membership':order?'Assigned '+result.plan+' membership':'Changed membership to Free',
        'Viewer #'+userId+(order?' · '+order.id:'')+
        (submittedReference&&submittedReference!==paidReference?' · Submitted reference '+submittedReference+
          (adminConfirmed?' · Admin confirmation ':' · Confirmed reference ')+paidReference:''));
      return {status:200,membership:result};
    });
  }catch(error){
    if(error.code==='MANUAL_PAYMENT_CONFLICT')return duplicateReference;
    throw error;
  }
}
const pending = new Map();
function paymentReference(order,step){
  return 'md-'+(order.sandbox?'test':'live')+'-'+order.id+'-'+step;
}
function matchedMonnifyPayment(payment,order,step){
  const amount=String(payment?.amountPaid);
  const minor=/^\d+(?:\.\d{1,2})?$/.test(amount)?Math.round(Number(amount)*100):NaN;
  return payment?.paymentReference===paymentReference(order,step)&&payment.paymentStatus==='PAID'&&
    (payment.currencyCode||payment.currency)==='NGN'&&minor===stepAmount(order,step)&&
    typeof payment.transactionReference==='string'&&payment.transactionReference.length>0&&payment.transactionReference.length<=150
    ?'monnify:'+payment.transactionReference:null;
}
async function monnifySession(order,user){
  const step=order.paid;
  const reference=paymentReference(order,step);
  if(pending.has(reference))return pending.get(reference);
  const initialize=(async()=>{
    const previous=(await sessionByStep.get(order.id,step))?.session_id;
    if(previous?.startsWith(reference+'|'))return previous.slice(reference.length+1);
    if(previous&&previous!==reference)throw new Error('Previous checkout belongs to another payment provider');
    if(!previous)await db.prepare('INSERT INTO checkout_sessions VALUES (?,?,?) ON CONFLICT DO NOTHING').run(order.id,step,reference);
    const current=(await sessionByStep.get(order.id,step))?.session_id;
    if(current?.startsWith(reference+'|'))return current.slice(reference.length+1);
    if(current!==reference)throw new Error('Unexpected checkout reference');
    const url=await initializeMonnify({reference,amount:stepAmount(order,step),
      description:'MovieDetectAI '+membershipName(order.plan,order.term),user});
    await saveSession.run(order.id,step,reference+'|'+url);
    return url;
  })();
  pending.set(reference,initialize);
  try{return await initialize;}finally{pending.delete(reference);}
}
async function recordPayment(tx,order,step,providerId){
  const fresh=await tx.prepare('SELECT paid,started FROM memberships WHERE id=?').get(order.id);
  if(fresh?.paid!==step)return false;
  const inserted=await tx.prepare('INSERT INTO membership_payments VALUES (?,?,?) ON CONFLICT DO NOTHING RETURNING step')
    .get(order.id,step,providerId);
  if(!inserted)return false;
  const paidAt=new Date().toISOString();
  await tx.prepare('UPDATE memberships SET paid=paid+1,started=? WHERE id=? AND paid=?').run(step===0?paidAt:fresh.started,order.id,step);
  await tx.prepare('INSERT INTO payment_record_dates VALUES (?,?,?)').run(order.id,step,paidAt);
  return true;
}
export async function verifyMembershipPayment(id,onChange,expectedStep){
  if(!monnifyReady)return {status:503,error:'Monnify checkout is awaiting configuration.'};
  const order=typeof id==='string'?await memberById.get(id):null;
  if(!order||order.manual_reference)return {status:404,error:'Monnify order not found.'};
  if(order.currency!=='NGN'||Boolean(order.sandbox)!==monnifyTestMode)
    return {status:409,error:'This order belongs to a different payment environment.'};
  const step=order.paid;
  if(expectedStep!==undefined&&expectedStep<step)return {status:200,membership:describe(order)};
  if(expectedStep!==undefined&&expectedStep!==step)return {status:409,error:'This installment is not due yet.'};
  if(step>=(order.split?3:1))return {status:200,membership:describe(order)};
  const reference=paymentReference(order,step);
  const checkout=await sessionByStep.get(order.id,step);
  if(checkout?.session_id.split('|')[0]!==reference)return {status:409,error:'No Monnify checkout is recorded for this payment.'};
  let payment;
  try{payment=await monnifyTransaction(reference);}
  catch{return {status:502,error:'Monnify could not verify this transaction. Try again.'};}
  const providerId=matchedMonnifyPayment(payment,order,step);
  if(!providerId)return {status:409,error:'Monnify has not confirmed the expected payment.'};
  return db.transaction(async tx=>{
    const recorded=await recordPayment(tx,order,step,providerId);
    const current=await orderFor(tx,order.id);
    if(!recorded&&current.paid===step)return {status:409,error:'This transaction is already recorded against another order.'};
    if(recorded&&onChange)await onChange(tx);
    return {status:200,membership:describe(current)};
  });
}
export async function billingNotices(userId){
  const orders=await memberByUser.all(userId);
  const reminders=billingReminders(orders.map(order=>describe(order)));
  const payments=await db.prepare(`SELECT p.membership_id,p.step FROM membership_payments p
    JOIN memberships m ON m.id=p.membership_id
    JOIN payment_record_dates d ON d.membership_id=p.membership_id AND d.step=p.step
    WHERE m.user_id=? AND m.sandbox=0 AND d.paid_at>? ORDER BY d.paid_at DESC LIMIT 10`)
    .all(userId,new Date(Date.now()-86400000).toISOString());
  return {reminders,payments:payments.map(payment=>{
    const order=orders.find(item=>item.id===payment.membership_id);
    return {id:payment.membership_id+':'+payment.step,plan:membershipName(order.plan,order.term)};
  })};
}
export async function billingApi(req,res,path,readBody,readRaw,json){
  if(path==='/api/billing/monnify/webhook'&&req.method==='POST'){
    if(!monnifyReady)return json(res,503,{error:'Monnify is not configured.'});
    const raw=await readRaw(req,1048576);
    const signature=req.headers['monnify-signature'];
    const unsignedSandbox=monnifyTestMode&&signature===undefined;
    if(!unsignedSandbox&&!validMonnifySignature(raw,signature))return json(res,400,{error:'Invalid webhook signature.'});
    let event;
    try{event=JSON.parse(raw);}catch{return json(res,400,{error:'Invalid webhook payload.'});}
    if(event?.eventType==='SUCCESSFUL_TRANSACTION'){
      const transaction=event.eventData;
      const reference=transaction?.paymentReference;
      const parts=typeof reference==='string'&&/^md-(test|live)-([a-f0-9-]{36})-([0-2])$/.exec(reference);
      if(parts){
        const order=await memberById.get(parts[2]);
        const step=Number(parts[3]);
        if(order&&Boolean(order.sandbox)===monnifyTestMode&&reference===paymentReference(order,step)&&
          step<(order.split?3:1)&&order.currency==='NGN'){
          const checkout=await sessionByStep.get(order.id,step);
          if(!checkout)return json(res,503,{error:'Checkout is still being recorded.'});
          if(checkout.session_id.split('|')[0]!==reference)return json(res,200,{received:true});
          let payment=transaction;
          if(unsignedSandbox){
            try{payment=await monnifyTransaction(reference);}
            catch{return json(res,503,{error:'Sandbox transaction verification is temporarily unavailable.'});}
          }
          const providerId=matchedMonnifyPayment(payment,order,step);
          if(providerId)await db.transaction(tx=>recordPayment(tx,order,step,providerId));
        }
      }
    }
    return json(res,200,{received:true});
  }
  const user=await getUser(req);
  if(!user)return json(res,401,{error:'Sign in to manage a membership.'});
  if(path==='/api/billing/manual-request'&&req.method==='POST'){
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected JSON.'});
    const {status,...result}=await requestManualMembership(user,await readBody(req)||{});
    return json(res,status,result);
  }
  if(path==='/api/billing/confirm'&&req.method==='POST'){
    const {id,step}=await readBody(req);
    if(typeof id!=='string'||!/^[a-f0-9-]{36}$/.test(id)||!Number.isInteger(step)||step<0||step>2)return json(res,400,{error:'Choose a checkout.'});
    const order=await memberById.get(id);
    if(!order||Number(order.user_id)!==Number(user.id))return json(res,404,{error:'Checkout not found.'});
    const {status,...result}=await verifyMembershipPayment(id,undefined,step);
    return json(res,status,result);
  }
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
      return {id:order.id+':'+record.step,plan:membershipName(order.plan,order.term), installment:order.split?record.step+1:null,
        paidAt:record.paid_at, amount:stepAmount(order,record.step),currency:order.currency,
        manual:record.provider_id.startsWith('manual:'),sandbox:Boolean(order.sandbox)};
    });
    return json(res,200,{memberships,payments,reminders:billingReminders(memberships)});
  }
  if(path==='/api/billing/pause'&&req.method==='POST'){
    const {id,paused}=await readBody(req);
    if(typeof id!=='string'||typeof paused!=='boolean')return json(res,400,{error:'Choose a membership and pause or resume.'});
    const {status,...result}=await changeMembershipPause(id,paused,{ownerId:user.id});
    return json(res,status,result);
  }
  if(path!=='/api/billing/checkout'||req.method!=='POST')return json(res,404,{error:'Not found'});
  if(!user.verified_at)return json(res,428,{code:'EMAIL_VERIFICATION_REQUIRED',error:'Verify your email before paying for a MovieDetect membership.'});
  if(!monnifyReady)return json(res,503,{error:'Monnify checkout is awaiting configuration.'});
  const {id,plan,currency,split,term=3}=await readBody(req);
  let order;
  if(typeof id==='string'){
    order=await memberById.get(id);
    if(!order||order.user_id!==user.id)return json(res,404,{error:'Membership not found.'});
  }else{
    if(currency!=='NGN')return json(res,400,{error:'Monnify checkout is available in Nigerian naira (NGN).'});
    if(!validPlan(plan,currency,split,term))return json(res,400,{error:'Select a valid plan and currency.'});
    const sandbox=Number(!monnifyReady||monnifyTestMode);
    order=await db.transaction(async tx=>{
      await tx.prepare('UPDATE users SET id=id WHERE id=?').run(user.id);
      const orders=await tx.prepare(memberWithPause+' WHERE m.user_id=? ORDER BY m.started DESC').all(user.id);
      const existing=orders.find(item=>{
        const status=describe(item);
        return item.plan===plan&&item.term===term&&item.currency===currency&&item.split===Number(split)&&item.sandbox===sandbox&&
          supportsMonnify(item)&&!item.manual_reference&&!item.replaced_at&&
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
  const membership=describe(order);
  if(!membership.paymentDue)return json(res,409,{error:'No installment is due for this membership.'});
  if(!membership.canPay)return json(res,409,{code:'MONNIFY_ORDER_INCOMPATIBLE',newCheckout:membership.newCheckout,
    error:membership.newCheckout?'Start a new Monnify checkout for this plan.':'Contact support for help paying this installment.'});
  try{return json(res,200,{id:order.id,step:order.paid,url:await monnifySession(order,user)});}
  catch(error){
    console.warn('Monnify checkout failed:',error.message);
    if(/authentication failed/i.test(error.message||''))
      return json(res,502,{code:'MONNIFY_SANDBOX_AUTH_FAILED',error:'Monnify sandbox credentials were rejected. Update MONNIFY_API_KEY and MONNIFY_SECRET_KEY in Render with your sandbox credentials.'});
    return json(res,502,{error:'Monnify checkout is temporarily unavailable.'});
  }
}
