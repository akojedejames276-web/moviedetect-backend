import { firebasePreferences } from './firebase-service.js';
import { getUser } from './accounts.js';
import { db } from './database.js';
import { prices, titles } from './catalog.js';
import { aiRank,aiReady } from './integrations.js';
import { findHomeTitle,homeTitles,homeFeed } from './home-feed.js';
import { indexedTitle } from './catalog-index.js';
import { tvmazeCatalogTitle } from './tvmaze.js';
import { listEvents } from './playback.js';
import { titleReminders,updateTitleReminder } from './releases.js';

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
const lookupTitle=async id=>titles.find(title=>title.id===id)||await indexedTitle(id).catch(()=>null)||
  await findHomeTitle(id)||await tvmazeCatalogTitle(id);
const languages=new Set(['en','fr','es']);

export async function viewerApi(req,res,path,readBody,json){
  const user=await getUser(req);
  if(!user)return json(res,401,{error:'Sign in to sync your activity.'});
  if(path==='/api/viewer'&&req.method==='GET'){
    return json(res,200,{
      preferences:(user.firebase_uid&&await firebasePreferences(user.firebase_uid))||(await preferences.get(user.id))||null,
      progress:await progress.all(user.id),
      reminders:(await reminders.all(user.id)).map(event=>event.id).filter(id=>!id.startsWith('title:')),
      releaseReminders:await titleReminders(user.id,{headers:req.headers})
    });
  }
  if(path==='/api/viewer/releases'&&req.method==='GET'){
    const checkProviders=new URL(req.url,'http://localhost').searchParams.get('check')==='1';
    return json(res,200,{reminders:await titleReminders(user.id,{checkProviders,headers:req.headers})});
  }
  if(path==='/api/viewer/recommendations'&&req.method==='GET'){
    const watched=(await progress.all(user.id)).filter(item=>item.completed||item.position>=30).slice(0,12);
    const seen=new Set(watched.map(item=>item.titleId));
    const history=(await Promise.allSettled([...seen].map(lookupTitle))).flatMap(result=>result.value?[result.value]:[]);
    if(!history.length)return json(res,200,{results:[],engine:'catalog'});
    const genreWeights=new Map();
    for(const title of history){
      for(const genre of title.genres||[title.genre])genreWeights.set(genre,(genreWeights.get(genre)||0)+1);
    }
    const score=title=>(title.genres||[title.genre]).reduce((total,genre)=>total+(genreWeights.get(genre)||0),0);
    await homeFeed().catch(()=>null);
    const pool=[...new Map([...titles,...homeTitles()].map(title=>[title.id,title])).values()];
    const candidates=pool.filter(title=>!seen.has(title.id)&&score(title)>0)
      .sort((a,b)=>score(b)-score(a)||(b.rating||0)-(a.rating||0)).slice(0,18);
    if(aiReady&&candidates.length){
      try{
        const clue='Find similar titles based on these viewing preferences: '+history.map(title=>title.title).join(', ');
        const result=await aiRank(clue,candidates);
        if(result.results.length)return json(res,200,{results:result.results.map(title=>title.id).slice(0,8),engine:result.engine,titles:result.results.slice(0,8)});
      }catch{}
    }
    return json(res,200,{results:candidates.slice(0,8).map(title=>title.id),engine:'catalog',titles:candidates.slice(0,8)});
  }
  if(req.method!=='POST')return json(res,404,{error:'Not found'});
  const data=await readBody(req);
  if(path==='/api/viewer/releases'){
    const result=await updateTitleReminder(user.id,data);
    if(result===null)return json(res,409,{error:'Remove a reminder before adding another. You can save up to 12.'});
    if(!result)return json(res,400,{error:'Choose a valid title, reminder, and viewing market.'});
    return json(res,200,{reminders:await titleReminders(user.id,{headers:req.headers})});
  }
  if(path==='/api/viewer/preferences'){
    const {language,country,currency}=data;
    if(!languages.has(language)||typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||typeof currency!=='string'||!Object.hasOwn(prices,currency))
      return json(res,400,{error:'Choose a supported language, market, and currency.'});
    if(user.firebase_uid)return json(res,200,{preferences:await firebasePreferences(user.firebase_uid,{language,country,currency})});
    await writePreferences.run(user.id,language,country,currency);
    return json(res,200,{preferences:await preferences.get(user.id)});
  }
  if(path==='/api/viewer/progress'){
    const {viewerId,titleId,position,duration,completed,updated}=data;
    if(viewerId!==user.id)return json(res,409,{error:'The playback update belongs to a different session.'});
    if(typeof titleId!=='string'||!/^[a-z0-9-]{1,80}$/.test(titleId)||!Number.isFinite(position)||!Number.isFinite(duration)||duration<=0||duration>86400||
       position<0||position>duration+1||typeof completed!=='boolean'||!Number.isSafeInteger(updated)||updated<=0)
      return json(res,400,{error:'Invalid playback progress.'});
    const now=Date.now();
    if(!titleIds.has(titleId)&&!await lookupTitle(titleId).catch(()=>null))return json(res,400,{error:'Unknown title.'});
    await writeProgress.run(user.id,titleId,Math.min(position,duration),duration,Number(completed),Math.min(updated,now));
    return json(res,200,{saved:true});
  }
  if(path==='/api/viewer/reminders'){
    const {eventId,saved}=data;
    const known=sampleEventIds.has(eventId)||listEvents().some(event=>event.id===eventId);
    if(typeof saved!=='boolean'||typeof eventId!=='string'||(saved&&!known))
      return json(res,400,{error:'Choose a valid event.'});
    await (saved?saveReminder:removeReminder).run(user.id,eventId);
    return json(res,200,{reminders:(await reminders.all(user.id)).map(event=>event.id).filter(id=>!id.startsWith('title:'))});
  }
  return json(res,404,{error:'Not found'});
}
