import { commonsFilm } from './commons-playback.js';
import { researchQA,researchFilm,resolveResearchFilm } from './research-film.js';
import { readFileSync } from 'node:fs';
import { openFilms } from './open-films.js';

export const playbackTrial=process.env.MOVIEDETECT_PLAYBACK_TRIAL==='1';
const trialNativeSources=new Map([
  ['tears-of-steel',{type:'webm',url:'https://media.xiph.org/tearsofsteel/tears_of_steel_1080p.webm'}]
]);

const categories=new Set(['Football','Concerts','Awards']);
const plans=new Set(['movies','live','all']);
const regionHeader=process.env.MOVIEDETECT_REGION_HEADER?.toLowerCase();
function territories(value){
  return Array.isArray(value)?value.filter(country=>typeof country==='string'&&/^[A-Z]{2}$/.test(country)):null;
}
export function playbackCountry(headers){
  const country=regionHeader&&headers[regionHeader];
  return typeof country==='string'&&/^[A-Z]{2}$/i.test(country)?country.toUpperCase():null;
}
export function canViewTerritory(item,headers){
  return item.countries===null||item.countries.includes(playbackCountry(headers));
}
const allowedYoutube=/^[A-Za-z0-9_-]{11}$/;
function safeUrl(value) {
  try { const url=new URL(value); return url.protocol==='https:' && !url.username && !url.password ? url.href:null; }
  catch { return null; }
}
function subtitleTracks(values){
  if(!Array.isArray(values))return [];
  const languages=new Set();
  return values.slice(0,20).flatMap(item=>{
    const url=safeUrl(item?.url);
    if(!url||!new URL(url).pathname.toLowerCase().endsWith('.vtt')||typeof item.language!=='string'||
      !/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(item.language)||typeof item.label!=='string'||!item.label.trim())return [];
    const language=item.language.toLowerCase();
    if(languages.has(language))return [];
    languages.add(language);
    return [{url,language,label:item.label.trim().slice(0,60),kind:item.kind==='captions'?'captions':'subtitles'}];
  });
}
function source(value) {
  if(value?.type==='youtube' && allowedYoutube.test(value.id)) return {type:'youtube',id:value.id};
  const url=safeUrl(value?.url);
  if(url&&value.type==='provider')return {type:value.type,url};
  if(url&&['mp4','hls'].includes(value.type))return {type:value.type,url,subtitles:subtitleTracks(value.subtitles)};
  return null;
}
function loadLibrary() {
  if(!process.env.MOVIEDETECT_STREAMS_FILE) return {events:[],titles:[]};
  const config=JSON.parse(readFileSync(process.env.MOVIEDETECT_STREAMS_FILE,'utf8'));
  return {
    events:(config.events||[]).flatMap(item=>{
      if(!/^[a-z0-9-]{1,80}$/.test(item.id) || !categories.has(item.type) || typeof item.title!=='string' || !Number.isFinite(Date.parse(item.start)) || Date.parse(item.end)<=Date.parse(item.start) || !Number.isFinite(Date.parse(item.end))) return [];
      return [{id:item.id,type:item.type,title:item.title.slice(0,180),note:String(item.note||'').slice(0,400),
        start:new Date(item.start).toISOString(),end:new Date(item.end).toISOString(),
        previewVideoId:allowedYoutube.test(item.previewVideoId||'')?item.previewVideoId:undefined,
        stream:source(item.stream),replay:source(item.replay),access:parseAccess(item.access,'live'),countries:territories(item.countries)}];
    }),
    titles:(config.titles||[]).flatMap(item=>{
      const stream=source(item.stream);
      return stream && /^[a-z0-9-]{1,80}$/.test(item.id)?[{id:item.id,stream,qualityHeight:qualityHeight(item.qualityHeight),access:parseAccess(item.access,'movies'),countries:territories(item.countries)}]:[];
    })
  };
}
function qualityHeight(value){return Number.isInteger(value)&&value>=144&&value<=4320?value:0;}
function parseAccess(value,fallback) {return value==='free'||plans.has(value)?value:fallback;}
const library=loadLibrary();
for(const {id,videoId} of [{id:'bunny',videoId:'YE7VzlLtp-4'},...openFilms]){
  if(!library.titles.some(item=>item.id===id)){
    library.titles.push({id,stream:{type:'youtube',id:videoId},access:'free',countries:null});
  }
}
const isoNow=()=>new Date().toISOString();
export function listEvents(now=isoNow()) {
  return library.events.map(({stream,replay,...event})=>({
    ...event,status:now<event.start?'Upcoming':now<event.end?'Live Now':'Replays',
    playable:now>=event.start && Boolean(now<event.end?stream:replay)
  })).filter(event=>event.status!=='Replays'||event.playable);
}
export function alternateTitleStreams(id){return library.titles.filter(item=>item.id===id).slice(1);}
export function hasLicensedTitles(){return library.titles.length>0;}
export function availableTitleIds(){
  return [...library.titles.map(item=>item.id),commonsFilm.id,...(researchQA?[researchFilm.id]:[])];
}
export async function findPlayback(kind,id){
  if(researchQA&&kind==='title'&&id===researchFilm.id){
    const stream=await resolveResearchFilm();
    return stream?{id,stream,access:'free',countries:null,qualityHeight:480,fullLengthQA:true}:null;
  }
  return resolvePlayback(kind,id);
}
export function resolvePlayback(kind,id,now=isoNow()){
  if(kind==='title'){
    const item=library.titles.find(item=>item.id===id);
    if(!item)return null;
    const trialSource=playbackTrial&&item.stream.type==='youtube'&&trialNativeSources.get(id);
    return trialSource?{...item,stream:trialSource,qualityHeight:1080}:item;
  }
  const event=library.events.find(item=>item.id===id);
  if(!event || now<event.start) return null;
  const stream=now<event.end?event.stream:event.replay;
  return stream?{id,stream,access:event.access,countries:event.countries}:null;
}
