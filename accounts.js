import { indexedTitle } from './catalog-index.js';
import { tvmazeCatalogTitle } from './tvmaze.js';
import { issueSignupProof,validSignupProof,verifyHuman } from './human-verification.js';
import { firebaseIdentity,webConfig } from './firebase-service.js';
import { startSupabaseRecovery,completeSupabaseRecovery,supabasePasswordAuth } from './supabase-auth.js';
import { db } from './database.js';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { baseUrl,emailReady,sendEmail,supportReady } from './integrations.js';
const hashPassword = promisify(scrypt);
const digest = token => createHash('sha256').update(token).digest('hex');
const cookieName = 'moviedetect_session';
const recoveryCookieName='moviedetect_supabase_recovery';
const tokenFrom = (req,name=cookieName) => req.headers.cookie?.split(';').map(value=>value.trim()).find(value=>value.startsWith(name+'='))?.slice(name.length+1);
const lifetime = 7*86400000;
const validEmail = value => typeof value==='string' && value.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
function validAvatar(value){
  if(typeof value!=='string'||value.length>90000||!/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value))return false;
  const bytes=Buffer.from(value.slice(23),'base64');
  return bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217;
}
const publicUser = row => row ? { id:row.id,name:row.name,email:row.email,saved:JSON.parse(row.saved),avatar:row.avatar||'',theme:row.theme||null,installmentReminders:Boolean(row.installment_reminders),emailVerified:Boolean(row.verified_at) } : null;
export const playbackAgreementVersion='2026-12-08';
export const requirePlaybackAgreement=!process.env.DATABASE_URL||process.env.MOVIEDETECT_REQUIRE_PLAYBACK_AGREEMENT==='1';
export async function playbackOnboarding(user){
  if(!requirePlaybackAgreement)return {code:'PLAYBACK_AGREEMENT_UNAVAILABLE',error:'Playback agreement recording is temporarily unavailable.'};
  const accepted=await db.prepare('SELECT accepted_at FROM playback_agreements WHERE user_id=? AND version=?')
    .get(user.id,playbackAgreementVersion);
  if(!accepted)return {code:'PLAYBACK_AGREEMENT_REQUIRED',error:'Read and accept the playback agreement to continue.',version:playbackAgreementVersion};
  return null;
}
const accountControls=Boolean(process.env.MOVIEDETECT_ADMIN_EMAILS?.trim());
async function isSuspended(id){
  return accountControls&&Boolean(await db.prepare("SELECT item_id FROM admin_resolution WHERE queue='account-suspension' AND item_id=?").get(id));
}
export async function getUser(req) {
  const token = tokenFrom(req);
  if (!token) return null;
  const firebaseJoin=webConfig?' LEFT JOIN firebase_accounts f ON f.user_id=users.id':'';
  const firebaseFields=webConfig?',f.uid AS firebase_uid':'';
  return (await db.prepare('SELECT users.*,avatar,theme,installment_reminders,verified_at'+firebaseFields+
    ' FROM sessions JOIN users ON users.id=sessions.user_id LEFT JOIN account_profiles ON account_profiles.user_id=users.id'+firebaseJoin+
    ' WHERE sessions.token=? AND expires>?'+(accountControls?
      " AND NOT EXISTS (SELECT 1 FROM admin_resolution WHERE queue='account-suspension' AND item_id=users.id)":''))
    .get(digest(token),Date.now())) || null;
}
const cookie = (value,age,req) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${req.headers['x-forwarded-proto']==='https'?' ; Secure':''}`;
const recoveryCookie=(value,age,req)=>`${recoveryCookieName}=${value}; Path=/api/auth/reset; HttpOnly; SameSite=Strict; Max-Age=${age}${req.headers['x-forwarded-proto']==='https'?'; Secure':''}`;
async function beginSession(req,res,id) {
  const oldToken = tokenFrom(req);
  if (oldToken) await db.prepare('DELETE FROM sessions WHERE token=?').run(digest(oldToken));
  await db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
  const token = randomBytes(32).toString('hex');
  await db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token),id,Date.now()+lifetime);
  res.setHeader('Set-Cookie',cookie(token,lifetime/1000,req));
}
async function supabaseAccount({uid,email,name},current){
  if(current&&current.email!==email)return null;
  const linkConflict=new Error('Supabase identity link conflict');
  return db.transaction(async tx=>{
    const linked=await tx.prepare('SELECT u.id,u.email FROM supabase_accounts s JOIN users u ON u.id=s.user_id WHERE s.uid=?').get(uid);
    if(linked)return linked.email===email?linked.id:null;
    let account=await tx.prepare('SELECT id FROM users WHERE email=?').get(email);
    if(account&&current?.id!==account.id)return null;
    if(!account){
      account=await tx.prepare('INSERT INTO users (email,name,salt,password) VALUES (?,?,?,?) ON CONFLICT DO NOTHING RETURNING id')
        .get(email,name||'MovieDetect viewer',randomBytes(16).toString('hex'),randomBytes(64).toString('hex'));
      if(!account)return null;
    }
    const link=await tx.prepare('INSERT INTO supabase_accounts (uid,user_id) VALUES (?,?) ON CONFLICT DO NOTHING RETURNING user_id')
      .get(uid,account.id);
    if(!link)throw linkConflict;
    await tx.prepare('INSERT INTO account_profiles (user_id,verified_at) VALUES (?,?) ON CONFLICT (user_id) DO UPDATE SET verified_at=excluded.verified_at')
      .run(account.id,new Date().toISOString());
    return link.user_id;
  }).catch(error=>{
    if(error===linkConflict)return null;
    throw error;
  });
}
export async function accountApi(req,res,path,readBody,json,titles) {
  if(path==='/api/auth/firebase/config'&&req.method==='GET')return json(res,200,{config:webConfig||null});
  if(path==='/api/auth/firebase/session'&&req.method==='POST'){
    if(!webConfig)return json(res,503,{error:'Firebase is awaiting configuration.'});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected a JSON request.'});
    const {idToken,registration=false,signupProof}=await readBody(req);
    const identity=await firebaseIdentity(idToken,{allowPendingEmail:registration===true});
    if(!identity)return json(res,401,{error:'Verify your email or sign in again with Firebase.'});
    if(identity.pending&&(!validEmail(identity.email)||!validSignupProof(identity.email,signupProof)))
      return json(res,400,{error:'Complete the human verification and submit the signup form again.'});
    const current=await getUser(req);
    const {uid,email,emailVerified,pending,name}=identity;
    const linkConflict=new Error('Firebase identity link conflict');
    const userId=await db.transaction(async tx=>{
      const linked=await tx.prepare(`SELECT u.id,u.email,p.verified_at FROM firebase_accounts f
        JOIN users u ON u.id=f.user_id LEFT JOIN account_profiles p ON p.user_id=u.id WHERE f.uid=?`).get(uid);
      if(linked){
        if(!linked.verified_at&&linked.email!==email&&!linked.email.endsWith('@firebase.invalid'))return null;
        if(emailVerified&&linked.email===email&&!linked.verified_at)
          await tx.prepare('INSERT INTO account_profiles (user_id,verified_at) VALUES (?,?) ON CONFLICT (user_id) DO UPDATE SET verified_at=excluded.verified_at')
            .run(linked.id,new Date().toISOString());
        return linked.id;
      }
      const address=email||'phone-'+digest(uid)+'@firebase.invalid';
      let account=await tx.prepare('SELECT id FROM users WHERE email=?').get(address);
      if(account&&(!emailVerified||current?.id!==account.id))return null;
      if(!account){
        const display=(typeof name==='string'&&name.trim().slice(0,100))||'MovieDetect viewer';
        account=await tx.prepare('INSERT INTO users (email,name,salt,password) VALUES (?,?,?,?) ON CONFLICT DO NOTHING RETURNING id')
          .get(address,display,randomBytes(16).toString('hex'),randomBytes(64).toString('hex'));
        if(!account)return null;
      }
      const row=await tx.prepare('INSERT INTO firebase_accounts (uid,user_id) VALUES (?,?) ON CONFLICT DO NOTHING RETURNING user_id').get(uid,account.id);
      if(!row)throw linkConflict;
      if(emailVerified)await tx.prepare('INSERT INTO account_profiles (user_id,verified_at) VALUES (?,?) ON CONFLICT (user_id) DO UPDATE SET verified_at=excluded.verified_at')
        .run(account.id,new Date().toISOString());
      return row.user_id;
    }).catch(error=>{
      if(error===linkConflict)return null;
      throw error;
    });
    if(!userId)return json(res,409,{error:'Sign in to your existing MovieDetect account first, then return here to link Firebase using the same verified email.'});
    if(await isSuspended(userId))return json(res,403,{error:'This MovieDetectAI account is suspended.'});
    if(pending)return json(res,200,{verificationRequired:true});
    await beginSession(req,res,userId);
    return json(res,200,{signedIn:true});
  }
  if (path==='/api/auth/me' && req.method==='GET') return json(res,200,{user:publicUser(await getUser(req))});
  if (path==='/api/watchlist' && req.method==='GET') {
    const user=await getUser(req);
    return user ? json(res,200,{saved:JSON.parse(user.saved)}) : json(res,401,{error:'Sign in to open your account watchlist.'});
  }
  if (req.method!=='POST') return json(res,404,{error:'Not found'});
  const humanAction=path==='/api/auth/signup'?'signup':path==='/api/auth/signin'?'signin':null;
  let accountFields;
  if(humanAction){
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected a JSON request.'});
    accountFields=await readBody(req);
    try{
      if(!await verifyHuman(accountFields.humanToken,humanAction))
        return json(res,400,{error:'Complete the human verification and try again.'});
    }catch{return json(res,503,{error:'Human verification is temporarily unavailable.'});}
    if(humanAction==='signup'&&accountFields.provider==='firebase'){
      if(!webConfig)return json(res,503,{error:'Firebase is awaiting configuration.'});
      const email=typeof accountFields.email==='string'?accountFields.email.trim().toLowerCase():'';
      if(accountFields.email!==undefined&&!validEmail(email))return json(res,400,{error:'Enter a valid email address.'});
      return json(res,200,email?{humanVerified:true,signupProof:issueSignupProof(email)}:{humanVerified:true});
    }
  }
  if(path==='/api/auth/playback-agreement'){
    if(!requirePlaybackAgreement)return json(res,503,{error:'Playback agreement recording is awaiting database setup.'});
    if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected a JSON request.'});
    const user=await getUser(req);
    if(!user)return json(res,401,{error:'Sign in to accept the playback agreement.'});
    const {version}=await readBody(req);
    if(version!==playbackAgreementVersion)return json(res,409,{error:'The playback agreement changed. Open the title again to read the current version.'});
    await db.prepare('INSERT INTO playback_agreements (user_id,version,accepted_at) VALUES (?,?,?) ON CONFLICT DO NOTHING')
      .run(user.id,version,new Date().toISOString());
    return json(res,200,{accepted:true,version});
  }
  if(path==='/api/auth/verification/confirm'){
    const {token}=await readBody(req);
    if(typeof token!=='string'||!/^[a-f0-9]{64}$/.test(token))return json(res,400,{error:'Open a valid verification link.'});
    const verified=await db.transaction(async tx=>{
      const row=await tx.prepare('DELETE FROM email_verifications WHERE token=? AND expires>? RETURNING user_id').get(digest(token),Date.now());
      if(!row)return false;
      await tx.prepare('INSERT INTO account_profiles (user_id,verified_at) VALUES (?,?) ON CONFLICT(user_id) DO UPDATE SET verified_at=excluded.verified_at').run(row.user_id,new Date().toISOString());
      return true;
    });
    return verified?json(res,200,{verified:true}):json(res,400,{error:'This verification link expired or was already used.'});
  }
  if(path==='/api/auth/profile'||path==='/api/auth/verification/request'){
    const user=await getUser(req);
    if(!user)return json(res,401,{error:'Sign in to manage your profile.'});
    if(path.endsWith('/request')){
      if(user.verified_at)return json(res,200,{requested:false,verified:true});
      if(!emailReady||!baseUrl)return json(res,503,{error:'Verification email is not configured.'});
      const now=Date.now();
      const token=randomBytes(32).toString('hex');
      const key=digest(token);
      const expires=now+30*60000;
      const issued=await db.prepare(`INSERT INTO email_verifications (user_id,token,expires) VALUES (?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET token=excluded.token,expires=excluded.expires
        WHERE email_verifications.expires<=? RETURNING user_id`).get(user.id,key,expires,expires-60000);
      if(!issued)return json(res,429,{error:'Wait a minute before requesting another link.'});
      try{await sendEmail(user.email,'Verify your MovieDetect email','Verify your email within 30 minutes: '+baseUrl+'/verify-email#'+token);}
      catch{
        await db.prepare('DELETE FROM email_verifications WHERE token=?').run(key);
        return json(res,502,{error:'Unable to send verification email. Try again.'});
      }
      return json(res,200,{requested:true});
    }
    const {name,theme,installmentReminders,avatar}=await readBody(req,100000);
    if(typeof name!=='string'||!name.trim()||name.length>100||!['light','dark'].includes(theme)||typeof installmentReminders!=='boolean')
      return json(res,400,{error:'Enter a name and valid profile preferences.'});
    if(avatar!==undefined&&avatar!==''&&!validAvatar(avatar))
      return json(res,400,{error:'Choose a supported profile picture.'});
    await db.transaction(async tx=>{
      await tx.prepare('UPDATE users SET name=? WHERE id=?').run(name.trim(),user.id);
      await tx.prepare(`INSERT INTO account_profiles (user_id,avatar,theme,installment_reminders)
        VALUES (?,COALESCE(?,''),?,?) ON CONFLICT(user_id) DO UPDATE SET
        avatar=COALESCE(?,account_profiles.avatar),theme=excluded.theme,installment_reminders=excluded.installment_reminders`)
        .run(user.id,avatar??null,theme,Number(installmentReminders),avatar??null);
    });
    return json(res,200,{user:publicUser(await getUser(req))});
  }
  if (path==='/api/auth/signout') {
    const token=tokenFrom(req);
    if (token) await db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token));
    res.setHeader('Set-Cookie',cookie('',0,req));
    return json(res,200,{user:null});
  }
  if (path==='/api/watchlist') {
    const user=await getUser(req);
    if (!user) return json(res,401,{error:'Sign in to save this title to your account.'});
    const {titleId,saved}=await readBody(req);
    if (typeof saved!=='boolean'||(!titles.some(title=>title.id===titleId)&&!await indexedTitle(titleId).catch(()=>null)&&!await tvmazeCatalogTitle(titleId))) return json(res,400,{error:'Choose a valid title.'});
    const result=await db.transaction(async tx=>{
      const row=await tx.prepare('UPDATE users SET saved=saved WHERE id=? RETURNING saved').get(user.id);
      const items=new Set(JSON.parse(row.saved));
      if (saved) items.add(titleId); else items.delete(titleId);
      const updated=[...items];
      await tx.prepare('UPDATE users SET saved=? WHERE id=?').run(JSON.stringify(updated),user.id);
      return updated;
    });
    return json(res,200,{saved:result});
  }
  if(path==='/api/auth/recover'){
    const {email,provider}=await readBody(req);
    if(!validEmail(email))return json(res,400,{error:'Enter a valid email address.'});
    const address=email.trim().toLowerCase();
    if(provider==='supabase'){
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected a JSON request.'});
      const {status,verifier,error}=await startSupabaseRecovery(address);
      if(!verifier)return json(res,status,{error});
      res.setHeader('Set-Cookie',recoveryCookie(verifier,3600,req));
      return json(res,200,{requested:true});
    }
    if(!emailReady || !baseUrl)return json(res,503,{error:'Recovery email has not been configured.'});
    const user=await db.prepare('SELECT id,email FROM users WHERE email=?').get(address);
    if(user){
      const recent=await db.prepare('SELECT 1 FROM recovery WHERE user_id=? AND expires>?').get(user.id,Date.now()+29*60000);
      if(!recent){
        const token=randomBytes(32).toString('hex');
        await db.prepare('INSERT INTO recovery VALUES (?,?,?)').run(digest(token),user.id,Date.now()+30*60000);
        try {await sendEmail(user.email,'Reset your MovieDetect password','Use this link within 30 minutes: '+baseUrl+'/reset-password#'+token);}
        catch {await db.prepare('DELETE FROM recovery WHERE token=?').run(digest(token));}
      }
    }
    return json(res,200,{requested:true});
  }
  if(path==='/api/auth/reset'){
    const {token,password,provider}=await readBody(req);
    if(typeof password!=='string'||password.length<8||password.length>128)return json(res,400,{error:'Use a valid recovery link and at least eight characters.'});
    if(provider==='supabase'){
      if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected a JSON request.'});
      const {status,uid,...result}=await completeSupabaseRecovery({code:token,verifier:tokenFrom(req,recoveryCookieName),password});
      if(result.reset){
        res.setHeader('Set-Cookie',recoveryCookie('',0,req));
        if(typeof uid==='string'&&/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(uid)){
          await db.prepare('DELETE FROM sessions WHERE user_id=(SELECT user_id FROM supabase_accounts WHERE uid=?)').run(uid.toLowerCase());
        }
      }
      return json(res,status,result);
    }
    if(!/^[a-f0-9]{64}$/.test(token || ''))return json(res,400,{error:'Use a valid recovery link and at least eight characters.'});
    const key=digest(token);
    if(!await db.prepare('SELECT 1 FROM recovery WHERE token=? AND expires>?').get(key,Date.now()))return json(res,400,{error:'That recovery link has expired or has already been used.'});
    const salt=randomBytes(16).toString('hex');
    const hash=(await hashPassword(password,salt,64)).toString('hex');
    const changed=await db.transaction(async tx=>{
      const reset=await tx.prepare('DELETE FROM recovery WHERE token=? AND expires>? RETURNING user_id').get(key,Date.now());
      if(!reset)return false;
      await tx.prepare('UPDATE users SET salt=?,password=? WHERE id=?').run(salt,hash,reset.user_id);
      await tx.prepare('DELETE FROM sessions WHERE user_id=?').run(reset.user_id);
      await tx.prepare('DELETE FROM recovery WHERE user_id=? OR expires<=?').run(reset.user_id,Date.now());
      return true;
    });
    if(!changed)return json(res,400,{error:'That recovery link has expired or has already been used.'});
    return json(res,200,{reset:true});
  }
  if(path==='/api/title-feedback'){
    const {titleId,category,message}=await readBody(req);
    if(!titles.some(title=>title.id===titleId)||!['match','watch','other'].includes(category)||
       typeof message!=='string'||!message.trim()||message.trim().length>500){
      return json(res,400,{error:'Choose a feedback topic and enter up to 500 characters.'});
    }
    await db.prepare('INSERT INTO title_feedback (user_id,title_id,category,message,created) VALUES (?,?,?,?,?)')
      .run((await getUser(req))?.id??null,titleId,category,message.trim(),new Date().toISOString());
    return json(res,201,{saved:true});
  }
  if (path==='/api/contact') {
    const {email,message,name='',subject='Support request'}=await readBody(req);
    if (!validEmail(email) || typeof message!=='string' || !message.trim() || message.length>4000 || typeof name!=='string' || name.length>100 || typeof subject!=='string' || subject.length>150) return json(res,400,{error:'Enter an email address and a message of up to 4,000 characters.'});
    await db.prepare('INSERT INTO messages (email,message,created) VALUES (?,?,?)').run(email,[name,subject,message.trim()].filter(Boolean).join('\n\n'),new Date().toISOString());
    let delivered=false;
    if(supportReady){
      try { await sendEmail(process.env.MOVIEDETECT_SUPPORT_EMAIL,'MovieDetect support: '+subject.replace(/[\r\n]/g,' '),[name,email,message].filter(Boolean).join('\n\n'),email);delivered=true; }catch {}
    }
    return json(res,201,{saved:true,delivered});
  }
  if (!['/api/auth/signup','/api/auth/signin'].includes(path)) return json(res,404,{error:'Not found'});
  const {email,password,name,provider}=accountFields;
  if (!validEmail(email) || typeof password!=='string' || password.length>128) return json(res,400,{error:'Enter a valid email address and password.'});
  const address=email.trim().toLowerCase();
  const signup=path==='/api/auth/signup';
  if(signup&&(typeof name!=='string'||!name.trim()||name.length>100||password.length<8))
    return json(res,400,{error:'Enter your name and a password of at least eight characters.'});
  if(provider==='supabase'){
    const {status,identity,...result}=await supabasePasswordAuth({email:address,password,name:signup?name.trim():undefined,signup});
    if(!identity)return json(res,status,result);
    const userId=await supabaseAccount(identity,await getUser(req));
    if(!userId)return json(res,409,{error:'To link an existing account, sign in to MovieDetect first and then sign in with Supabase using the same email.'});
    if(await isSuspended(userId))return json(res,403,{error:'This MovieDetectAI account is suspended.'});
    await beginSession(req,res,userId);
    return json(res,200,{signedIn:true});
  }
  if (signup) {
    const salt=randomBytes(16).toString('hex');
    const hash=(await hashPassword(password,salt,64)).toString('hex');
    const result=await db.prepare('INSERT INTO users (email,name,salt,password) VALUES (?,?,?,?) ON CONFLICT(email) DO NOTHING RETURNING id').get(address,name.trim(),salt,hash);
    if (!result) return json(res,409,{error:'An account already uses that email.'});
    await beginSession(req,res,result.id);
    return json(res,201,{user:{id:Number(result.id),email:address,name:name.trim(),saved:[]}});
  }
  const user=await db.prepare('SELECT users.*,avatar,theme,installment_reminders,verified_at FROM users LEFT JOIN account_profiles ON account_profiles.user_id=users.id WHERE email=?').get(address);
  const supplied=await hashPassword(password,user?.salt || 'moviedetect-placeholder-salt',64);
  if (!user || !timingSafeEqual(supplied,Buffer.from(user.password,'hex'))) return json(res,401,{error:'The email or password is incorrect.'});
  if(await isSuspended(user.id))return json(res,403,{error:'This MovieDetectAI account is suspended.'});
  await beginSession(req,res,user.id);
  return json(res,200,{user:publicUser(user)});
}
