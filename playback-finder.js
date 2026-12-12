import { createHash } from 'node:crypto';
import { archivePlayback } from './archive-playback.js';
import { commonsPlayback } from './commons-playback.js';
import { alternateTitleStreams,configuredEpisodeStreams,verifiedProviderPages,findPlayback as savedPlayback } from './playback.js';
import { imdbIdForTitle,tmdbIdForTitle,tmdbPlaybackRuntime,watchOptions } from './watch-options.js';
import { streamingAvailabilitySources,streamingAvailabilityReady } from './streaming-availability.js';
import { titleMetadata } from './omdb.js';
import { episodeIdentity } from './tvmaze.js';

const nexstreamKey=process.env.MOVIEDETECT_NEXSTREAM_API_KEY?.trim();
export const nexstreamReady=Boolean(nexstreamKey);
export const vidsrcReady=process.env.MOVIEDETECT_VIDSRC_ENABLED==='1';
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
export const finderReady=nexstreamReady||vidsrcReady;

async function playbackRuntime(title){
  if(!title||title.type==='tv')return null;
  if(Number.isInteger(title.runtime)&&title.runtime>0)return title.runtime;
  const tmdbRuntime=await tmdbPlaybackRuntime(title).catch(()=>null);
  if(tmdbRuntime)return tmdbRuntime;
  const metadata=await titleMetadata(title);
  return Number(/^(\d+) min$/.exec(metadata?.runtime||'')?.[1])||null;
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
  return {id:title.id,access:'movies',stream:{type:'nexstream',url:url.href}};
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
  return {id:title.id,access:'movies',stream:{type:'vidsrc',url:'https://vidsrc.mov'+path}};
}

async function episodeOffers(title,country,identity){
  if(!streamingAvailabilityReady)return [];
  const id=tmdbIdForTitle(title);
  if(!Number.isSafeInteger(id))return [];
  const [episode,seasons]=await Promise.all([
    identity,streamingAvailabilitySources('tv',id,country,{granularity:'episode'})
  ]);
  if(!episode)return [];
  const matches=seasons.flatMap(group=>group.episodes).filter(item=>item.title?.trim().toLowerCase()===episode.name?.trim().toLowerCase());
  return matches.length===1?matches[0].sources:[];
}

const freeOfferMethods=new Set(['Free','With ads']);
const freeOffer=source=>freeOfferMethods.has(source.method);
function playableProviderPages(pages,offers){
  const freeLinks=new Set(offers.filter(freeOffer).map(source=>source.url));
  return pages.filter(page=>!page.freeOfferUrl||freeLinks.has(page.freeOfferUrl));
}

async function collectPlayback({kind,id,title,country,season,episode}){
  const nexstream=nexstreamSource(kind,title,season,episode);
  const pages=verifiedProviderPages(kind,id,season,episode);
  if(kind==='episode'){
    const configured=configuredEpisodeStreams(id,season,episode);
    const identity=streamingAvailabilityReady||configured.length?
      episodeIdentity(title,season,episode).catch(()=>null):Promise.resolve(null);
    const runtime=configured.length?tmdbPlaybackRuntime(title,season,episode).catch(()=>null):Promise.resolve(null);
    const [vidsrc,discovery]=await Promise.allSettled([
      vidsrcSource(kind,title,season,episode),
      episodeOffers(title,country,identity)
    ]);
    const offers=discovery.value||[];
    const items=rankPlayback([...configured,...playableProviderPages(pages,offers),nexstream,vidsrc.value]);
    const minutes=await runtime||(await identity)?.runtime;
    return {items,externalFree:offers.some(freeOffer),expectedDurationSeconds:minutes?minutes*60:undefined,
      unavailable:[discovery,vidsrc].some(result=>result.status==='rejected')};
  }
  const runtime=kind==='title'?playbackRuntime(title):Promise.resolve(null);
  const [saved,commons,archive,vidsrc,discovery]=await Promise.allSettled([
    savedPlayback(kind,id),
    kind==='title'?commonsPlayback(id):null,
    runtime.then(minutes=>archivePlayback(title,minutes)),
    vidsrcSource(kind,title,season,episode),
    title?watchOptions(title,country,{includeLogos:false,keepOfferLinks:true}):null
  ]);
  const offers=discovery.value?.sources||[];
  const candidates=[saved.value,...(kind==='title'?alternateTitleStreams(id):[]),commons.value,...(archive.value||[]),...playableProviderPages(pages,offers),nexstream,vidsrc.value]
    .filter(item=>item&&item.stream.type!=='provider');
  const items=rankPlayback(candidates);
  const externalFree=offers.some(freeOffer)||discovery.value?.groups?.some(([method])=>freeOfferMethods.has(method));
  return {items,externalFree,expectedDurationSeconds:(await runtime.catch(()=>null))*60||undefined,
    unavailable:[saved,commons,archive,vidsrc,discovery].some(result=>result.status==='rejected')};
}

export function streamWithProgress(item,progress){
  if(item.stream.type!=='nexstream'||!progress)return item.stream;
  const url=new URL(item.stream.url);
  url.searchParams.set('progress',String(progress));
  return {...item.stream,url:url.href};
}
