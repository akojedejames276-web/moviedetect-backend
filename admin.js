import { db } from './database.js';
import { applyManualMembership,changeMembershipPause,verifyMembershipPayment,expiringMemberships } from './billing.js';
import { getUser,playbackAgreementVersion,requirePlaybackAgreement } from './accounts.js';

const adminEmails=new Set((process.env.MOVIEDETECT_ADMIN_EMAILS||'').toLowerCase().split(',').map(email=>email.trim()).filter(Boolean));
const sourceTypes=['nexstream','vidsrc','youtube','mp4','webm','hls'];
const agreementQueue='agreement:'+playbackAgreementVersion;
const accountApprovalQueue='account-approval';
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
  const view=url.pathname.split('/').at(-1);
  if(view==='access'&&req.method==='GET')return json(res,200,{allowed:true});
  await adminSchema();
  if(req.method==='POST'){
    if(req.headers['x-moviedetect-admin']!=='1'||!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))
      return json(res,403,{error:'Open the dashboard to make changes.'});
    const body=await readBody(req);
    const {id,source,enabled,queue,resolved}=body||{};
    if(view==='manual-membership'){
      const {status,...result}=await applyManualMembership(body||{},(tx,action,target)=>audit(tx,user.id,action,target));
      return json(res,status,result);
    }else if(view==='verify-payment'){
      const {status,...result}=await verifyMembershipPayment(id,tx=>audit(tx,user.id,'Verified Monnify payment',id));
      return json(res,status,result);
    }else if(view==='membership'&&typeof id==='string'&&typeof body.paused==='boolean'){
      const result=await changeMembershipPause(id,body.paused,{onChange:tx=>audit(tx,user.id,body.paused?'Paused membership':'Resumed membership',id)});
      return json(res,result.status,result.membership?{saved:true}:{error:result.error});
    }else if(view==='account-suspension'&&Number.isSafeInteger(id)&&id>0&&typeof body.suspended==='boolean'){
      const target=await db.prepare('SELECT email FROM users WHERE id=?').get(id);
      if(!target)return json(res,404,{error:'Viewer not found.'});
      if(adminEmails.has(target.email.toLowerCase()))return json(res,403,{error:'Administrator accounts cannot be suspended from this dashboard.'});
      await db.transaction(async tx=>{
        if(body.suspended){
          await tx.prepare("INSERT INTO admin_resolution (queue,item_id) VALUES ('account-suspension',?) ON CONFLICT DO NOTHING").run(id);
          await tx.prepare('DELETE FROM sessions WHERE user_id=?').run(id);
        }else await tx.prepare("DELETE FROM admin_resolution WHERE queue='account-suspension' AND item_id=?").run(id);
        await audit(tx,user.id,body.suspended?'Suspended account':'Restored account',id);
      });
    }else if(['account-review','agreement-review'].includes(view)&&Number.isSafeInteger(id)&&id>0&&typeof body.approved==='boolean'){
      const agreement=view==='agreement-review';
      if(agreement&&!requirePlaybackAgreement)return json(res,503,{error:'Agreement storage is awaiting database setup.'});
      const reviewQueue=agreement?agreementQueue:accountApprovalQueue;
      const reviewed=await db.transaction(async tx=>{
        const entry=agreement?await tx.prepare('SELECT user_id FROM playback_agreements WHERE user_id=? AND version=?').get(id,playbackAgreementVersion):
          await tx.prepare('SELECT id FROM users WHERE id=?').get(id);
        if(!entry)return false;
        if(body.approved)await tx.prepare('INSERT INTO admin_resolution (queue,item_id) VALUES (?,?) ON CONFLICT DO NOTHING').run(reviewQueue,id);
        else await tx.prepare('DELETE FROM admin_resolution WHERE queue=? AND item_id=?').run(reviewQueue,id);
        await audit(tx,user.id,(body.approved?'Approved ':'Reopened ')+(agreement?'playback agreement':'account review'),id);
        return true;
      });
      if(!reviewed)return json(res,404,{error:agreement?'The current agreement has not been signed.':'Viewer not found.'});
    }else if(view==='account-name'&&Number.isSafeInteger(id)&&id>0&&typeof body.name==='string'&&body.name.trim()&&body.name.trim().length<=100){
      const changed=await db.transaction(async tx=>{
        const row=await tx.prepare('UPDATE users SET name=? WHERE id=? RETURNING id').get(body.name.trim(),id);
        if(row)await audit(tx,user.id,'Edited account display name',id);
        return Boolean(row);
      });
      if(!changed)return json(res,404,{error:'Viewer not found.'});
    }else if(view==='sessions'&&Number.isSafeInteger(id)&&id>0&&id!==Number(user.id)){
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
      const proceeds=await db.prepare(`WITH amounts AS (
        SELECT m.currency,m.sandbox,m.split,p.step,CASE WHEN p.provider_id LIKE 'manual:%' THEN 1 ELSE 0 END AS manual,
          CASE WHEN m.term=3 THEN m.amount*3 ELSE m.amount END AS total
        FROM membership_payments p JOIN memberships m ON m.id=p.membership_id
      ) SELECT currency,sandbox,manual,COUNT(*) AS payments,
        SUM(CASE WHEN split=0 THEN total ELSE total/3 + CASE WHEN step<total%3 THEN 1 ELSE 0 END END) AS amount
        FROM amounts GROUP BY currency,sandbox,manual ORDER BY sandbox,currency,manual`).all();
      const expiring=await expiringMemberships();
      return json(res,200,{name:user.name,stats,activity,proceeds,expiring:expiring.slice(0,25),expiringCount:expiring.length});
    }
    case 'accounts': {
      const accepted=requirePlaybackAgreement?`(SELECT a.accepted_at FROM playback_agreements a WHERE a.user_id=u.id AND a.version=?)`:'NULL';
      rows=await db.prepare(`SELECT u.id,u.name,u.email,p.verified_at,${accepted} AS agreement_at,r.item_id AS approved,
        CASE WHEN ar.item_id IS NULL THEN 0 ELSE 1 END AS account_approved,
        CASE WHEN s.item_id IS NULL THEN 0 ELSE 1 END AS suspended,
        (SELECT COUNT(*) FROM memberships m WHERE m.user_id=u.id AND m.paid>0 AND m.sandbox=0) AS paid_orders
        FROM users u LEFT JOIN account_profiles p ON p.user_id=u.id
        LEFT JOIN admin_resolution r ON r.queue=? AND r.item_id=u.id
        LEFT JOIN admin_resolution ar ON ar.queue=? AND ar.item_id=u.id
        LEFT JOIN admin_resolution s ON s.queue='account-suspension' AND s.item_id=u.id
        WHERE LOWER(u.email) LIKE ? OR LOWER(u.name) LIKE ? ORDER BY u.id DESC LIMIT 26 OFFSET ?`)
        .all(...(requirePlaybackAgreement?[playbackAgreementVersion]:[]),agreementQueue,accountApprovalQueue,match,match,offset);
      break;
    }
    case 'billing':
      rows=await db.prepare(`SELECT m.id,u.email,m.plan,m.currency,m.term,m.split,m.paid,m.sandbox,m.started,
        CASE WHEN m.term=3 THEN m.amount*3 ELSE m.amount END AS total,
        c.manual_reference,c.replaced_at,p.paused_at,(SELECT COUNT(*) FROM membership_payments WHERE membership_id=m.id) AS payments,
        EXISTS(SELECT 1 FROM checkout_sessions cs WHERE cs.membership_id=m.id AND cs.step=m.paid AND cs.session_id LIKE 'md-%') AS checkout_pending
        FROM memberships m JOIN users u ON u.id=m.user_id LEFT JOIN membership_pauses p ON p.membership_id=m.id
        LEFT JOIN membership_controls c ON c.membership_id=m.id
        WHERE LOWER(u.email) LIKE ? OR LOWER(m.id) LIKE ? OR LOWER(c.manual_reference) LIKE ?
        ORDER BY CASE WHEN c.manual_reference IS NOT NULL AND m.paid=0 AND c.replaced_at IS NULL THEN 0 ELSE 1 END,
          m.started DESC,m.id DESC LIMIT 26 OFFSET ?`).all(match,match,match,offset);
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
