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

async function authRequest(path,{body,token}={}){
  const headers={Accept:'application/json',apikey:publishableKey};
  if(body)headers['Content-Type']='application/json';
  if(token)headers.Authorization='Bearer '+token;
  const response=await fetch(projectOrigin+'/auth/v1/'+path,{
    method:body?'POST':'GET',headers,body:body?JSON.stringify(body):undefined,
    redirect:'error',signal:AbortSignal.timeout(6000)
  });
  if(response.status===429||response.status>=500)throw new Error('Supabase Auth is temporarily unavailable');
  return {ok:response.ok,result:await response.json()};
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
      const codeChallenge=createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url');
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
