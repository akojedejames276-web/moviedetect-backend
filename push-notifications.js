import { createHash } from 'node:crypto';
import webpush from 'web-push';
import { db } from './database.js';
import { getUser } from './accounts.js';
import { billingNotices,expiringMemberships } from './billing.js';
import { titleReminders } from './releases.js';

export const pushPublicKey=process.env.MOVIEDETECT_PUSH_PUBLIC_KEY;
const privateKey=process.env.MOVIEDETECT_PUSH_PRIVATE_KEY;
const options={TTL:600,timeout:4500,vapidDetails:{
  subject:'mailto:support@moviedetectai.com.ng',publicKey:pushPublicKey,privateKey
}};
const ready=Boolean(pushPublicKey&&privateKey);
const knownHosts=new Set(['fcm.googleapis.com','android.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com']);
function validEndpoint(value){
  if(typeof value!=='string'||value.length>2048)return false;
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.port&&!url.username&&!url.password&&!url.hash&&
      (knownHosts.has(url.hostname)||url.hostname.endsWith('.notify.windows.com')||url.hostname.endsWith('.push.apple.com'));
  }catch{return false;}
}
export async function pushApi(req,res,path,readBody,json){
  if(path==='/api/viewer/push-key'&&req.method==='GET')return json(res,200,{key:ready?pushPublicKey:null});
  const user=await getUser(req);
  if(!user)return json(res,401,{error:'Sign in to manage push notifications.'});
  if(req.method!=='POST'||!ready)return json(res,503,{error:'Push notifications are unavailable.'});
  if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected JSON.'});
  const {endpoint,keys,remove}=await readBody(req);
  if(path==='/api/viewer/push-test'){
    const devices=await db.prepare('SELECT endpoint,p256dh,auth FROM push_devices WHERE user_id=?').all(user.id);
    if(!devices.length)return json(res,404,{error:'Enable browser alerts on this device first.'});
    const now=new Date().toISOString();
    let sent=0;
    for(const device of devices){
      try{
        await webpush.sendNotification({endpoint:device.endpoint,keys:{p256dh:device.p256dh,auth:device.auth}},
          JSON.stringify({title:'MovieDetectAI',body:'Push notifications are working on this device.',tag:'push-test:'+now,path:'/profile#reminders'}),options);
        sent++;
      }catch(error){
        if([404,410].includes(error.statusCode))await db.prepare('DELETE FROM push_devices WHERE endpoint=?').run(device.endpoint);
      }
    }
    return json(res,200,{ok:true,sent});
  }
  if(!validEndpoint(endpoint))return json(res,400,{error:'Unsupported browser push endpoint.'});
  if(remove){
    await db.prepare('DELETE FROM push_devices WHERE endpoint=? AND user_id=?').run(endpoint,user.id);
  }else{
    if(!/^[A-Za-z0-9_-]{87}$/.test(keys?.p256dh)||!/^[A-Za-z0-9_-]{22}$/.test(keys?.auth))
      return json(res,400,{error:'Invalid browser subscription.'});
    await db.transaction(async tx=>{
      const previous=await tx.prepare('SELECT user_id FROM push_devices WHERE endpoint=?').get(endpoint);
      if(previous&&Number(previous.user_id)!==Number(user.id))
        await tx.prepare('DELETE FROM push_deliveries WHERE endpoint=?').run(endpoint);
      await tx.prepare(`INSERT INTO push_devices(endpoint,user_id,p256dh,auth,checked_at) VALUES (?,?,?,?,'')
        ON CONFLICT(endpoint) DO UPDATE SET user_id=excluded.user_id,p256dh=excluded.p256dh,auth=excluded.auth,checked_at=''`)
        .run(endpoint,user.id,keys.p256dh,keys.auth);
    });
  }
  return json(res,200,{ok:true});
}
let running;
export function deliverPush(){
  if(!ready)return Promise.resolve({enabled:false});
  if(running)return running;
  running=deliverBatch().finally(()=>{running=null;});
  return running;
}
async function deliverBatch(){
  const devices=await db.prepare(`SELECT d.*,u.email,p.verified_at,p.installment_reminders FROM push_devices d
    JOIN users u ON u.id=d.user_id LEFT JOIN account_profiles p ON p.user_id=u.id
    WHERE NOT EXISTS (SELECT 1 FROM admin_resolution s WHERE s.queue='account-suspension' AND s.item_id=d.user_id)
    ORDER BY checked_at LIMIT 25`).all();
  const adminEmails=new Set((process.env.MOVIEDETECT_ADMIN_EMAILS||'').split(',').map(item=>item.trim().toLowerCase()));
  const admins=devices.some(device=>device.verified_at&&adminEmails.has(device.email.toLowerCase()))?await expiringMemberships():[];
  const byUser=new Map();
  const lookup=device=>{
    if(!byUser.has(device.user_id))byUser.set(device.user_id,(async()=>{
      const {reminders,payments}=await billingNotices(device.user_id);
      const titles=await titleReminders(device.user_id,{checkProviders:true});
      const date=value=>new Intl.DateTimeFormat('en',{dateStyle:'medium',timeZone:'UTC'}).format(new Date(value));
      return [
        ...reminders.filter(item=>item.type==='expiry'||device.installment_reminders).map(item=>({id:item.id,
          body:item.type==='expiry'?item.plan+' access ends '+date(item.date)+'.':item.plan+' installment due '+date(item.date)+'.'})),
        ...payments.map(item=>({id:'paid:'+item.id,body:item.plan+' payment confirmed.'})),
        ...titles.filter(item=>['available','release-date-reached'].includes(item.status)).map(item=>({
          id:['title',item.titleId,item.kind,item.country,item.date||item.status].join(':'),
          body:item.title.title+(item.status==='available'?' has a viewing option available.':' has reached its scheduled release date.')
        }))
      ];
    })());
    return byUser.get(device.user_id);
  };
  const now=new Date().toISOString();
  const sets=await Promise.allSettled(devices.map(async device=>{
    const notices=await lookup(device);
    const expiry=admins[0];
    const adminNotice=expiry&&device.verified_at&&adminEmails.has(device.email.toLowerCase())?
      [{id:'admin-expiry:'+createHash('sha256').update(admins.map(item=>item.id).slice(0,25).join('|')).digest('hex'),body:admins.length+' membership(s) expire within 10 days.',path:'/admin/'}]:[];
    const sent=new Set((await db.prepare('SELECT notice_id FROM push_deliveries WHERE endpoint=?').all(device.endpoint)).map(row=>row.notice_id));
    let count=0;
    for(const item of [...adminNotice,...notices].filter(item=>!sent.has(item.id)).slice(0,4)){
      try{
        await webpush.sendNotification({endpoint:device.endpoint,keys:{p256dh:device.p256dh,auth:device.auth}},
          JSON.stringify({title:'MovieDetectAI',body:item.body,tag:item.id.slice(0,120),path:item.path||'/profile#reminders'}),options);
        await db.prepare('INSERT INTO push_deliveries VALUES (?,?,?) ON CONFLICT DO NOTHING').run(device.endpoint,item.id,now);
        count++;
      }catch(error){
        if([404,410].includes(error.statusCode))await db.prepare('DELETE FROM push_devices WHERE endpoint=?').run(device.endpoint);
        break;
      }
    }
    await db.prepare('UPDATE push_devices SET checked_at=? WHERE endpoint=?').run(now,device.endpoint);
    return count;
  }));
  return {enabled:true,checked:devices.length,sent:sets.reduce((count,result)=>count+(result.value||0),0)};
}
