import { createHash } from 'node:crypto';
import { archivePlayback } from './archive-playback.js';
import { commonsPlayback } from './commons-playback.js';
import { researchQA,youtubeResearchUpload } from './research-film.js';
import { alternateTitleStreams,configuredEpisodeStreams,verifiedProviderPages,findPlayback as savedPlayback } from './playback.js';
import { imdbIdForTitle,tmdbIdForTitle,watchOptions } from './watch-options.js';
import { streamingAvailabilitySources,streamingAvailabilityReady } from './streaming-availability.js';
import { titleMetadata } from './omdb.js';
import { episodeIdentity } from './tvmaze.js';

const nexstreamKey=process.env.MOVIEDETECT_NEXSTREAM_API_KEY?.trim();
export const nexstreamReady=Boolean(nexstreamKey);
export const vidsrcReady=process.env.MOVIEDETECT_VIDSRC_ENABLED==='1';
const youtubeKey=process.env.MOVIEDETECT_YOUTUBE_API_KEY;
const verified=new Map();
const videoId=/^[A-Za-z0-9_-]{11}$/;
const channelId=/^UC[A-Za-z0-9_-]{22}$/;
const sourceIds=new Map();
const episodeKey=(id,season,episode)=>id+':'+season+':'+episode;
const directEpisodes=new Map();
const nexstreamOrigin='https://api.codespecters.com';
for(const entry of JSON.parse(process.env.MOVIEDETECT_NEXSTREAM_TV_EMBEDS||'[]')){
  if(!/^[a-z0-9-]{1,80}$/.test(entry?.id)||!Number.isSafeInteger(entry.season)||entry.season<0||
    !Number.isSafeInteger(entry.episode)||entry.episode<1)continue;
  try{
    const url=new URL(entry.url);
    if(url.origin!==nexstreamOrigin||url.username||url.password||!url.pathname.startsWith('/embed/'))continue;
    url.hash='';
    directEpisodes.set(episodeKey(entry.id,entry.season,entry.episode),url.href);
  }catch{}
}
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
const discoveryChannels=(process.env.MOVIEDETECT_YOUTUBE_DISCOVERY_CHANNEL_IDS||'').split(',').map(id=>id.trim())
  .filter(id=>channelId.test(id)).slice(0,3);
export const finderReady=nexstreamReady||vidsrcReady||Boolean(youtubeKey&&(sourceIds.size||discoveryChannels.length));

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

async function verifyUpload(source){
  const [video,publisher]=await Promise.all([youtubeVideo(source.videoId),approvedChannel(source)]);
  const duration=durationSeconds(video?.contentDetails?.duration);
  const title=video?.snippet?.title||'';
  const full=source.handle?/^blood\s*(?:&|and)\s*romance\b/i.test(title)&&duration>=2400:
    Math.abs(duration-source.fullDurationSeconds)<=5;
  if(video?.snippet?.channelId!==publisher||video.status?.privacyStatus!=='public'||
     video.status.embeddable!==true||video.snippet.liveBroadcastContent!=='none'||!full||
     video.contentDetails?.contentRating?.ytRating==='ytAgeRestricted')return {status:'unavailable'};
  return {status:'verified',duration,region:video.contentDetails?.regionRestriction,qualityHeight:video.contentDetails?.definition==='hd'?720:0};
}

export async function researchYoutubeStatus(){
  if(!researchQA||!youtubeKey)return {status:'not-configured'};
  try{return await verifyUpload(youtubeResearchUpload);}
  catch{return {status:'verification-unavailable'};}
}

function youtubePlayableIn(region,country){
  return (!region?.allowed||region.allowed.includes(country))&&!region?.blocked?.includes(country);
}
async function approvedYoutube(id,country){
  const candidates=sourceIds.get(id)||[];
  if(!youtubeKey||!candidates.length)return [];
  const checks=await Promise.allSettled(candidates.map(async source=>{
    const checked=await verifyUpload(source);
    if(checked.status!=='verified'||!youtubePlayableIn(checked.region,country))return null;
    return {id,access:'free',countries:source.countries,qualityHeight:checked.qualityHeight,stream:{type:'youtube',id:source.videoId}};
  }));
  const playable=checks.flatMap(check=>check.value?[check.value]:[]);
  if(!playable.length&&checks.some(check=>check.status==='rejected'))throw new Error('An approved playback source could not be verified.');
  return playable;
}

const youtubeSearchCache=new Map();
async function playbackRuntime(title){
  if(!title||title.type==='tv')return null;
  if(Number.isInteger(title.runtime))return title.runtime;
  const metadata=await titleMetadata(title);
  return Number(/^(\d+) min$/.exec(metadata?.runtime||'')?.[1])||null;
}

async function searchApprovedYoutube(title,country,runtime){
  if(!youtubeKey||!discoveryChannels.length||!runtime)return [];
  const key=title.id+':'+country;
  let result=youtubeSearchCache.get(key);
  if(!result||result.until<=Date.now()){
    result={until:Date.now()+3600000};
    result.promise=(async()=>{
      const queries=await Promise.allSettled(discoveryChannels.map(async channel=>{
        const params=new URLSearchParams({part:'snippet',type:'video',videoEmbeddable:'true',videoSyndicated:'true',
          key:youtubeKey,channelId:channel,q:title.title+' '+title.year,regionCode:country,maxResults:'5'});
        const response=await fetch('https://www.googleapis.com/youtube/v3/search?'+params,{signal:AbortSignal.timeout(4500)});
        if(!response.ok)throw new Error('YouTube search unavailable');
        const {items}=await response.json();
        return (items||[]).flatMap(item=>videoId.test(item.id?.videoId||'')?[{videoId:item.id.videoId,channelId:channel}]:[]);
      }));
      if(queries.every(query=>query.status==='rejected'))throw new Error('YouTube search unavailable');
      return queries.flatMap(query=>query.value||[]);
    })().catch(error=>{youtubeSearchCache.delete(key);throw error;});
    if(youtubeSearchCache.size>=150)youtubeSearchCache.delete(youtubeSearchCache.keys().next().value);
    youtubeSearchCache.set(key,result);
  }
  const normalized=value=>String(value||'').toLowerCase().replaceAll('&',' and ').replace(/[^a-z0-9]+/g,' ').trim();
  const expected=normalized(title.title+' '+title.year);
  const matches=await Promise.allSettled((await result.promise).map(async candidate=>{
    const video=await youtubeVideo(candidate.videoId);
    const label=normalized(video?.snippet?.title).replace(/ full (movie|film)$/,'');
    if(label!==expected)return null;
    const duration=durationSeconds(video?.contentDetails?.duration);
    if(Math.abs(duration-runtime*60)>90)return null;
    const source={...candidate,fullDurationSeconds:duration};
    const checked=await verifyUpload(source);
    return checked.status==='verified'&&youtubePlayableIn(checked.region,country)?
      {id:title.id,access:'free',countries:null,qualityHeight:checked.qualityHeight,stream:{type:'youtube',id:candidate.videoId}}:null;
  }));
  return matches.flatMap(match=>match.value?[match.value]:[]);
}

const youtubePopularity=new Map();
export async function rankYoutubeTitles(entries){
  if(!youtubeKey||entries.length<2)return entries;
  const ids=[...new Set(entries.map(entry=>entry.videoId))];
  const key=ids.join(',');
  let cached=youtubePopularity.get(key);
  if(!cached||cached.until<=Date.now()){
    cached={until:Date.now()+30*60000};
    cached.promise=(async()=>{
      const params=new URLSearchParams({key:youtubeKey,id:ids.join(','),part:'statistics'});
      const response=await fetch('https://www.googleapis.com/youtube/v3/videos?'+params,{signal:AbortSignal.timeout(3000)});
      if(!response.ok)throw new Error('YouTube popularity unavailable');
      const {items}=await response.json();
      return new Map((items||[]).map(item=>[item.id,Number(item.statistics?.viewCount)||0]));
    })().catch(()=>{cached.until=Date.now()+60000;return new Map();});
    if(youtubePopularity.size>=40)youtubePopularity.delete(youtubePopularity.keys().next().value);
    youtubePopularity.set(key,cached);
  }
  const scores=await cached.promise;
  return [...entries].sort((a,b)=>(scores.get(b.videoId)||0)-(scores.get(a.videoId)||0));
}

export function sourceKey(item){
  let identity=item.stream.id||item.stream.url;
  if(item.stream.type==='nexstream'){
    const url=new URL(identity);
    url.searchParams.delete('apikey');
    url.searchParams.delete('progress');
    identity=url.href;
  }
  return createHash('sha256').update(item.stream.type+':'+identity).digest('hex').slice(0,24);
}

export function rankPlayback(items){
  const seen=new Set();
  return items.filter(Boolean)
    .sort((a,b)=>(b.qualityHeight||0)-(a.qualityHeight||0))
    .filter(item=>{
      const key=sourceKey(item)+':'+item.access;
      if(seen.has(key))return false;
      seen.add(key);
      return true;
    });
}

const finderCache=new Map();
export function findPlayback(request){
  if(request.kind==='event')return collectPlayback(request);
  const {kind,id,country,season,episode}=request;
  const key=JSON.stringify([kind,id,country,season,episode]);
  const cached=finderCache.get(key);
  if(!request.refresh&&cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+60000};
  entry.promise=collectPlayback(request).then(result=>{
    if(result.unavailable)entry.until=Date.now()+10000;
    return result;
  }).catch(error=>{if(finderCache.get(key)===entry)finderCache.delete(key);throw error;});
  if(finderCache.size>=300)finderCache.delete(finderCache.keys().next().value);
  finderCache.set(key,entry);
  return entry.promise;
}

function nexstreamSource(kind,title,season,episode){
  if(!nexstreamReady||!title)return null;
  const tmdb=kind==='title'&&title.type!=='tv'?tmdbIdForTitle(title):null;
  const mapped=kind==='episode'?directEpisodes.get(episodeKey(title.id,season,episode)):null;
  const target=mapped||(Number.isSafeInteger(tmdb)&&tmdb>0?'/embed/movie/'+tmdb:null);
  if(!target)return null;
  const url=new URL(target,nexstreamOrigin);
  url.searchParams.set('apikey',nexstreamKey);
  return {id:title.id,access:'free',stream:{type:'nexstream',url:url.href}};
}

async function vidsrcSource(kind,title,season,episode){
  if(!vidsrcReady||!title)return null;
  const movie=kind==='title'&&title.type!=='tv';
  const tv=kind==='episode'&&title.type==='tv';
  if(!movie&&!tv)return null;
  const tmdb=tmdbIdForTitle(title);
  const suppliedImdb=/^tt\d{7,12}$/.test(title.imdbId||'')?title.imdbId:null;
  const imdb=suppliedImdb||(tv?await imdbIdForTitle(title).catch(()=>null):null);
  const tmdbReference=Number.isSafeInteger(tmdb)&&tmdb>0?String(tmdb):null;
  const id=movie?(tmdbReference||imdb):(imdb||tmdbReference);
  if(!id)return null;
  const path=movie?'/embed/movie/'+id:'/embed/tv/'+id+'/'+season+'/'+episode;
  return {id:title.id,access:'free',stream:{type:'vidsrc',url:'https://vidsrc.mov'+path}};
}

async function externalEpisodeOffer(title,country,season,episode){
  if(!streamingAvailabilityReady)return false;
  const id=tmdbIdForTitle(title);
  if(!Number.isSafeInteger(id))return false;
  const [identity,seasons]=await Promise.all([
    episodeIdentity(title,season,episode),streamingAvailabilitySources('tv',id,country,{granularity:'episode'})
  ]);
  if(!identity)return false;
  const matches=seasons.flatMap(group=>group.episodes).filter(item=>item.title?.trim().toLowerCase()===identity.name?.trim().toLowerCase());
  return matches.length===1&&matches[0].sources.some(source=>source.method==='Free'||source.method==='With ads');
}

const interstellarBrowserUrl='https://www.lookmovie2.to/movies/view/0816692-interstellar-2014';
let browserPageCheck;
function interstellarBrowserOption(kind,title){
  if(kind!=='title'||title?.type==='tv'||title?.year!==2014||tmdbIdForTitle(title)!==157336)return null;
  if(!browserPageCheck||browserPageCheck.expires<=Date.now()){
    browserPageCheck={expires:Date.now()+10*60000,promise:(async()=>{
      try{
        const response=await fetch(interstellarBrowserUrl,{redirect:'error',signal:AbortSignal.timeout(2500)});
        if(!response.ok){await response.body?.cancel();return false;}
        const reader=response.body?.getReader();
        if(!reader)return false;
        try{
          const decoder=new TextDecoder();
          let html='';
          while(html.length<65536&&!/<\/title>/i.test(html)){
            const {done,value}=await reader.read();
            if(done)break;
            html+=decoder.decode(value,{stream:true});
          }
          return /<title>[^<]*\bInterstellar\b[^<]*\b2014\b[^<]*<\/title>/i.test(html);
        }finally{await reader.cancel().catch(()=>{});}
      }catch{return false;}
    })()};
  }
  return browserPageCheck.promise.then(pageMatched=>({provider:'LookMovie',url:interstellarBrowserUrl,pageMatched}));
}

const inCountry=(item,country)=>!item.countries||item.countries.includes(country);
async function collectPlayback({kind,id,title,country,season,episode}){
  const nexstream=nexstreamSource(kind,title,season,episode);
  const pages=verifiedProviderPages(kind,id,season,episode);
  if(kind==='episode'){
    const [approved,vidsrc]=await Promise.allSettled([
      approvedYoutube(episodeKey(id,season,episode),country),vidsrcSource(kind,title,season,episode)
    ]);
    const items=rankPlayback([...configuredEpisodeStreams(id,season,episode),...(approved.value||[]),...pages,nexstream,vidsrc.value]).filter(item=>inCountry(item,country));
    if(items.length)return {items};
    const [discovery]=await Promise.allSettled([externalEpisodeOffer(title,country,season,episode)]);
    return {items,externalFree:discovery.value===true,unavailable:[approved,discovery,vidsrc].some(result=>result.status==='rejected')};
  }
  const runtime=kind==='title'?playbackRuntime(title):Promise.resolve(null);
  const [saved,approved,discovered,commons,archive,vidsrc,browser]=await Promise.allSettled([
    savedPlayback(kind,id),
    kind==='title'?approvedYoutube(id,country):[],
    runtime.then(minutes=>searchApprovedYoutube(title,country,minutes)),
    kind==='title'?commonsPlayback(id):null,
    runtime.then(minutes=>archivePlayback(title,minutes)),
    vidsrcSource(kind,title,season,episode),interstellarBrowserOption(kind,title)
  ]);
  const candidates=[saved.value,...(kind==='title'?alternateTitleStreams(id):[]),...(approved.value||[]),...(discovered.value||[]),commons.value,...(archive.value||[]),...pages,nexstream,vidsrc.value]
    .filter(item=>item&&item.stream.type!=='provider'&&inCountry(item,country)&&
      !(item.stream.type==='youtube'&&item.stream.id===title?.trailer));
  const items=rankPlayback(candidates);
  let discovery;
  let discoveryFailed=false;
  if(title&&(!items.length||items.every(item=>['nexstream','vidsrc'].includes(item.stream.type)))){
    try{discovery=await watchOptions(title,country,{includeLogos:false});}catch{discoveryFailed=true;}
  }
  const externalFree=discovery?.sources?.some(source=>['Free','With ads'].includes(source.method))||
    discovery?.groups?.some(([method])=>['Free','With ads'].includes(method));
  return {items,externalFree,browserOption:browser.value||undefined,unavailable:discoveryFailed||[saved,approved,discovered,commons,archive,vidsrc].some(result=>result.status==='rejected')};
}

export function streamWithProgress(item,progress){
  if(item.stream.type!=='nexstream'||!progress)return item.stream;
  const url=new URL(item.stream.url);
  url.searchParams.set('progress',String(progress));
  return {...item.stream,url:url.href};
}
