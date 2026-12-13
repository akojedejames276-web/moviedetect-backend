import { createHmac,timingSafeEqual } from 'node:crypto';
import { baseUrl } from './integrations.js';

const apiKey=process.env.MONNIFY_API_KEY?.trim();
const secret=process.env.MONNIFY_SECRET_KEY?.trim();
const contractCode=process.env.MONNIFY_CONTRACT_CODE?.trim();
export const monnifyTestMode=process.env.MONNIFY_MODE?.trim()!=='live';
export const monnifyReady=Boolean(apiKey&&secret&&contractCode&&baseUrl);
const origin=monnifyTestMode?'https://sandbox.monnify.com':'https://api.monnify.com';
let login;

async function request(operation,path,init){
  const response=await fetch(origin+path,{...init,headers:{Accept:'application/json',...init.headers},signal:AbortSignal.timeout(12000)});
  const result=await response.json().catch(()=>null);
  if(!response.ok||result?.requestSuccessful!==true){
    const mode=monnifyTestMode?'sandbox':'live';
    throw Object.assign(new Error('Monnify '+mode+' '+operation+' failed (HTTP '+response.status+')'),{status:response.status});
  }
  return result.responseBody;
}

function accessToken(){
  if(login?.expires>Date.now())return login.promise;
  const entry={expires:Date.now()+20000};
  entry.promise=request('authentication','/api/v1/auth/login',{method:'POST',headers:{
    Authorization:'Basic '+Buffer.from(apiKey+':'+secret).toString('base64'),'Content-Type':'application/json'
  }}).then(body=>{
    if(typeof body?.accessToken!=='string')throw new Error('Monnify access token unavailable');
    entry.expires=Date.now()+Math.max(1,(Number(body.expiresIn)||300)-30)*1000;
    return body.accessToken;
  }).catch(error=>{if(login===entry)login=null;throw error;});
  login=entry;
  return entry.promise;
}

async function authenticatedRequest(operation,path,init){
  const cached=accessToken();
  const send=token=>request(operation,path,{...init,headers:{...init.headers,Authorization:'Bearer '+token}});
  const token=await cached;
  try{return await send(token);}
  catch(error){
    if(error.status!==401)throw error;
    if(login?.promise===cached)login=null;
    return send(await accessToken());
  }
}

export async function initializeMonnify({reference,amount,description,user}){
  const body=await authenticatedRequest('checkout initialization','/api/v1/merchant/transactions/init-transaction',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({amount:amount/100,customerName:user.name,customerEmail:user.email,
      paymentReference:reference,paymentDescription:description,currencyCode:'NGN',contractCode,
      redirectUrl:baseUrl+'/profile?payment=return&order='+encodeURIComponent(reference.slice(8,-2))+'&step='+reference.at(-1)})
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
  return authenticatedRequest('transaction verification','/api/v2/merchant/transactions/query?'+new URLSearchParams({paymentReference:reference}),{});
}
