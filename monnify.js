import { createHmac,timingSafeEqual } from 'node:crypto';
import { baseUrl } from './integrations.js';

const apiKey=process.env.MONNIFY_API_KEY;
const secret=process.env.MONNIFY_SECRET_KEY;
const contractCode=process.env.MONNIFY_CONTRACT_CODE;
export const monnifyTestMode=process.env.MONNIFY_MODE!=='live';
export const monnifyReady=Boolean(apiKey&&secret&&contractCode&&baseUrl);
const origin=monnifyTestMode?'https://sandbox.monnify.com':'https://api.monnify.com';
let login;

async function request(path,init){
  const response=await fetch(origin+path,{...init,signal:AbortSignal.timeout(12000)});
  const result=await response.json();
  if(!response.ok||result.requestSuccessful!==true)throw new Error('Monnify request failed (HTTP '+response.status+')');
  return result.responseBody;
}

function accessToken(){
  if(login?.expires>Date.now())return login.promise;
  const entry={expires:Date.now()+20000};
  entry.promise=request('/api/v1/auth/login',{method:'POST',headers:{
    Authorization:'Basic '+Buffer.from(apiKey+':'+secret).toString('base64')
  }}).then(body=>{
    if(typeof body?.accessToken!=='string')throw new Error('Monnify access token unavailable');
    entry.expires=Date.now()+Math.max(1,(Number(body.expiresIn)||300)-30)*1000;
    return body.accessToken;
  }).catch(error=>{if(login===entry)login=null;throw error;});
  login=entry;
  return entry.promise;
}

export async function initializeMonnify({reference,amount,description,user}){
  const token=await accessToken();
  const body=await request('/api/v1/merchant/transactions/init-transaction',{
    method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({amount:amount/100,customerName:user.name,customerEmail:user.email,
      paymentReference:reference,paymentDescription:description,currencyCode:'NGN',contractCode,
      redirectUrl:baseUrl+'/profile?payment=return'})
  });
  const url=new URL(body?.checkoutUrl);
  if(body.paymentReference!==reference||url.protocol!=='https:'||url.username||url.password||
    !url.hostname.endsWith('.monnify.com'))throw new Error('Unexpected Monnify checkout');
  return url.href;
}

export function validMonnifySignature(raw,value){
  if(!monnifyReady||typeof value!=='string'||!/^[a-fA-F0-9]{128}$/.test(value))return false;
  const expected=createHmac('sha512',secret).update(raw).digest();
  return timingSafeEqual(expected,Buffer.from(value,'hex'));
}

export async function monnifyTransaction(reference){
  const token=await accessToken();
  return request('/api/v2/merchant/transactions/query?'+new URLSearchParams({paymentReference:reference}),{
    headers:{Authorization:'Bearer '+token}
  });
}
