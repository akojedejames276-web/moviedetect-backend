import { researchQA,youtubeResearchUpload } from './research-film.js';
import { canViewTerritory,playbackCountry,findPlayback as savedPlayback } from './playback.js';
import { watchOptions } from './watch-options.js';

const youtubeKey=process.env.MOVIEDETECT_YOUTUBE_API_KEY;
const verified=new Map();
const videoId=/^[A-Za-z0-9_-]{11}$/;
const channelId=/^UC[A-Za-z0-9_-]{22}$/;
const sourceIds=new Map();
const episodeKey=(id,season,episode)=>id+':'+season+':'+episode;
for(const source of JSON.parse(process.env.MOVIEDETECT_APPROVED_YOUTUBE||'[]')){
  if(!/^[a-z0-9-]{1,80}$/.test(source.id)||!videoId.test(source.videoId)||
     !channelId.test(source.channelId)||!Number.isInteger(source.fullDurationSeconds)||source.fullDurationSeconds<=0||
     !(source.countries===null||Array.isArray(source.countries)&&source.countries.every(country=>/^[A-Z]{2}$/.test(country))))continue;
  const episode=source.season!==undefined||source.episode!==undefined;
  if(episode&&(!Number.isSafeInteger(source.season)||source.season<0||!Number.isSafeInteger(source.episode)||source.episode<1))continue;
  const key=episode?episodeKey(source.id,source.season,source.episode):source.id;
  const list=sourceIds.get(key)||[];
  list.push(source);
  sourceIds.set(key,list);
}
if(researchQA){
  const list=sourceIds.get(youtubeResearchUpload.id)||[];
  sourceIds.set(youtubeResearchUpload.id,[...list,youtubeResearchUpload]);
}
export const finderReady=Boolean(youtubeKey&&sourceIds.size);

function durationSeconds(value){
  const parts=/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(value||'');
  return parts?Number(parts[1]||0)*3600+Number(parts[2]||0)*60+Number(parts[3]||0):0;
}

function youtubeVideo(id){
  const cached=verified.get(id);
  if(cached?.until>Date.now())return cached.promise;
  const params=new URLSearchParams({id,key:youtubeKey,part:'snippet,status,contentDetails'});
  const entry={until:Date.now()+5*60000};
  entry.promise=fetch('https://www.googleapis.com/youtube/v3/videos?'+params,{signal:AbortSignal.timeout(4500)})
    .then(async response=>{
      if(!response.ok)throw new Error('YouTube verification unavailable');
      const {items}=await response.json();
      return items?.find(video=>video.id===id)||null;
    }).catch(error=>{
      if(verified.get(id)===entry)verified.delete(id);
      throw error;
    });
  verified.set(id,entry);
  return entry.promise;
}

let researchChannel;
async function approvedChannel(source){
  if(!source.handle)return source.channelId;
  if(!researchChannel){
    const params=new URLSearchParams({forHandle:source.handle,key:youtubeKey,part:'id'});
    researchChannel=fetch('https://www.googleapis.com/youtube/v3/channels?'+params,{signal:AbortSignal.timeout(4500)})
      .then(async response=>{
        if(!response.ok)throw new Error('YouTube publisher verification unavailable');
        const {items}=await response.json();
        const id=items?.[0]?.id;
        if(!channelId.test(id||''))throw new Error('YouTube publisher could not be confirmed');
        return id;
      }).catch(error=>{researchChannel=null;throw error;});
  }
  return researchChannel;
}

async function verifyUpload(source,headers){
  const [video,publisher]=await Promise.all([youtubeVideo(source.videoId),approvedChannel(source)]);
  const duration=durationSeconds(video?.contentDetails?.duration);
  const title=video?.snippet?.title||'';
  const full=source.handle?/^blood\s*(?:&|and)\s*romance\b/i.test(title)&&duration>=2400:
    Math.abs(duration-source.fullDurationSeconds)<=5;
  if(video?.snippet?.channelId!==publisher||video.status?.privacyStatus!=='public'||
     video.status.embeddable!==true||video.snippet.liveBroadcastContent!=='none'||!full||
     video.contentDetails?.contentRating?.ytRating==='ytAgeRestricted')return {status:'unavailable'};
  const {allowed,blocked}=video.contentDetails?.regionRestriction||{};
  const market=playbackCountry(headers);
  if((Array.isArray(allowed)||blocked?.length)&&
     (!market||(Array.isArray(allowed)&&!allowed.includes(market))||blocked?.includes(market))){
    return {status:'region-restricted',duration};
  }
  return {status:'verified',duration};
}

export async function researchYoutubeStatus(headers){
  if(!researchQA||!youtubeKey)return {status:'not-configured'};
  try{return await verifyUpload(youtubeResearchUpload,headers);}
  catch{return {status:'verification-unavailable'};}
}

async function approvedYoutube(id,headers){
  const candidates=(sourceIds.get(id)||[]).filter(item=>canViewTerritory(item,headers));
  if(!youtubeKey||!candidates.length)return null;
  const checks=await Promise.allSettled(candidates.map(async source=>{
    if((await verifyUpload(source,headers)).status!=='verified')return null;
    return {id,access:'free',countries:source.countries,stream:{type:'youtube',id:source.videoId}};
  }));
  const playable=checks.find(check=>check.status==='fulfilled'&&check.value)?.value;
  if(!playable&&checks.some(check=>check.status==='rejected'))throw new Error('An approved playback source could not be verified.');
  return playable||null;
}

export async function findPlayback({kind,id,title,country,headers,season,episode}){
  if(kind==='episode'){
    try{return {item:await approvedYoutube(episodeKey(id,season,episode),headers)};}
    catch{return {item:null,unavailable:true};}
  }
  let saved;
  let savedFailed=false;
  try{saved=await savedPlayback(kind,id);}
  catch{savedFailed=true;}
  if(saved||kind==='event')return {item:saved,unavailable:savedFailed};
  const [approved,discovery]=await Promise.allSettled([
    approvedYoutube(id,headers),
    title?watchOptions(title,country,{includeLogos:false}):null
  ]);
  const sources=discovery.value?.sources||[];
  const offers=sources.filter(source=>['Free','With ads'].includes(source.method));
  const groups=discovery.value?.groups||[];
  const directory=groups.some(([method])=>['Free','With ads'].includes(method))?discovery.value.tmdbLink:null;
  return {item:approved.value||null,offers,directory,unavailable:savedFailed||approved.status==='rejected'||discovery.status==='rejected'};
}
