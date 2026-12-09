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

export async function episodeIdentity(title,season,episode){
  const imdb=/^tt\d{7,12}$/.test(title.imdbId||'')?title.imdbId:await imdbIdForTitle(title);
  if(!imdb)return null;
  const show=await publicJson('/lookup/shows?'+new URLSearchParams({imdb}));
  if(!Number.isSafeInteger(show?.id)||show.externals?.imdb!==imdb)return null;
  const item=await publicJson('/shows/'+show.id+'/episodebynumber?'+new URLSearchParams({season,number:episode}));
  return item?.season===season&&item.number===episode&&typeof item.name==='string'?
    {name:item.name,runtime:Number.isFinite(item.runtime)&&item.runtime>0?item.runtime:null}:null;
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

export async function tvmazePremiumStatus(){
  const username=process.env.TVMAZE_USERNAME;
  const key=process.env.TVMAZE_API_KEY;
  if(!username||!key)return 'credentials missing';
  try{
    const authorization='Basic '+Buffer.from(username+':'+key).toString('base64');
    const response=await fetch('https://api.tvmaze.com/v1/auth/validate',{
      headers:{Authorization:authorization,Accept:'application/json'},signal:AbortSignal.timeout(6000),redirect:'error'
    });
    if(response.status===401)return 'credentials rejected';
    if(!response.ok)return 'validation unavailable (HTTP '+response.status+')';
    const {premium}=await response.json();
    if(premium===0)return 'authenticated without premium';
    const plans={1:'Bronze',2:'Silver',3:'Gold'};
    return Object.hasOwn(plans,premium)?'authenticated ('+plans[premium]+')':'unexpected validation response';
  }catch{return 'validation unavailable';}
}

let upcomingFeed;
const posterFromShow=show=>[show.image?.original,show.image?.medium]
  .find(url=>/^https:\/\/static\.tvmaze\.com\/uploads\/images\//.test(url||''));
function scheduleShow(show,episode){
  const posterUrl=posterFromShow(show);
  if(!Number.isSafeInteger(show.id)||!show.name||!posterUrl)return null;
  return {id:'tvmaze-'+show.id,title:show.name,type:'tv',premiere:show.premiered,year:Number(show.premiered?.slice(0,4))||null,
    genre:show.genres?.[0]||'TV Series',genres:show.genres||[],posterUrl,rating:show.rating?.average||null,
    description:String(show.summary||'').replace(/<[^>]*>/g,' ').trim().slice(0,400),
    imdbId:/^tt\d{7,12}$/.test(show.externals?.imdb||'')?show.externals.imdb:null,
    nextEpisode:episode?.airdate};
}
export function upcomingTvmazeShows(){
  if(upcomingFeed?.until>Date.now())return upcomingFeed.promise;
  const now=Date.now();
  const entry={until:now+30*60000};
  entry.promise=(async()=>{
    const dates=Array.from({length:7},(_,day)=>new Date(now+day*86400000).toISOString().slice(0,10));
    const feeds=await Promise.allSettled(dates.map(date=>publicJson('/schedule/web?'+new URLSearchParams({date,specials:'0'}))));
    const episodes=feeds.flatMap(result=>Array.isArray(result.value)?result.value:[]).filter(episode=>
      Date.parse(episode.airstamp)>now&&/^\d{4}-\d{2}-\d{2}$/.test(episode.airdate||''))
      .sort((a,b)=>Date.parse(a.airstamp)-Date.parse(b.airstamp));
    const shows=new Map();
    for(const episode of episodes){
      const show=episode._embedded?.show;
      const title=show&&scheduleShow(show,episode);
      if(title&&!shows.has(title.id))shows.set(title.id,title);
      if(shows.size>=24)break;
    }
    if(!shows.size)entry.until=Date.now()+120000;
    return [...shows.values()];
  })().catch(()=>{entry.until=Date.now()+120000;return [];});
  upcomingFeed=entry;
  return entry.promise;
}
export async function tvmazeCatalogTitle(id){
  const match=/^tvmaze-(\d{1,10})$/.exec(id||'');
  if(!match)return null;
  const upcoming=(await upcomingTvmazeShows()).find(show=>show.id===id);
  if(upcoming)return upcoming;
  const show=await publicJson('/shows/'+match[1]).catch(()=>null);
  return show?scheduleShow(show):null;
}
