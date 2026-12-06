import { getUser } from './accounts.js';
import { db } from './database.js';
import { prices, titles } from './catalog.js';
import { listEvents } from './playback.js';

const preferences=db.prepare('SELECT language,country,currency FROM viewer_preferences WHERE user_id=?');
const progress=db.prepare('SELECT title_id AS "titleId",position,duration,completed,CAST(updated AS DOUBLE PRECISION) AS updated FROM viewer_progress WHERE user_id=? ORDER BY updated DESC');
const reminders=db.prepare('SELECT event_id AS id FROM viewer_reminders WHERE user_id=?');
const writePreferences=db.prepare(`INSERT INTO viewer_preferences VALUES (?,?,?,?)
  ON CONFLICT(user_id) DO UPDATE SET language=excluded.language,country=excluded.country,currency=excluded.currency`);
const writeProgress=db.prepare(`INSERT INTO viewer_progress VALUES (?,?,?,?,?,?)
  ON CONFLICT(user_id,title_id) DO UPDATE SET position=excluded.position,duration=excluded.duration,
  completed=excluded.completed,updated=excluded.updated WHERE viewer_progress.updated<=excluded.updated`);
const saveReminder=db.prepare('INSERT INTO viewer_reminders VALUES (?,?) ON CONFLICT DO NOTHING');
const removeReminder=db.prepare('DELETE FROM viewer_reminders WHERE user_id=? AND event_id=?');
const sampleEventIds=new Set(['football','music','awards']);
const titleIds=new Set(titles.map(title=>title.id));
const languages=new Set(['en','fr','es']);

export async function viewerApi(req,res,path,readBody,json){
  const user=await getUser(req);
  if(!user)return json(res,401,{error:'Sign in to sync your activity.'});
  if(path==='/api/viewer'&&req.method==='GET'){
    return json(res,200,{
      preferences:(await preferences.get(user.id))||null,
      progress:await progress.all(user.id),
      reminders:(await reminders.all(user.id)).map(event=>event.id)
    });
  }
  if(req.method!=='POST')return json(res,404,{error:'Not found'});
  const data=await readBody(req);
  if(path==='/api/viewer/preferences'){
    const {language,country,currency}=data;
    if(!languages.has(language)||typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||typeof currency!=='string'||!Object.hasOwn(prices,currency))
      return json(res,400,{error:'Choose a supported language, market, and currency.'});
    await writePreferences.run(user.id,language,country,currency);
    return json(res,200,{preferences:await preferences.get(user.id)});
  }
  if(path==='/api/viewer/progress'){
    const {viewerId,titleId,position,duration,completed,updated}=data;
    if(viewerId!==user.id)return json(res,409,{error:'The playback update belongs to a different session.'});
    if(!titleIds.has(titleId)||!Number.isFinite(position)||!Number.isFinite(duration)||duration<=0||duration>86400||
       position<0||position>duration+1||typeof completed!=='boolean'||!Number.isSafeInteger(updated)||updated<=0)
      return json(res,400,{error:'Invalid playback progress.'});
    const now=Date.now();
    await writeProgress.run(user.id,titleId,Math.min(position,duration),duration,Number(completed),Math.min(updated,now));
    return json(res,200,{saved:true});
  }
  if(path==='/api/viewer/reminders'){
    const {eventId,saved}=data;
    const known=sampleEventIds.has(eventId)||listEvents().some(event=>event.id===eventId);
    if(typeof saved!=='boolean'||typeof eventId!=='string'||(saved&&!known))
      return json(res,400,{error:'Choose a valid event.'});
    await (saved?saveReminder:removeReminder).run(user.id,eventId);
    return json(res,200,{reminders:(await reminders.all(user.id)).map(event=>event.id)});
  }
  return json(res,404,{error:'Not found'});
}
