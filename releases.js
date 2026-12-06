import { db } from './database.js';
import { titles } from './catalog.js';
import { canViewTerritory,resolvePlayback } from './playback.js';
import { providerReady,watchOptions } from './watch-options.js';

const titleById=new Map(titles.map(title=>[title.id,title]));
const keyPattern=/^title:([a-z0-9-]{1,80}):(release|provider|playback):([A-Z]{2})$/;
const savedKeys=db.prepare('SELECT event_id AS id FROM viewer_reminders WHERE user_id=? ORDER BY event_id');
const removeKey=db.prepare('DELETE FROM viewer_reminders WHERE user_id=? AND event_id=?');
const dateKey=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:null;

export function releaseReminderAvailable(title,country){
  return dateKey(title.releaseDates?.[country]||title.nextEpisode);
}

export async function titleReminders(userId,{checkProviders=false,headers={}}={}){
  const rows=await savedKeys.all(userId);
  return Promise.all(rows.flatMap(({id})=>{
    const parsed=keyPattern.exec(id);
    if(!parsed||!titleById.has(parsed[1]))return [];
    const [,titleId,kind,country]=parsed;
    const title=titleById.get(titleId);
    return [(async()=>{
      const result={titleId,kind,country,status:'waiting'};
      if(kind==='release'){
        result.date=releaseReminderAvailable(title,country);
        if(result.date)result.status=result.date<=new Date().toISOString().slice(0,10)?'release-date-reached':'scheduled';
      }else if(kind==='playback'){
        const stream=resolvePlayback('title',titleId);
        if(stream&&(stream.countries===null||stream.countries.includes(country)&&canViewTerritory(stream,headers))){
          result.status='available';result.access=stream.access;
        }
      }else if(!providerReady){
        result.status='provider-unconfigured';
      }else if(checkProviders){
        try{
          const options=await watchOptions(title,country);
          result.status=options.available?'available':'waiting';
          if(options.available)result.link=options.link;
        }catch{result.status='lookup-unavailable';}
      }
      return result;
    })()];
  }));
}

export async function updateTitleReminder(userId,data){
  const {titleId,kind,country,saved}=data;
  const key=typeof titleId==='string'&&typeof kind==='string'&&typeof country==='string'?['title',titleId,kind,country].join(':'):'';
  const title=titleById.get(titleId);
  if(!title||!keyPattern.test(key)||typeof saved!=='boolean'||(saved&&kind==='release'&&!releaseReminderAvailable(title,country)))return false;
  if(!saved){
    await removeKey.run(userId,key);
    return true;
  }
  return db.transaction(async tx=>{
    await tx.prepare('UPDATE users SET id=id WHERE id=?').run(userId);
    const rows=await tx.prepare("SELECT event_id AS id FROM viewer_reminders WHERE user_id=? AND event_id LIKE 'title:%'").all(userId);
    if(rows.some(row=>row.id===key))return true;
    if(rows.length>=12)return null;
    await tx.prepare('INSERT INTO viewer_reminders VALUES (?,?) ON CONFLICT DO NOTHING').run(userId,key);
    return true;
  });
}
