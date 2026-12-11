import { monnifyReady,monnifyTestMode } from './monnify.js';
import { authorizeCatalogSync } from './catalog-sync-auth.js';
import { indexEnabled,indexedTitle,searchIndex,syncCatalog } from './catalog-index.js';
import { humanSiteKey } from './human-verification.js';
import { sourceRatings,rateSource } from './playback-ratings.js';
import { sportsHighlights } from './sports-highlights.js';
import { episodeSchedule,tvmazePremiumStatus,upcomingTvmazeShows,tvmazeCatalogTitle } from './tvmaze.js';
import { omdbReady,titleMetadata } from './omdb.js';
import { streamingAvailabilityReady,streamingAvailabilitySources } from './streaming-availability.js';
import { discoverCatalog,homeFeed,findHomeTitle,homeTitles,lookupMovie,movieReference,usesTmdbDiscovery } from './home-feed.js';
import { tmdbReady } from './tmdb-client.js';
import { titleExtras,seasonEpisodes,personDetails,searchTmdb,catalogProviders } from './tmdb-enrichment.js';
import { commonsFilm,isCommonsTitle } from './commons-playback.js';
import { findPlayback,finderReady,researchYoutubeStatus,sourceKey,rankYoutubeTitles,nexstreamReady,vidsrcReady,streamWithProgress } from './playback-finder.js';
import { researchQA,researchFilm,youtubeResearchFilm,youtubeResearchUpload } from './research-film.js';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash,timingSafeEqual } from 'node:crypto';
import { matchCatalog } from './matcher.js';
import { adminApi,disabledPlaybackSources } from './admin.js';
import { viewerApi } from './viewer.js';
import { accountApi,getUser,playbackOnboarding } from './accounts.js';
import { supabaseAuthReady } from './supabase-auth.js';
import { titles, prices, plans } from './catalog.js';
import { aiRank,aiReady,baseUrl,emailReady,supportReady,transcribe } from './integrations.js';
import { billingApi,accessGranted,getQuote,validPlan,premiumPrices,subscriptionPrices } from './billing.js';
import { tmdbIdForTitle,providerReady,watchOptions,regionalFreeMovies,findTitlePreview,regionalTrending } from './watch-options.js';
import { listEvents,availableTitleIds,resolvePlayback,playbackTrial,playbackCountry } from './playback.js';

const matcherSource=await readFile(new URL('./matcher.js',import.meta.url));
const proxySecret=process.env.MOVIEDETECT_PROXY_TOKEN;
const hash=value=>createHash('sha256').update(value).digest();
const proxyHash=proxySecret?hash(proxySecret):null;
function permitted(req,path){
  if(!proxyHash || path==='/api/health' || path==='/api/billing/monnify/webhook')return true;
  const supplied=req.headers['x-moviedetect-proxy'];
  return typeof supplied==='string'&&timingSafeEqual(proxyHash,hash(supplied));
}
const json = (res,status,data) => { res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'}); res.end(JSON.stringify(data)); };
async function readRaw(req,limit=8192) {
  const chunks=[];
  let size=0;
  for await (const chunk of req) {
    size+=chunk.length;
    if(size>limit)throw new Error('Request is too large');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
async function readBody(req,limit){return JSON.parse((await readRaw(req,limit)).toString('utf8'));}
const limits=new Map();
function limited(req,key,maximum){
  const now=Date.now();
  const identifier=key+':'+req.socket.remoteAddress;
  const old=limits.get(identifier);
  if(limits.size>1000)for(const [id,entry] of limits)if(entry.until<=now)limits.delete(id);
  const entry=old&&old.until>now?old:{count:0,until:now+60000};
  entry.count++;
  limits.set(identifier,entry);
  return entry.count>maximum;
}
const supportEmailAddress=process.env.MOVIEDETECT_SUPPORT_EMAIL||'';
const supportPhone=process.env.MOVIEDETECT_SUPPORT_PHONE||'';
const supportContact={
  email:/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(supportEmailAddress)?supportEmailAddress:null,
  phone:/^\+[1-9]\d{7,14}$/.test(supportPhone)?supportPhone:null
};
const supportChannels=Object.fromEntries(Object.entries({
  WhatsApp:process.env.MOVIEDETECT_SUPPORT_WHATSAPP,
  Instagram:process.env.MOVIEDETECT_SUPPORT_INSTAGRAM,
  Facebook:process.env.MOVIEDETECT_SUPPORT_FACEBOOK,
  X:process.env.MOVIEDETECT_SUPPORT_X
}).flatMap(([name,value])=>{
  try{
    const url=new URL(value);
    const expected={WhatsApp:['wa.me','api.whatsapp.com'],Instagram:['instagram.com','www.instagram.com'],
      Facebook:['facebook.com','www.facebook.com'],X:['x.com','www.x.com']}[name];
    return url.protocol==='https:'&&!url.username&&!url.password&&expected.includes(url.hostname)?[[name,url.href]]:[];
  }catch{return [];}
}));
const audioFormats={'audio/webm':'webm','video/webm':'webm','audio/mp4':'m4a','audio/mpeg':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/ogg':'ogg','audio/flac':'flac'};
async function rank(clue,language){
  const indexed=await searchIndex({query:clue,limit:32}).catch(()=>[]);
  const candidates=[...new Map([...indexed,...titles].map(title=>[title.id,title])).values()];
  if(aiReady){
    try{return await aiRank(clue,candidates,['en','fr','es'].includes(language)?language:'en');}catch {}
  }
  const results=matchCatalog(clue,candidates);
  return {results,engine:'local-clue-matching',followUp:results.length>1?'Do you remember a line, cast member, or another detail?':''};
}
const recommendationCache=new Map();
let recommendationRetryAt=0;
async function titleRecommendations(title,language){
  const key=title.id+':'+language;
  const cached=recommendationCache.get(key);
  if(cached?.until>Date.now())return cached.promise;
  if(!aiReady||Date.now()<recommendationRetryAt)return {engine:'catalog',ids:[]};
  const matches=titles.filter(item=>item.id!==title.id&&(item.type||'movie')===(title.type||'movie')&&!item.sample);
  const genres=new Set(title.genres||[title.genre]);
  const related=matches.filter(item=>(item.genres||[item.genre]).some(genre=>genres.has(genre)))
    .sort((a,b)=>(b.rating||0)-(a.rating||0)).slice(0,5);
  const candidates=matches.filter(item=>!related.includes(item));
  const promise=aiRank('Recommend other titles for a viewer who enjoyed '+title.title+
    '. Consider its story, genre, and mood: '+title.description,candidates,language).then(result=>({
      engine:'ai-catalog',ids:result.results.map(item=>item.id)
    })).catch(()=>{
      recommendationCache.delete(key);
      recommendationRetryAt=Date.now()+60000;
      return {engine:'catalog',ids:[]};
    });
  recommendationCache.set(key,{until:Date.now()+3600000,promise});
  return promise;
}
const catalogTitle=async id=>titles.find(title=>title.id===id)||await indexedTitle(id).catch(()=>null)||await findHomeTitle(id)||await tvmazeCatalogTitle(id);
function freeCatalogTitle(title){
  if(!Number.isFinite(title?.rating)||title.rating<=0||title.rating>=5||!Number.isInteger(title.year))return false;
  const cutoff=new Date();
  cutoff.setUTCFullYear(cutoff.getUTCFullYear()-12);
  const released=title.releaseDate||title.premiere;
  return /^\d{4}-\d{2}-\d{2}$/.test(released||'')?
    released<=cutoff.toISOString().slice(0,10):title.year<=cutoff.getUTCFullYear();
}
createServer(async (req,res) => {
  try {
    const url = new URL(req.url,'http://localhost');
    const path=url.pathname;
    if(path==='/internal/catalog-sync'&&req.method==='POST'){
      if(!indexEnabled||!await authorizeCatalogSync(req.headers.authorization))return json(res,404,{error:'Not found'});
      try{return json(res,200,await syncCatalog());}
      catch(error){
        console.warn('Catalog synchronization failed:',error.message);
        return json(res,503,{error:'Catalog synchronization could not finish.'});
      }
    }
    if(!permitted(req,path))return json(res,403,{error:'Use the MovieDetect frontend to access this API.'});
    if(path.startsWith('/api/admin/')){
      return await adminApi(req,res,url,{json,readBody,catalog:()=>[...new Map([...homeTitles(),...titles].map(item=>[item.id,item])).values()],
        integrations:{NexStream:nexstreamReady,VidSrc:vidsrcReady,'Playback Finder':finderReady,OpenAI:aiReady,'Watch providers':providerReady,
          'Email verification':Boolean(emailReady&&baseUrl),'Support email':supportReady,OMDb:omdbReady,Monnify:monnifyReady}});
    }
    if(path==='/api/offline-matcher.js' && req.method==='GET'){
      res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Content-Length':matcherSource.length,'Cache-Control':'no-cache'});
      return res.end(matcherSource);
    }
    if(req.method==='GET'&&path==='/api/watch-free'){
      const country=url.searchParams.get('country')||'';
      if(!/^[A-Z]{2}$/.test(country))return json(res,400,{error:'Choose a viewing region.'});
      if(limited(req,path,65))return json(res,429,{error:'Try again in a minute.'});
      const page=Number(url.searchParams.get('page')||1);
      if(!Number.isSafeInteger(page)||page<1)return json(res,400,{error:'Choose a valid results page.'});
      const youtubeOnly=url.searchParams.get('scope')==='youtube';
      const inAppOnly=url.searchParams.get('scope')==='in-app'||youtubeOnly;
      const trial=playbackTrial&&url.searchParams.get('scope')==='trial';
      const youtube=researchQA&&page===1?researchYoutubeStatus(req.headers):null;
      const local=(page===1?titles:[]).filter(title=>title.type!=='tv').flatMap(title=>{
        if(title.id===commonsFilm.id||title.id===researchFilm.id)return [{id:title.id,title:title.title,year:title.year,
          genre:title.genre,productionCountries:title.productionCountries,rating:title.rating,kind:'in-app',
          provider:title.id===commonsFilm.id?'Wikimedia Commons':'Internet Archive'}];
        const stream=resolvePlayback('title',title.id);
        if(stream?.access==='free'){
          const movie={id:title.id,title:title.title,year:title.year,genre:title.genre,productionCountries:title.productionCountries,rating:title.rating,description:title.description};
          if(trial&&stream.stream.type==='provider'){
            return [{...movie,kind:'external',provider:'official provider',url:stream.stream.url}];
          }
          const videoId=stream.stream.type==='youtube'?stream.stream.id:title.youtubeVideoId;
          const providers=[
            ...(videoId?['YouTube']:[]),...(isCommonsTitle(title.id)?['Wikimedia Commons']:[]),
            ...(title.id==='tears-of-steel'?['Xiph.org']:[]),
            ...(stream.stream.type==='hls'||stream.stream.type==='mp4'?['Direct stream']:[])
          ];
          return [{...movie,kind:'in-app',provider:providers[0],providers,videoId}];
        }
        if(inAppOnly)return [];
        const provider=title.freeProvider;
        return provider?.market===country?[{id:title.id,title:title.title,year:title.year,kind:'external',
          provider:provider.name,url:provider.url,method:'Free'}]:[];
      });
      if((await youtube)?.status==='verified'){
        const {id,title,year}=youtubeResearchFilm;
        const videoId=youtubeResearchUpload.videoId;
        local.unshift({id,title,year,genre:youtubeResearchFilm.genre,productionCountries:youtubeResearchFilm.productionCountries,kind:'in-app',provider:'YouTube',videoId,
          poster:'https://i.ytimg.com/vi/'+videoId+'/hqdefault.jpg'});
      }
      const publicMovie=({videoId,...movie})=>movie;
      if(inAppOnly){
        const selected=youtubeOnly?await rankYoutubeTitles(local.filter(movie=>movie.provider==='YouTube')):local;
        if(youtubeOnly)selected.sort((a,b)=>Number(b.year===2020)-Number(a.year===2020));
        return json(res,200,{country,movies:selected.map(publicMovie),nextPage:null});
      }
      const {items,nextPage}=await regionalFreeMovies(country,page);
      const external=items.filter(item=>!local.some(title=>title.title.toLowerCase()===item.title.toLowerCase()));
      const matches=[...local,...external.map(item=>({...item,kind:'external'}))];
      return json(res,200,{country,movies:matches.map(publicMovie),nextPage});
    }
    if(req.method==='GET'&&/^\/api\/movies\/(?:tmdb-tv|tvmaze)-\d{1,12}$/.test(path)){
      if(limited(req,path,45))return json(res,429,{error:'Try again in a minute.'});
      const movie=await catalogTitle(path.split('/').at(-1));
      return movie?json(res,200,{movie}):json(res,404,{error:'Title not found.'});
    }
    if(req.method==='GET'&&path==='/api/catalog/discover'){
      if(limited(req,path,60))return json(res,429,{error:'Try again in a minute.'});
      try{
        const params=url.searchParams;
        if(usesTmdbDiscovery(params))return json(res,200,await discoverCatalog(params));
        const kind=params.get('type')==='tv'?'tv':'movie';
        const indexPage=Math.min(500,Math.max(1,parseInt(params.get('page'),10)||1));
        const results=await searchIndex({kind,query:(params.get('q')||'').slice(0,150),
          year:params.get('year')||'',rating:Number(params.get('rating'))||0,genre:params.get('genre')||'',
          country:params.get('country')||'',sort:params.get('sort'),offset:(indexPage-1)*24,limit:25}).catch(()=>[]);
        if(results.length)return json(res,200,{results:results.slice(0,24),nextPage:indexPage<500&&results.length>24?indexPage+1:null,source:'index'});
        if(params.get('index')==='1')return json(res,200,{results:[],nextPage:null,source:'index'});
        return json(res,200,await discoverCatalog(params));
      }
      catch{return json(res,503,{error:'The extended catalog is temporarily unavailable.'});}
    }
    if(req.method==='GET'&&['/api/catalog/search','/api/catalog/providers','/api/catalog/person','/api/catalog/title','/api/catalog/season'].includes(path)){
      if(limited(req,path,90))return json(res,429,{error:'Try again in a minute.'});
      if(!tmdbReady)return json(res,503,{error:'TMDB catalog is unavailable.'});
      const params=url.searchParams;
      const language=params.get('language');
      try{
        if(path==='/api/catalog/search'){
          const q=(params.get('q')||'').trim();
          const scope=params.get('scope')||'all';
          const page=Math.min(500,Math.max(1,parseInt(params.get('page'),10)||1));
          if(!q||q.length>150||!['all','movie','tv','person'].includes(scope))
            return json(res,400,{error:'Enter a valid search query.'});
          return json(res,200,await searchTmdb({q,scope,page,language}));
        }
        if(path==='/api/catalog/providers'){
          const type=params.get('type');
          const market=params.get('market')||'';
          if(!['movie','tv'].includes(type)||!/^[A-Z]{2}$/.test(market))
            return json(res,400,{error:'Choose a title type and viewing market.'});
          return json(res,200,{providers:await catalogProviders(type,market,language)});
        }
        const id=params.get('id')||'';
        if(path==='/api/catalog/person'){
          if(!/^[1-9]\d{0,11}$/.test(id))return json(res,400,{error:'Choose a valid person.'});
          const person=await personDetails(id,language);
          return person?json(res,200,{person}):json(res,404,{error:'Person not found.'});
        }
        if(!/^[a-z0-9-]{1,80}$/.test(id))return json(res,400,{error:'Choose a valid title.'});
        const title=await catalogTitle(id);
        if(!title)return json(res,404,{error:'Title not found.'});
        if(path==='/api/catalog/title')return json(res,200,{details:await titleExtras(title,language)});
        const season=params.get('season')||'';
        if(title.type!=='tv'||!/^\d{1,3}$/.test(season))return json(res,400,{error:'Choose a valid season.'});
        const data=await seasonEpisodes(title,Number(season),language);
        return data?json(res,200,{season:data}):json(res,404,{error:'Season not found.'});
      }catch{return json(res,503,{error:'TMDB catalog is temporarily unavailable.'});}
    }
    if(req.method==='GET'&&path==='/api/schedule/upcoming'){
      if(limited(req,path,60))return json(res,429,{error:'Try again in a minute.'});
      return json(res,200,{shows:await upcomingTvmazeShows()});
    }
    if(req.method==='GET'&&path==='/api/events/highlights'){
      const country=url.searchParams.get('country')||'US';
      if(!/^[A-Z]{2}$/.test(country))return json(res,400,{error:'Choose a viewing region.'});
      if(limited(req,path,60))return json(res,429,{error:'Try again in a minute.'});
      return json(res,200,{highlights:await sportsHighlights(country)});
    }
    if(req.method==='GET'&&path==='/api/home-feed')return json(res,200,await homeFeed());
    if(req.method==='GET'&&path==='/api/regional-trending'){
      const country=url.searchParams.get('country')||'';
      if(!/^[A-Z]{2}$/.test(country))return json(res,400,{error:'Choose a viewing region.'});
      if(limited(req,path,65))return json(res,429,{error:'Try again in a minute.'});
      return json(res,200,{country,ids:await regionalTrending(country)});
    }
    if(req.method==='GET'&&path==='/api/title-preview'){
      const title=await catalogTitle(url.searchParams.get('id'));
      if(!title)return json(res,404,{error:'Title not found.'});
      if(limited(req,path,65))return json(res,429,{error:'Try again in a minute.'});
      return json(res,200,{trailer:title.trailer||await findTitlePreview(title)});
    }
    if(req.method==='GET'&&path==='/api/episode-schedule'){
      if(limited(req,path,60))return json(res,429,{error:'Try again in a minute.'});
      const title=await catalogTitle(url.searchParams.get('id'));
      if(title?.type!=='tv')return json(res,404,{error:'TV show not found.'});
      return json(res,200,{schedule:await episodeSchedule(title)});
    }
    if(req.method==='GET'&&path==='/api/title-metadata'){
      if(!omdbReady)return json(res,200,{metadata:null});
      if(limited(req,path,60))return json(res,429,{error:'Try again in a minute.'});
      const title=await catalogTitle(url.searchParams.get('id'));
      if(!title)return json(res,404,{error:'Title not found.'});
      return json(res,200,{metadata:await titleMetadata(title)});
    }
    if(req.method==='GET' && path==='/api/watch-options'){
      const country=url.searchParams.get('country')||'';
      const title=await catalogTitle(url.searchParams.get('id'));
      if(!title||! /^[A-Z]{2}$/.test(country))return json(res,400,{error:'Choose a title and market.'});
      if(providerReady&&limited(req,'providers',100))return json(res,429,{error:'Too many provider requests.'});
      const granularity=url.searchParams.get('granularity')||'show';
      const requestedLanguage=url.searchParams.get('language');
      const language=['en','es','fr','tr'].includes(requestedLanguage)?requestedLanguage:'en';
      if(!['show','season','episode'].includes(granularity)||(granularity!=='show'&&title.type!=='tv'))
        return json(res,400,{error:'Choose valid series details.'});
      try {
        if(granularity==='show')return json(res,200,await watchOptions(title,country,{language}));
        const id=tmdbIdForTitle(title);
        const seasons=streamingAvailabilityReady&&Number.isSafeInteger(id)?
          await streamingAvailabilitySources('tv',id,country,{language,granularity}):[];
        return json(res,200,{seasons});
      }
      catch{return json(res,502,{error:'Watch providers are temporarily unavailable.'});}
    }
    if(['/api/viewer/recommendations','/api/viewer/releases','/api/billing/payment-method'].includes(path)&&limited(req,path,30))
      return json(res,429,{error:'Try again in a minute.'});
    if(path==='/api/viewer'||path.startsWith('/api/viewer/'))return await viewerApi(req,res,path,readBody,json);
    if(path.startsWith('/api/billing/'))return await billingApi(req,res,path,readBody,readRaw,json);
    if(researchQA&&req.method==='GET'&&path==='/api/research/youtube-status'){
      if(limited(req,path,15))return json(res,429,{error:'Try again in a minute.'});
      return json(res,200,await researchYoutubeStatus(req.headers));
    }
    if(req.method==='GET'&&path==='/api/playback-availability'){
      const kind=url.searchParams.get('kind')==='event'?'event':'title';
      const ids=[...new Set((url.searchParams.get('ids')||'').split(','))];
      if(ids.length>8||ids.some(id=>!/^[a-z0-9-]{1,80}$/.test(id)))return json(res,400,{error:'Choose up to eight catalog titles.'});
      if(limited(req,path,40))return json(res,429,{error:'Try again in a minute.'});
      const user=await getUser(req);
      const disabled=await disabledPlaybackSources();
      const results=await Promise.all(ids.map(async id=>{
        const saved=resolvePlayback(kind,id);
        if(!saved||saved.stream.type==='provider'||disabled.has(saved.stream.type))return [id,'unchecked'];
        if(kind==='title'&&!user)return [id,'unchecked'];
        const freeWithAccount=saved.access==='movies'&&kind==='title'&&freeCatalogTitle(await catalogTitle(id));
        return [id,freeWithAccount||await accessGranted(user,saved.access)?'available':'membership'];
      }));
      return json(res,200,{titles:Object.fromEntries(results)});
    }
    if((req.method==='GET'||req.method==='POST')&&path==='/api/playback'){
      const ratingRequest=req.method==='POST';
      const kind=url.searchParams.get('kind');
      if(!['title','episode','event'].includes(kind))return json(res,400,{error:'Choose a title or event.'});
      const user=await getUser(req);
      if((ratingRequest||kind!=='event')&&!user)return json(res,401,{error:'Create a free account or sign in to watch.'});
      if(limited(req,path,75))return json(res,429,{error:'Try again in a minute.'});
      const id=url.searchParams.get('id');
      const title=kind==='event'?null:await catalogTitle(id);
      const season=Number(url.searchParams.get('season'));
      const episode=Number(url.searchParams.get('episode'));
      if(kind==='episode'&&(title?.type!=='tv'||!url.searchParams.has('season')||
        !Number.isSafeInteger(season)||season<0||!Number.isSafeInteger(episode)||episode<1)){
        return json(res,400,{error:'Choose a TV show, season, and episode.'});
      }
      const requestedCountry=url.searchParams.get('country')?.toUpperCase();
      const country=playbackCountry(req.headers)||(/^[A-Z]{2}$/.test(requestedCountry)?requestedCountry:'US');
      if(kind==='title'&&!title)return json(res,404,{error:'Title not found.'});
      const skipped=new Set((url.searchParams.get('skip')||'').split(',').slice(0,16).filter(key=>/^[a-f0-9]{24}$/.test(key)));
      const refresh=!ratingRequest&&url.searchParams.get('retry')==='1';
      const [result,disabled]=await Promise.all([
        findPlayback({kind,id,title,country,season,episode,headers:req.headers,refresh}),disabledPlaybackSources()
      ]);
      const freeWithAccount=Boolean(user&&freeCatalogTitle(title));
      const items=result.items.filter(item=>!disabled.has(item.stream.type)).map(item=>
        freeWithAccount&&item.access==='movies'?{...item,access:'free'}:item);
      if(!items.length){
        const error=result.externalFree?'A free listing exists, but there is no verified in-app stream for this title.':
          result.unavailable?'A playback source could not be checked. Please try again.':'No verified in-app stream is available.';
        return json(res,result.unavailable&&!result.externalFree?503:404,{error});
      }
      const grants=await Promise.all(items.map(item=>accessGranted(user,item.access)));
      const eligible=items.filter((_,index)=>grants[index]);
      if(!eligible.length)return json(res,403,{error:'This stream requires an active membership.'});
      const active=new Map();
      for(const candidate of eligible){
        const key=sourceKey(candidate);
        if(!skipped.has(key)&&!active.has(key))active.set(key,candidate);
      }
      const desired=url.searchParams.get('source');
      const prefix=[kind,id,kind==='episode'?season:'',kind==='episode'?episode:''].join(':')+':';
      if(desired&&!active.has(desired))return json(res,404,{error:'This playback source is no longer available.'});
      if(ratingRequest){
        if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Expected JSON.'});
        const {rating}=await readBody(req);
        if(!desired||!Number.isInteger(rating)||rating<1||rating>5)return json(res,400,{error:'Choose a rating from 1 to 5.'});
        return json(res,200,{rating:await rateSource(prefix+desired,user.id,rating)});
      }
      const ratings=await sourceRatings([...active.keys()].map(key=>prefix+key),user?.id).catch(()=>new Map());
      const choices=[...active].map(([key,candidate])=>{
        const {type,url,subtitles}=candidate.stream;
        const host=url?new URL(url).hostname:'';
        const provider=type==='provider-page'?candidate.stream.provider:type==='nexstream'?'NexStream':type==='vidsrc'?'VidSrc':type==='youtube'?'YouTube':
          host==='upload.wikimedia.org'?'Wikimedia Commons':host==='archive.org'?'Internet Archive':
          host==='media.xiph.org'?'Xiph.org':'Direct stream';
        const embedOnly=['nexstream','vidsrc'].includes(type);
        return {key,provider,providerPage:type==='provider-page',manualOnly:embedOnly,embedOnly,qualityHeight:candidate.qualityHeight||null,subtitles:subtitles?.length||0,
          rating:ratings.get(prefix+key)||null};
      }).sort((a,b)=>Number(a.manualOnly)-Number(b.manualOnly)||Number(a.embedOnly)-Number(b.embedOnly)||(b.qualityHeight||0)-(a.qualityHeight||0)||
        (b.rating?.average||0)-(a.rating?.average||0)||(b.rating?.votes||0)-(a.rating?.votes||0));
      const selected=desired||choices.find(choice=>!choice.manualOnly)?.key;
      const item=active.get(selected);
      if((item&&item.access!=='free')||(!selected&&choices.length&&[...active.values()].every(candidate=>candidate.access!=='free'))){
        const step=await playbackOnboarding(user);
        if(step)return json(res,step.code==='PLAYBACK_AGREEMENT_REQUIRED'?428:503,step);
      }
      if(!selected&&choices.length)return json(res,200,{requiresSelection:true,sources:choices});
      if(!item)return json(res,result.unavailable?503:404,{error:result.unavailable?
        'The Finder could not finish checking other sources. Try again.':
        result.externalFree?'A free provider lists this title, but the Finder found no other in-app stream.':
        'No other eligible in-app source is available for this title.'});
      const capApplies=playbackTrial&&item.access!=='free'&&!item.fullLengthQA&&kind==='title'&&['mp4','webm','hls'].includes(item.stream.type);
      const trialLimitSeconds=capApplies&&!await accessGranted(user,'movies')?900:null;
      const requestedProgress=Number(url.searchParams.get('progress'));
      const progress=Number.isSafeInteger(requestedProgress)&&requestedProgress>0&&requestedProgress<=86400?requestedProgress:0;
      return json(res,200,{stream:streamWithProgress(item,progress),trialLimitSeconds,expectedDurationSeconds:result.expectedDurationSeconds,sourceKey:selected,sources:choices,hasFallback:choices.length>1});
    }
    if(req.method==='POST' && path==='/api/transcribe'){
      if(!aiReady)return json(res,503,{error:'Audio file transcription requires a configured provider.'});
      if(limited(req,'audio',20))return json(res,429,{error:'Too many transcription requests. Try again shortly.'});
      const mime=String(req.headers['content-type']||'').split(';')[0];
      const ext=Object.hasOwn(audioFormats,mime)?audioFormats[mime]:null;
      if(!ext)return json(res,415,{error:'Choose an MP3, M4A, WAV, Ogg, FLAC, or WebM audio file.'});
      try {
        const text=await transcribe(await readRaw(req,8*1024*1024),{mime,ext});
        return json(res,200,{text});
      } catch{return json(res,502,{error:'Unable to transcribe the recording. Try a shorter recording or text.'});}
    }
    if(req.method==='POST'&&['/api/auth/signup','/api/auth/signin'].includes(path)&&limited(req,path,20))return json(res,429,{error:'Too many account attempts. Try again shortly.'});
    if(req.method==='POST' && ['/api/auth/firebase/session','/api/auth/recover','/api/auth/reset','/api/auth/profile','/api/auth/verification/request','/api/auth/playback-agreement'].includes(path) && limited(req,path,45))return json(res,429,{error:'Too many requests. Try again shortly.'});
    if(req.method==='POST'&&path==='/api/title-feedback'&&limited(req,path,12))
      return json(res,429,{error:'Too many feedback submissions. Try again shortly.'});
    if (path.startsWith('/api/auth/') || ['/api/watchlist','/api/contact','/api/title-feedback'].includes(path)) return await accountApi(req,res,path,readBody,json,[...titles,...homeTitles()]);
    if (req.method === 'GET' && path === '/api/health') return json(res,200,{ok:true});
    if (req.method === 'GET' && path === '/api/app/capabilities') return json(res,200,{
      search:{text:{enabled:true},voice:{enabled:true},image:{enabled:true},video:{enabled:true},audio:{enabled:aiReady},face:{enabled:false}},
      supportContact,supportChannels,humanSiteKey,playbackTrial,researchQA,finderReady,nexstreamReady,vidsrcReady,ai:aiReady,watchProviders:providerReady,episodeListings:streamingAvailabilityReady,omdb:omdbReady,email:Boolean(emailReady&&baseUrl),supportEmail:supportReady,hostedPayments:monnifyReady,sandbox:!monnifyReady||monnifyTestMode,
      supabaseAuth:supabaseAuthReady,tmdbCatalog:tmdbReady
    });
    if (req.method === 'GET' && path === '/api/events/live') {const results=listEvents();return json(res,200,{results,setupRequired:!results.length});}
    if (req.method === 'GET' && /^\/api\/(movies|tv)\/[^/]+$/.test(path)) {
      const title=await catalogTitle(path.split('/').at(-1));
      return title ? json(res,200,{movie:title,source:'sample'}) : json(res,404,{error:'Title not found'});
    }
    if(req.method==='GET'&&path==='/api/title-recommendations'){
      const title=await catalogTitle(url.searchParams.get('id'));
      const language=url.searchParams.get('language');
      if(!title)return json(res,404,{error:'Title not found'});
      if(limited(req,path,45))return json(res,429,{error:'Try again in a minute.'});
      return json(res,200,await titleRecommendations(title,['en','es','fr'].includes(language)?language:'en'));
    }
    if (req.method === 'GET' && path === '/api/catalog') return json(res,200,{ titles, prices, plans, premiumPrices, subscriptionPrices, playable:availableTitleIds() });
    if (req.method === 'POST' && ['/api/detect','/api/search/text','/api/search/refine'].includes(path)) {
      const payload = await readBody(req);
      const clue = path.endsWith('/refine') ? [payload.query,payload.answer].filter(value=>typeof value==='string').join(' ') : payload.clue ?? payload.query;
      if (typeof clue !== 'string' || !clue.trim() || clue.length > 1000) return json(res,400,{error:'Enter a clue of up to 1,000 characters.'});
      const reference=movieReference(clue);
      if((reference||aiReady) && limited(req,'search',90))return json(res,429,{error:'Too many AI searches. Try again shortly.'});
      if(reference){
        const title=await lookupMovie(reference);
        return json(res,200,{results:title?[{...title,score:100,confidence:1,reason:'Matched the exact movie ID.'}]:[],engine:'movie-id'});
      }
      return json(res,200,await rank(clue,payload.language));
    }
    if (req.method === 'POST' && path === '/api/quote') {
      const { plan, currency, split, term=3 } = await readBody(req);
      if(!validPlan(plan,currency,split,term))return json(res,400,{error:'Select a valid plan and currency.'});
      return json(res,200,getQuote(plan,currency,split,term));
    }
    return json(res,404,{error:'Not found'});
  } catch {
    if (!res.headersSent) json(res,400,{error:'Unable to process this request.'});
    else res.end();
  }
}).listen(Number(process.env.PORT || 4100),'0.0.0.0',()=>{
  if(process.env.TVMAZE_USERNAME&&process.env.TVMAZE_API_KEY)
    void tvmazePremiumStatus().then(status=>console.info('TVmaze premium validation: '+status));
});
