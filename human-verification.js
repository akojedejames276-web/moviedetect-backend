import { createHmac,timingSafeEqual } from 'node:crypto';

const siteKey=process.env.MOVIEDETECT_TURNSTILE_SITE_KEY;
const secret=process.env.MOVIEDETECT_TURNSTILE_SECRET_KEY;
const hostname=process.env.MOVIEDETECT_TURNSTILE_HOSTNAME||'moviedetectai.com.ng';

const configured=Boolean(siteKey&&secret);
export const humanSiteKey=configured&&siteKey!==secret&&/^[A-Za-z0-9_-]{1,32}$/.test(siteKey)?siteKey:null;

export async function verifyHuman(token,action){
  if(!configured)return true;
  if(!humanSiteKey)throw new Error('Turnstile is misconfigured.');
  if(typeof token!=='string'||!token||token.length>2048)return false;
  const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
    method:'POST',body:new URLSearchParams({secret,response:token}),signal:AbortSignal.timeout(5000)
  });
  if(!response.ok)throw new Error('Turnstile unavailable');
  const result=await response.json();
  const errors=result['error-codes']||[];
  const unavailable=errors.find(code=>['missing-input-secret','invalid-input-secret','internal-error'].includes(code));
  if(unavailable){
    console.warn('Turnstile Siteverify returned',unavailable);
    throw new Error('Turnstile unavailable');
  }
  return result.success===true&&result.action===action&&result.hostname===hostname;
}
const signupWindow=5*60*1000;
const signSignup=(email,expires)=>createHmac('sha256',secret).update(JSON.stringify(['moviedetect-firebase-signup',email,expires])).digest('hex');

export function issueSignupProof(email){
  if(!configured)return null;
  const expires=Date.now()+signupWindow;
  return expires+'.'+signSignup(email,expires);
}

export function validSignupProof(email,proof){
  if(!configured)return true;
  if(!humanSiteKey||typeof proof!=='string'||!/^\d{13}\.[a-f0-9]{64}$/.test(proof))return false;
  const [timestamp,signature]=proof.split('.');
  const expires=Number(timestamp);
  const now=Date.now();
  return expires>now&&expires<=now+signupWindow&&timingSafeEqual(Buffer.from(signature,'hex'),Buffer.from(signSignup(email,expires),'hex'));
}
