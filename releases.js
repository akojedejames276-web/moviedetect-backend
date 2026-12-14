import { tvmazeCatalogTitle } from './tvmaze.js';
import { db } from './database.js';
import { findHomeTitle } from './home-feed.js';
import { indexedTitle } from './catalog-index.js';
import { titles } from './catalog.js';
import { resolvePlayback } from './playback.js';
import { providerReady,watchOptions } from './watch-options.js';

const titleById=new Map(titles.map(title=>[title.id,title]));
const lookupTitle=async id=>titleById.get(id)||await indexedTitle(id).catch(()=>null)||await findHomeTitle(id)||await tvmazeCatalogTitle(id);
const keyPattern=/^title:([a-z0-9-]{1,80}):(release|provider|playback):([A-Z]{2})$/;
const savedKeys=db.prepare('SELECT event_id AS id FROM viewer_reminders WHERE user_id=? ORDER BY event_id');
const removeKey=db.prepare('DELETE FROM viewer_reminders WHERE user_id=? AND event_id=?');
// Providers are inconsistent: TMDb uses YYYY-MM-DD while TV/availability
// feeds may return a full ISO timestamp. Keep the calendar date so reminders
// can be saved and compared consistently across both shapes.
const dateKey=value=>{
  if(typeof value!=='string')return null;
  const match=/^(\d{4}-\d{2}-\d{2})(?:$|T|\s)/.exec(value);
  return match?match[1]:null;
};

export function releaseReminderAvailable(title,country){
  return dateKey(title.releaseDates?.[country]||title.nextEpisode||title.releaseDate||title.premiere);
}

export async function titleReminders(userId,{checkProviders=false}={}){
  const rows=await savedKeys.all(userId);
  return Promise.all(rows.flatMap(({id})=>{
    const parsed=keyPattern.exec(id);
    if(!parsed)return [];
    const [,titleId,kind,country]=parsed;
    return [(async()=>{
      const title=await lookupTitle(titleId);
      if(!title)return null;
      const result={titleId,kind,country,status:'waiting',title};
      if(kind==='release'){
        result.date=releaseReminderAvailable(title,country);
        if(result.date)result.status=result.date<=new Date().toISOString().slice(0,10)?'release-date-reached':'scheduled';
      }else if(kind==='playback'){
        const stream=resolvePlayback('title',titleId);
        if(stream&&stream.stream.type!=='youtube'&&stream.stream.type!=='provider'){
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
  })).then(results=>results.filter(Boolean));
}

export async function updateTitleReminder(userId,data){
  const {titleId,kind,country,saved}=data;
  const key=typeof titleId==='string'&&typeof kind==='string'&&typeof country==='string'?['title',titleId,kind,country].join(':'):'';
  if(!keyPattern.test(key)||typeof saved!=='boolean')return false;
  if(!saved){
    await removeKey.run(userId,key);
    return true;
  }
  const title=await lookupTitle(titleId);
  if(!title||(kind==='release'&&!releaseReminderAvailable(title,country)))return false;
  return db.transaction(async tx=>{
    await tx.prepare('UPDATE users SET id=id WHERE id=?').run(userId);
    const rows=await tx.prepare("SELECT event_id AS id FROM viewer_reminders WHERE user_id=? AND event_id LIKE 'title:%'").all(userId);
    if(rows.some(row=>row.id===key))return true;
    if(rows.length>=12)return null;
    await tx.prepare('INSERT INTO viewer_reminders VALUES (?,?) ON CONFLICT DO NOTHING').run(userId,key);
    return true;
  });
}
