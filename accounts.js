import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { baseUrl,emailReady,sendEmail,supportReady } from './integrations.js';
import { mkdirSync } from 'node:fs';

mkdirSync(new URL('./data/',import.meta.url),{recursive:true,mode:0o700});
export const db = new DatabaseSync(process.env.MOVIEDETECT_DATABASE || new URL('./data/moviedetect.db',import.meta.url));
db.exec(`PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL, saved TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recovery (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, email TEXT, message TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS title_feedback (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), title_id TEXT NOT NULL,
  category TEXT NOT NULL, message TEXT NOT NULL, created TEXT NOT NULL
);`);
const hashPassword = promisify(scrypt);
const digest = token => createHash('sha256').update(token).digest('hex');
const cookieName = 'moviedetect_session';
const tokenFrom = req => req.headers.cookie?.split(';').map(value=>value.trim()).find(value=>value.startsWith(cookieName+'='))?.slice(cookieName.length+1);
const lifetime = 7*86400000;
const validEmail = value => typeof value==='string' && value.length<=254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const publicUser = row => row ? { id:row.id,name:row.name,email:row.email,saved:JSON.parse(row.saved) } : null;
export function getUser(req) {
  const token = tokenFrom(req);
  if (!token) return null;
  return db.prepare('SELECT users.* FROM sessions JOIN users ON users.id=sessions.user_id WHERE token=? AND expires>?').get(digest(token),Date.now()) || null;
}
const cookie = (value,age,req) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${req.headers['x-forwarded-proto']==='https'?' ; Secure':''}`;
function beginSession(req,res,id) {
  const oldToken = tokenFrom(req);
  if (oldToken) db.prepare('DELETE FROM sessions WHERE token=?').run(digest(oldToken));
  db.prepare('DELETE FROM sessions WHERE expires<=?').run(Date.now());
  const token = randomBytes(32).toString('hex');
  db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest(token),id,Date.now()+lifetime);
  res.setHeader('Set-Cookie',cookie(token,lifetime/1000,req));
}
export async function accountApi(req,res,path,readBody,json,titles) {
  if (path==='/api/auth/me' && req.method==='GET') return json(res,200,{user:publicUser(getUser(req))});
  if (path==='/api/watchlist' && req.method==='GET') {
    const user=getUser(req);
    return user ? json(res,200,{saved:JSON.parse(user.saved)}) : json(res,401,{error:'Sign in to open your account watchlist.'});
  }
  if (req.method!=='POST') return json(res,404,{error:'Not found'});
  if (path==='/api/auth/signout') {
    const token=tokenFrom(req);
    if (token) db.prepare('DELETE FROM sessions WHERE token=?').run(digest(token));
    res.setHeader('Set-Cookie',cookie('',0,req));
    return json(res,200,{user:null});
  }
  if (path==='/api/watchlist') {
    const user=getUser(req);
    if (!user) return json(res,401,{error:'Sign in to save this title to your account.'});
    const {titleId,saved}=await readBody(req);
    if (!titles.some(title=>title.id===titleId) || typeof saved!=='boolean') return json(res,400,{error:'Choose a valid title.'});
    const items=new Set(JSON.parse(getUser(req).saved));
    if (saved) items.add(titleId); else items.delete(titleId);
    const result=[...items];
    db.prepare('UPDATE users SET saved=? WHERE id=?').run(JSON.stringify(result),user.id);
    return json(res,200,{saved:result});
  }
  if(path==='/api/auth/recover'){
    if(!emailReady || !baseUrl)return json(res,503,{error:'Recovery email has not been configured.'});
    const {email}=await readBody(req);
    if(!validEmail(email))return json(res,400,{error:'Enter a valid email address.'});
    const user=db.prepare('SELECT id,email FROM users WHERE email=?').get(email.trim().toLowerCase());
    if(user){
      const recent=db.prepare('SELECT 1 FROM recovery WHERE user_id=? AND expires>?').get(user.id,Date.now()+29*60000);
      if(!recent){
        const token=randomBytes(32).toString('hex');
        db.prepare('INSERT INTO recovery VALUES (?,?,?)').run(digest(token),user.id,Date.now()+30*60000);
        try {await sendEmail(user.email,'Reset your MovieDetect password','Use this link within 30 minutes: '+baseUrl+'/reset-password#'+token);}
        catch {db.prepare('DELETE FROM recovery WHERE token=?').run(digest(token));}
      }
    }
    return json(res,200,{requested:true});
  }
  if(path==='/api/auth/reset'){
    const {token,password}=await readBody(req);
    if(!/^[a-f0-9]{64}$/.test(token || '') || typeof password!=='string' || password.length<8 || password.length>128)return json(res,400,{error:'Use a valid recovery link and at least eight characters.'});
    const key=digest(token);
    if(!db.prepare('SELECT 1 FROM recovery WHERE token=? AND expires>?').get(key,Date.now()))return json(res,400,{error:'That recovery link has expired or has already been used.'});
    const salt=randomBytes(16).toString('hex');
    const hash=(await hashPassword(password,salt,64)).toString('hex');
    db.exec('BEGIN IMMEDIATE');
    try {
      const reset=db.prepare('DELETE FROM recovery WHERE token=? AND expires>? RETURNING user_id').get(key,Date.now());
      if(!reset){db.exec('ROLLBACK');return json(res,400,{error:'That recovery link has expired or has already been used.'});}
      db.prepare('UPDATE users SET salt=?,password=? WHERE id=?').run(salt,hash,reset.user_id);
      db.prepare('DELETE FROM sessions WHERE user_id=?').run(reset.user_id);
      db.prepare('DELETE FROM recovery WHERE user_id=? OR expires<=?').run(reset.user_id,Date.now());
      db.exec('COMMIT');
    }catch(error){db.exec('ROLLBACK');throw error;}
    return json(res,200,{reset:true});
  }
  if(path==='/api/title-feedback'){
    const {titleId,category,message}=await readBody(req);
    if(!titles.some(title=>title.id===titleId)||!['match','watch','other'].includes(category)||
       typeof message!=='string'||!message.trim()||message.trim().length>500){
      return json(res,400,{error:'Choose a feedback topic and enter up to 500 characters.'});
    }
    db.prepare('INSERT INTO title_feedback (user_id,title_id,category,message,created) VALUES (?,?,?,?,?)')
      .run(getUser(req)?.id??null,titleId,category,message.trim(),new Date().toISOString());
    return json(res,201,{saved:true});
  }
  if (path==='/api/contact') {
    const {email,message,name='',subject='Support request'}=await readBody(req);
    if (!validEmail(email) || typeof message!=='string' || !message.trim() || message.length>4000 || typeof name!=='string' || name.length>100 || typeof subject!=='string' || subject.length>150) return json(res,400,{error:'Enter an email address and a message of up to 4,000 characters.'});
    db.prepare('INSERT INTO messages (email,message,created) VALUES (?,?,?)').run(email,[name,subject,message.trim()].filter(Boolean).join('\n\n'),new Date().toISOString());
    let delivered=false;
    if(supportReady){
      try { await sendEmail(process.env.MOVIEDETECT_SUPPORT_EMAIL,'MovieDetect support: '+subject.replace(/[\r\n]/g,' '),[name,email,message].filter(Boolean).join('\n\n'),email);delivered=true; }catch {}
    }
    return json(res,201,{saved:true,delivered});
  }
  if (!['/api/auth/signup','/api/auth/signin'].includes(path)) return json(res,404,{error:'Not found'});
  const {email,password,name}=await readBody(req);
  if (!validEmail(email) || typeof password!=='string' || password.length>128) return json(res,400,{error:'Enter a valid email address and password.'});
  const address=email.trim().toLowerCase();
  if (path==='/api/auth/signup') {
    if (typeof name!=='string' || !name.trim() || name.length>100 || password.length<8) return json(res,400,{error:'Enter your name and a password of at least eight characters.'});
    const salt=randomBytes(16).toString('hex');
    const hash=(await hashPassword(password,salt,64)).toString('hex');
    const result=db.prepare('INSERT OR IGNORE INTO users (email,name,salt,password) VALUES (?,?,?,?)').run(address,name.trim(),salt,hash);
    if (!result.changes) return json(res,409,{error:'An account already uses that email.'});
    beginSession(req,res,result.lastInsertRowid);
    return json(res,201,{user:{id:Number(result.lastInsertRowid),email:address,name:name.trim(),saved:[]}});
  }
  const user=db.prepare('SELECT * FROM users WHERE email=?').get(address);
  const supplied=await hashPassword(password,user?.salt || 'moviedetect-placeholder-salt',64);
  if (!user || !timingSafeEqual(supplied,Buffer.from(user.password,'hex'))) return json(res,401,{error:'The email or password is incorrect.'});
  beginSession(req,res,user.id);
  return json(res,200,{user:publicUser(user)});
}
