const siteKey=process.env.MOVIEDETECT_TURNSTILE_SITE_KEY;
const secret=process.env.MOVIEDETECT_TURNSTILE_SECRET_KEY;
const hostname=process.env.MOVIEDETECT_TURNSTILE_HOSTNAME||'moviedetect-web.onrender.com';

export const humanSiteKey=siteKey&&secret?siteKey:null;

export async function verifyHuman(token,action){
  if(!humanSiteKey)return true;
  if(typeof token!=='string'||!token||token.length>2048)return false;
  const response=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
    method:'POST',body:new URLSearchParams({secret,response:token}),signal:AbortSignal.timeout(5000)
  });
  if(!response.ok)throw new Error('Turnstile unavailable');
  const result=await response.json();
  return result.success===true&&result.action===action&&result.hostname===hostname;
}
