import { imdbIdForTitle } from './watch-options.js';

const schedules=new Map();
async function publicJson(path){
  const response=await fetch(new URL(path,'https://api.tvmaze.com'),{
    headers:{Accept:'application/json'},signal:AbortSignal.timeout(4000)
  });
  if(response.status===404)return null;
  if(!response.ok)throw new Error('TVmaze schedule unavailable');
  return response.json();
}

export function episodeSchedule(title){
  const cached=schedules.get(title.id);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+3600000};
  entry.promise=(async()=>{
    const imdb=await imdbIdForTitle(title);
    if(!imdb)return null;
    const show=await publicJson('/lookup/shows?'+new URLSearchParams({imdb}));
    if(!Number.isSafeInteger(show?.id)||show.externals?.imdb!==imdb)return null;
    const episodes=await publicJson('/shows/'+show.id+'/episodes');
    if(!Array.isArray(episodes))return null;
    const scheduled=episodes.filter(episode=>Number.isSafeInteger(episode.season)&&Number.isSafeInteger(episode.number))
      .map(episode=>({
        season:episode.season,number:episode.number,name:typeof episode.name==='string'?episode.name.slice(0,200):'',
        airDate:/^\d{4}-\d{2}-\d{2}$/.test(episode.airdate||'')?episode.airdate:null,
        airTime:Number.isFinite(Date.parse(episode.airstamp))?episode.airstamp:null
      }));
    const time=episode=>Date.parse(episode.airTime||episode.airDate);
    const now=Date.now();
    const upcoming=scheduled.filter(episode=>time(episode)>now).sort((a,b)=>time(a)-time(b)).slice(0,5);
    const recent=scheduled.filter(episode=>time(episode)<=now).sort((a,b)=>time(b)-time(a)).slice(0,5);
    const url='https://www.tvmaze.com/shows/'+show.id;
    return {status:typeof show.status==='string'?show.status.slice(0,40):'',url,upcoming,recent};
  })().catch(()=>{
    entry.until=Date.now()+60000;
    return null;
  });
  if(schedules.size>=300)schedules.delete(schedules.keys().next().value);
  schedules.set(title.id,entry);
  return entry.promise;
}
