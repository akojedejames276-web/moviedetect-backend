import { createHash,randomBytes } from 'node:crypto';
import { baseUrl } from './integrations.js';

const publishableKey=process.env.MOVIEDETECT_SUPABASE_PUBLISHABLE_KEY?.trim();
const projectOrigin=(()=>{
  try{
    const url=new URL(process.env.MOVIEDETECT_SUPABASE_URL);
    if(url.protocol==='https:'&&!url.username&&!url.password&&url.pathname==='/'&&!url.search&&!url.hash)return url.origin;
  }catch{}
  return null;
})();
export const supabaseAuthReady=Boolean(projectOrigin&&baseUrl&&/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey||''));

async function authRequest(path,{body,token,method=body?'POST':'GET'}={}){
  const headers={Accept:'application/json',apikey:publishableKey};
  if(body)headers['Content-Type']='application/json';
  if(token)headers.Authorization='Bearer '+token;
  const response=await fetch(projectOrigin+'/auth/v1/'+path,{
    method,headers,body:body?JSON.stringify(body):undefined,
    redirect:'error',signal:AbortSignal.timeout(6000)
  });
  if(response.status===429||response.status>=500)throw new Error('Supabase Auth is temporarily unavailable');
  return {ok:response.ok,result:await response.json().catch(()=>({}))};
}

const pkceChallenge=verifier=>createHash('sha256').update(verifier).digest('base64url');
const recoveryUnavailable={status:503,error:'Supabase password recovery is temporarily unavailable.'};
const invalidRecovery={status:400,error:'This recovery link is invalid or has expired. Request a new link in this browser.'};

export async function startSupabaseRecovery(email){
  if(!supabaseAuthReady)return recoveryUnavailable;
  const verifier=randomBytes(32).toString('base64url');
  const redirect=new URLSearchParams({redirect_to:baseUrl+'/reset-password?provider=supabase'});
  try{
    const {ok}=await authRequest('recover?'+redirect,{body:{email,
      code_challenge:pkceChallenge(verifier),code_challenge_method:'s256'}});
    return ok?{status:200,verifier}:recoveryUnavailable;
  }catch{return recoveryUnavailable;}
}

export async function completeSupabaseRecovery({code,verifier,password}){
  if(!supabaseAuthReady)return recoveryUnavailable;
  if(typeof code!=='string'||!/^[A-Za-z0-9_-]{16,128}$/.test(code)||
    typeof verifier!=='string'||!/^[A-Za-z0-9_-]{43}$/.test(verifier))return invalidRecovery;
  try{
    const {ok,result}=await authRequest('token?grant_type=pkce',{body:{auth_code:code,code_verifier:verifier}});
    if(!ok||typeof result.access_token!=='string'||!result.access_token)return invalidRecovery;
    const update=await authRequest('user',{method:'PUT',token:result.access_token,body:{password}});
    if(!update.ok)return {status:400,error:'Supabase could not accept that password. Request a new link and choose a different password.'};
    return {status:200,reset:true,uid:update.result.id};
  }catch{return recoveryUnavailable;}
}

let authSettings;
function confirmationEnabled(){
  if(authSettings?.until>Date.now())return authSettings.promise;
  const entry={until:Date.now()+60000};
  entry.promise=authRequest('settings').then(({ok,result})=>
    ok&&result.external?.email===true&&result.mailer_autoconfirm===false
  ).catch(error=>{
    if(authSettings===entry)authSettings=null;
    throw error;
  });
  authSettings=entry;
  return entry.promise;
}

export async function supabasePasswordAuth({email,password,name,signup}){
  if(!supabaseAuthReady)return {status:503,error:'Supabase sign-in is awaiting configuration.'};
  try{
    if(!await confirmationEnabled())return {status:503,error:'Supabase email confirmation is unavailable.'};
    if(signup){
      // Email confirmation returns to sign-in. MovieDetect creates its session after password sign-in.
      const codeChallenge=pkceChallenge(randomBytes(32).toString('base64url'));
      const redirect=new URLSearchParams({redirect_to:baseUrl+'/signin?provider=supabase'});
      const {ok}=await authRequest('signup?'+redirect,{body:{
        email,password,data:{name},code_challenge:codeChallenge,code_challenge_method:'s256'
      }});
      return ok?{status:202,verificationRequired:true}:{status:400,error:'Supabase could not start signup. Check the details and try again.'};
    }
    const login=await authRequest('token?grant_type=password',{body:{email,password}});
    if(!login.ok||typeof login.result.access_token!=='string'||!login.result.access_token)
      return {status:401,error:'Check your Supabase email, password, and email confirmation.'};
    const {ok,result:user}=await authRequest('user',{token:login.result.access_token});
    if(!ok||typeof user.id!=='string'||!/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(user.id)||
      typeof user.email!=='string'||user.email.toLowerCase()!==email||!Number.isFinite(Date.parse(user.email_confirmed_at)))
      return {status:401,error:'Verify your Supabase email and try again.'};
    if(user.factors?.some(factor=>factor.status==='verified'))
      return {status:403,error:'Use your existing MovieDetect sign-in for this multi-factor Supabase account.'};
    const profileName=user.user_metadata?.name;
    return {status:200,identity:{uid:user.id.toLowerCase(),email,name:typeof profileName==='string'?profileName.trim().slice(0,100):''}};
  }catch{return {status:503,error:'Supabase sign-in is temporarily unavailable.'};}
}
