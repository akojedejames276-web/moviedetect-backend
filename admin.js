import { db } from './database.js';
import { getUser } from './accounts.js';

const adminEmails=new Set((process.env.MOVIEDETECT_ADMIN_EMAILS||'').toLowerCase().split(',').map(email=>email.trim()).filter(Boolean));
const sourceTypes=['nexstream','vidsrc','youtube','mp4','webm','hls'];
const queues={messages:'messages',feedback:'title_feedback'};
let initialized;
function adminSchema(){
  if(process.env.DATABASE_URL)return;
  initialized??=(async()=>{
    await db.prepare(`CREATE TABLE IF NOT EXISTS admin_preference (
      source TEXT PRIMARY KEY, enabled INTEGER NOT NULL
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS admin_resolution (
      queue TEXT NOT NULL, item_id INTEGER NOT NULL, PRIMARY KEY(queue,item_id)
    )`).run();
    await db.prepare(`CREATE TABLE IF NOT EXISTS admin_activity (
      id TEXT PRIMARY KEY, actor INTEGER NOT NULL, action TEXT NOT NULL, target TEXT NOT NULL, created TEXT NOT NULL
    )`).run();
  })().catch(error=>{initialized=undefined;throw error;});
  return initialized;
}

export async function disabledPlaybackSources(){
  if(!adminEmails.size)return new Set();
  await adminSchema();
  const rows=await db.prepare('SELECT source FROM admin_preference WHERE enabled=0').all();
  return new Set(rows.map(row=>row.source));
}

async function audit(tx,actor,action,target){
  await tx.prepare('INSERT INTO admin_activity (id,actor,action,target,created) VALUES (?,?,?,?,?)')
    .run(crypto.randomUUID(),actor,action,String(target),new Date().toISOString());
}

export async function adminApi(req,res,url,{json,readBody,catalog,integrations}){
  if(!adminEmails.size)return json(res,503,{error:'Administrator access is awaiting configuration.'});
  const user=await getUser(req);
  if(!user)return json(res,401,{error:'Sign in with an administrator account.'});
  if(!adminEmails.has(user.email.toLowerCase())||!user.verified_at)
    return json(res,403,{error:'A verified administrator account is required.'});
  await adminSchema();
  const view=url.pathname.split('/').at(-1);
  if(req.method==='POST'){
    if(req.headers['x-moviedetect-admin']!=='1'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
      return json(res,403,{error:'Open the dashboard to make changes.'});
    const body=await readBody(req);
    const {id,source,enabled,queue,resolved}=body||{};
    if(view==='sessions'&&Number.isSafeInteger(id)&&id>0&&id!==Number(user.id)){
      await db.transaction(async tx=>{
        await tx.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
        await audit(tx,user.id,'Signed account out',id);
      });
    }else if(view==='playback'&&sourceTypes.includes(source)&&typeof enabled==='boolean'){
      await db.transaction(async tx=>{
        await tx.prepare('INSERT INTO admin_preference (source,enabled) VALUES (?,?) ON CONFLICT(source) DO UPDATE SET enabled=excluded.enabled')
          .run(source,Number(enabled));
        await audit(tx,user.id,enabled?'Enabled playback source':'Paused playback source',source);
      });
    }else if(view==='inbox'&&Object.hasOwn(queues,queue)&&Number.isSafeInteger(id)&&id>0&&typeof resolved==='boolean'){
      if(!await db.prepare('SELECT id FROM '+queues[queue]+' WHERE id=?').get(id))return json(res,404,{error:'Item unavailable.'});
      await db.transaction(async tx=>{
        if(resolved)await tx.prepare('INSERT INTO admin_resolution (queue,item_id) VALUES (?,?) ON CONFLICT DO NOTHING').run(queue,id);
        else await tx.prepare('DELETE FROM admin_resolution WHERE queue=? AND item_id=?').run(queue,id);
        await audit(tx,user.id,resolved?'Resolved inbox item':'Reopened inbox item',queue+' #'+id);
      });
    }else return json(res,400,{error:'Choose a valid dashboard action.'});
    return json(res,200,{saved:true});
  }
  if(req.method!=='GET')return json(res,405,{error:'Method unavailable.'});
  const page=Math.min(10000,Math.max(1,parseInt(url.searchParams.get('page'),10)||1));
  const query=(url.searchParams.get('q')||'').trim().toLowerCase().slice(0,100);
  const match='%'+query+'%';
  const offset=(page-1)*25;
  let rows;
  switch(view){
    case 'overview': {
      const stats=await db.prepare(`SELECT
        (SELECT COUNT(*) FROM users) AS accounts,
        (SELECT COUNT(*) FROM account_profiles WHERE verified_at IS NOT NULL) AS verified,
        (SELECT COUNT(*) FROM memberships WHERE paid>0 AND sandbox=0) AS paid,
        (SELECT COUNT(*) FROM messages WHERE NOT EXISTS
          (SELECT 1 FROM admin_resolution WHERE queue='messages' AND item_id=messages.id)) +
        (SELECT COUNT(*) FROM title_feedback WHERE NOT EXISTS
          (SELECT 1 FROM admin_resolution WHERE queue='feedback' AND item_id=title_feedback.id)) AS pending`).get();
      const activity=await db.prepare('SELECT action,target,created FROM admin_activity ORDER BY created DESC,id DESC LIMIT 8').all();
      return json(res,200,{name:user.name,stats,activity});
    }
    case 'accounts':
      rows=await db.prepare(`SELECT u.id,u.name,u.email,p.verified_at FROM users u
        LEFT JOIN account_profiles p ON p.user_id=u.id
        WHERE LOWER(u.email) LIKE ? OR LOWER(u.name) LIKE ? ORDER BY u.id DESC LIMIT 26 OFFSET ?`).all(match,match,offset);
      break;
    case 'billing':
      rows=await db.prepare(`SELECT m.id,u.email,m.plan,m.currency,m.split,m.paid,m.sandbox,m.started,
        p.paused_at,(SELECT COUNT(*) FROM membership_payments WHERE membership_id=m.id) AS payments
        FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN membership_pauses p ON p.membership_id=m.id
        WHERE LOWER(u.email) LIKE ? OR LOWER(m.id) LIKE ? ORDER BY m.started DESC,m.id DESC LIMIT 26 OFFSET ?`).all(match,match,offset);
      break;
    case 'catalog':
      rows=catalog().filter(item=>item.title.toLowerCase().includes(query)).slice(offset,offset+26)
        .map(({id,title,year,type,genre,rating})=>({id,title,year,type:type||'movie',genre,rating}));
      break;
    case 'messages':
    case 'feedback': {
      const table=queues[view];
      const fields=view==='messages'?'i.email':'i.title_id,i.category,u.email';
      const join=view==='messages'?'':'LEFT JOIN users u ON u.id=i.user_id';
      rows=await db.prepare(`SELECT i.id,${fields},i.message,i.created,r.item_id AS resolved FROM ${table} i ${join}
        LEFT JOIN admin_resolution r ON r.queue=? AND r.item_id=i.id
        WHERE LOWER(i.message) LIKE ? ORDER BY i.id DESC LIMIT 26 OFFSET ?`).all(view,match,offset);
      break;
    }
    case 'playback': {
      const disabled=await disabledPlaybackSources();
      return json(res,200,{sources:sourceTypes.map(source=>({source,enabled:!disabled.has(source)})),integrations});
    }
    default:return json(res,404,{error:'Dashboard section unavailable.'});
  }
  return json(res,200,{rows:rows.slice(0,25),more:rows.length>25});
}
