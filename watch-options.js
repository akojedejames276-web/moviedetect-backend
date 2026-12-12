import { streamingAvailabilityReady,streamingAvailabilitySources } from './streaming-availability.js';

const identifiers={
  lionheart:518740,dangal:360814,'three-idiots':20453,
  blade:414906,dune:438631,maverick:361743,matrix:603,oppenheimer:872585,avatar:76600,
  interstellar:157336,spider:569094,barbie:346698,everything:545611,arrival:329865,
  whiplash:244786,parasite:496243,'dune-two':693134,'mad-max':76341,'grand-budapest':120467,
  'knives-out':546554,'puss-boots':315162,coco:354912,furiosa:786892,flow:823219,
  'poor-things':792307,'past-lives':666277,dragon:94997,lastofus:100088,bear:136315,
  wednesday:119051,severance:95396,andor:83867,silo:125988,penguin:194764,fallout:106379,
  shogun:126308,arcane:94605,dark:70523,invincible:95557,'stranger-things':66732
};
const idsByTmdb=new Map(Object.entries(identifiers).map(([id,tmdb])=>[tmdb,id]));
export const catalogIdForTmdb=id=>idsByTmdb.get(id);
export const tmdbIdForTitle=title=>title?.tmdbId||identifiers[title?.id];
const tmdbToken=process.env.MOVIEDETECT_TMDB_TOKEN;
const watchmodeKey=process.env.MOVIEDETECT_WATCHMODE_KEY;
export const providerReady=Boolean(tmdbToken||watchmodeKey||streamingAvailabilityReady);
const imdbIds=new Map();
export function imdbIdForTitle(title){
  const id=tmdbIdForTitle(title);
  if(!tmdbToken||!Number.isSafeInteger(id)||id<1)return Promise.resolve(null);
  const type=title.type==='tv'?'tv':'movie';
  const key=type+'/'+id;
  const cached=imdbIds.get(key);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+86400000};
  entry.promise=(async()=>{
    const response=await fetch('https://api.themoviedb.org/3/'+key+'/external_ids',{
      headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(3500)
    });
    if(response.status===404)return null;
    if(!response.ok)throw new Error('IMDb lookup unavailable');
    const {imdb_id}=await response.json();
    return typeof imdb_id==='string'&&/^tt\d{7,12}$/.test(imdb_id)?imdb_id:null;
  })().catch(error=>{
    entry.until=Date.now()+60000;
    throw error;
  });
  if(imdbIds.size>=500)imdbIds.delete(imdbIds.keys().next().value);
  imdbIds.set(key,entry);
  return entry.promise;
}
const watchmodeCache=new Map();
const sourceTypes=new Map([['sub','Subscription'],['free','Free'],['ads','With ads'],['rent','Rent'],['buy','Buy'],['tve','TV subscription']]);
let watchmodeLogoCache;
async function watchmodeLogos(){
  if(watchmodeLogoCache?.until>Date.now())return watchmodeLogoCache.promise;
  const promise=(async()=>{
    const response=await fetch('https://api.watchmode.com/v1/sources/',{
      headers:{'X-API-Key':watchmodeKey,Accept:'application/json'},signal:AbortSignal.timeout(3000)
    });
    if(!response.ok)throw new Error('Watchmode provider logos unavailable');
    return new Map((await response.json()).flatMap(item=>
      /^https:\/\/cdn\.watchmode\.com\/provider_logos\/[A-Za-z0-9._%/-]+$/.test(item.logo_100px||'')?
        [[item.id,item.logo_100px]]:[]));
  })().catch(()=>{
    watchmodeLogoCache.until=Date.now()+60000;
    return new Map();
  });
  watchmodeLogoCache={until:Date.now()+86400000,promise};
  return promise;
}
async function watchmodeSources(type,id,country){
  const key=type+'-'+id+':'+country;
  const cached=watchmodeCache.get(key);
  if(cached?.until>Date.now())return cached.promise;
  const promise=(async()=>{
    const url=new URL('https://api.watchmode.com/v1/title/'+type+'-'+id+'/sources/');
    url.searchParams.set('regions',country);
    const response=await fetch(url,{headers:{'X-API-Key':watchmodeKey,Accept:'application/json'},signal:AbortSignal.timeout(4500)});
    if([400,403,404,422].includes(response.status))return [];
    if(!response.ok)throw new Error('Watchmode provider lookup failed');
    const records=await response.json();
    if(!Array.isArray(records))return [];
    const seen=new Set();
    return records.flatMap(record=>{
      const method=sourceTypes.get(record.type);
      if(record.region!==country||!method||typeof record.name!=='string')return [];
      try{
        const url=new URL(record.web_url);
        if(url.protocol!=='https:'||url.username||url.password)return [];
        const key=record.name.toLowerCase()+':'+method+':'+url.href;
        if(seen.has(key))return [];
        seen.add(key);
        return [{name:record.name,method,url:url.href,providerId:record.source_id}];
      }catch{return [];}
    }).slice(0,24);
  })();
  if(watchmodeCache.size>=500)watchmodeCache.delete(watchmodeCache.keys().next().value);
  watchmodeCache.set(key,{until:Date.now()+3600000,promise});
  try{return await promise;}
  catch(error){
    watchmodeCache.set(key,{until:Date.now()+60000,promise:Promise.resolve([])});
    throw error;
  }
}
const cache=new Map();
function providerList(items){
  return (items||[]).flatMap(item=>typeof item.provider_name==='string'?[item.provider_name]:[]).slice(0,16);
}
async function tmdbSources(type,id,country){
  const key=type+'-'+id;
  let cached=cache.get(key);
  if(!cached || cached.until<=Date.now()){
    const response=await fetch('https://api.themoviedb.org/3/'+type+'/'+id+'/watch/providers',{
      headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(6000)
    });
    if(!response.ok)throw new Error('Watch provider lookup failed');
    cached={until:Date.now()+3600000,results:(await response.json()).results||{}};
    cache.set(key,cached);
  }
  const result=cached.results[country];
  const groups=result?[
    ['Stream',providerList(result.flatrate)],
    ['Free',providerList(result.free)],
    ['With ads',providerList(result.ads)],
    ['Rent',providerList(result.rent)],
    ['Buy',providerList(result.buy)]
  ].filter(([,items])=>items.length):[];
  const link=typeof result?.link==='string' && /^https:\/\/(?:www\.)?themoviedb\.org\//.test(result.link)?result.link:null;
  const logos=Object.fromEntries(['flatrate','free','ads','rent','buy'].flatMap(group=>(result?.[group]||[]).flatMap(item=>
    typeof item.provider_name==='string'&&/^\/[A-Za-z0-9]+\.(png|jpg|webp)$/.test(item.logo_path||'')?
      [[item.provider_name,'https://image.tmdb.org/t/p/w92'+item.logo_path]]:[])));
  return {groups:link?groups:[],link:groups.length?link:null,logos};
}


export async function watchOptions(title,country,{includeLogos=true,language='en',keepOfferLinks=false}={}){
  const id=tmdbIdForTitle(title);
  if(!providerReady||!Number.isInteger(id))return {configured:providerReady,available:false};
  const type=title.type==='tv'?'tv':'movie';
  const [tmdb,watchmode,availability]=await Promise.allSettled([
    tmdbToken?tmdbSources(type,id,country):null,
    watchmodeKey?watchmodeSources(type,id,country):[],
    streamingAvailabilityReady?streamingAvailabilitySources(type,id,country,{language}):[]
  ]);
  const groups=tmdb.value?.groups||[];
  const tmdbLink=tmdb.value?.link||null;
  const logos=tmdb.value?.logos||{};
  const records=watchmode.value||[];
  const watchmodeIcons=includeLogos&&records.length?await watchmodeLogos():new Map();
  const sourcesByOffer=new Map();
  for(const source of [
    ...records.map(({providerId,...record})=>({
      ...record,logo:watchmodeIcons.get(providerId)||logos[record.name]||null,listingProvider:'Watchmode'
    })),
    ...(availability.value||[])
  ]){
    const key=source.name.toLowerCase()+':'+source.method+(keepOfferLinks?':'+source.url:'');
    const previous=sourcesByOffer.get(key);
    if(!previous)sourcesByOffer.set(key,{...source,logo:includeLogos?source.logo:null});
    else if(includeLogos&&!previous.logo)previous.logo=source.logo;
  }
  const sources=[...sourcesByOffer.values()];
  const link=tmdbLink||sources[0]?.url||null;
  // A successful TMDB response covers the market even when it contains no offers.
  // Supplementary feeds may reject markets outside their coverage.
  const lookupSucceeded=tmdbToken?tmdb.status==='fulfilled':
    (watchmodeKey&&watchmode.status==='fulfilled')||(streamingAvailabilityReady&&availability.status==='fulfilled');
  if(!link&&!lookupSucceeded)
    throw new Error('Regional provider lookup unavailable');
  return {configured:true,available:Boolean(link),groups,link,tmdbLink,sources,logos};
}

const freeMovieCache=new Map();
let freeMovieRetryAt=0;
const noFreeMovies={items:[],nextPage:null};
async function movieDetails(tmdbId){
  if(!tmdbToken)return {};
  try{
    const response=await fetch('https://api.themoviedb.org/3/movie/'+tmdbId+'?append_to_response=videos',{
      headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(2800)
    });
    if(!response.ok)return {};
    const {poster_path:poster,release_date:releaseDate,overview,videos,runtime}=await response.json();
    const trailer=officialTrailer(videos?.results);
    return {poster:/^\/[A-Za-z0-9]+\.(png|jpg|webp)$/.test(poster||'')?'https://image.tmdb.org/t/p/w342'+poster:null,
      releaseDate,trailer,runtime,description:typeof overview==='string'?overview.slice(0,360):''};
  }catch{return {};}
}

export async function tmdbPlaybackRuntime(title,season,episode){
  const id=tmdbIdForTitle(title);
  if(!tmdbToken||!Number.isSafeInteger(id)||id<1)return null;
  if(title.type!=='tv'){
    const {runtime}=await movieDetails(id);
    return Number.isSafeInteger(runtime)&&runtime>0?runtime:null;
  }
  const response=await fetch('https://api.themoviedb.org/3/tv/'+id+'/season/'+season+'/episode/'+episode,{
    headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(2800)
  });
  if(!response.ok)return null;
  const item=await response.json();
  return item.season_number===season&&item.episode_number===episode&&Number.isSafeInteger(item.runtime)&&item.runtime>0?item.runtime:null;
}

export function regionalFreeMovies(country,page){
  const key=country+':'+page;
  const cached=freeMovieCache.get(key);
  if(cached?.until>Date.now())return cached.promise;
  if(!watchmodeKey||Date.now()<freeMovieRetryAt)return Promise.resolve(noFreeMovies);
  const promise=(async()=>{
    const url=new URL('https://api.watchmode.com/v1/list-titles/');
    url.search=new URLSearchParams({regions:country,types:'movie',source_types:'free',limit:'8',page:String(page)});
    const response=await fetch(url,{headers:{'X-API-Key':watchmodeKey,Accept:'application/json'},signal:AbortSignal.timeout(4500)});
    if([400,403,404,422].includes(response.status))return noFreeMovies;
    if(!response.ok)throw new Error('Watchmode free catalog unavailable');
    const {titles,total_pages:totalPages}=await response.json();
    if(!Array.isArray(titles))return noFreeMovies;
    const items=await Promise.allSettled(titles.slice(0,8).filter(item=>Number.isInteger(item.tmdb_id)&&
      item.tmdb_type==='movie'&&typeof item.title==='string'&&Number.isInteger(item.year)).map(async item=>{
      const sources=await watchmodeSources('movie',item.tmdb_id,country);
      const offer=sources.find(source=>source.method==='Free'||source.method==='With ads');
      if(!offer)return null;
      return {title:item.title,year:item.year,...await movieDetails(item.tmdb_id),
        provider:offer.name,url:offer.url,method:offer.method};
    }));
    return {items:items.flatMap(item=>item.status==='fulfilled'&&item.value?[item.value]:[]),
      nextPage:Number.isSafeInteger(totalPages)&&page<totalPages?page+1:null};
  })().catch(()=>{
    freeMovieCache.delete(key);
    freeMovieRetryAt=Date.now()+60000;
    return noFreeMovies;
  });
  if(freeMovieCache.size>=80)freeMovieCache.delete(freeMovieCache.keys().next().value);
  freeMovieCache.set(key,{until:Date.now()+86400000,promise});
  return promise;
}

const previewCache=new Map();
function officialTrailer(videos){
  return videos?.find(video=>video.site==='YouTube'&&video.type==='Trailer'&&video.official&&/^[A-Za-z0-9_-]{11}$/.test(video.key))?.key;
}

const youtubeTrailerKey=process.env.MOVIEDETECT_YOUTUBE_API_KEY;
const trailerChannelIds=new Map();
const trailerText=value=>String(value||'').normalize('NFKD').replace(/\p{M}/gu,'').toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu,' ').trim();
async function youtubeTrailerData(path,params){
  const query=new URLSearchParams({...params,key:youtubeTrailerKey});
  const response=await fetch('https://www.googleapis.com/youtube/v3/'+path+'?'+query,{signal:AbortSignal.timeout(3000)});
  if(!response.ok)return [];
  return (await response.json()).items||[];
}
function trailerChannel(handle){
  const cached=trailerChannelIds.get(handle);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+3600000,promise:youtubeTrailerData('channels',{part:'id',forHandle:handle})
    .then(items=>items[0]?.id).catch(()=>null)};
  trailerChannelIds.set(handle,entry);
  return entry.promise;
}
async function officialYoutubePreview(title){
  if(!youtubeTrailerKey)return null;
  const handles=(process.env.MOVIEDETECT_YOUTUBE_TRAILER_HANDLES||'NetflixAfrica').split(',').map(handle=>handle.trim())
    .filter(handle=>/^@?[A-Za-z0-9_.-]{1,40}$/.test(handle)).slice(0,3);
  if(!process.env.MOVIEDETECT_YOUTUBE_TRAILER_HANDLES&&
    !title.productionCountries?.some(code=>['NG','GH','ZA','KE'].includes(code))&&
    !/^Jagun Jagun(?:$|[ :])/.test(title.title))return null;
  const normalized=trailerText(title.title);
  if(normalized.length<3)return null;
  const hits=(await Promise.allSettled(handles.map(async handle=>{
    const channelId=await trailerChannel(handle);
    if(!channelId)return [];
    return youtubeTrailerData('search',{part:'snippet',type:'video',channelId,q:title.title+' official trailer',
      videoEmbeddable:'true',videoDuration:'short',maxResults:'4'});
  }))).flatMap(result=>result.value||[]);
  const matches=hits.filter(item=>{
    const label=trailerText(item.snippet?.title);
    if(!label.includes('official trailer')&&!label.includes('official teaser'))return false;
    if(!(' '+label+' ').includes(' '+normalized+' '))return false;
    if(/\b(?:full movie|fan made|concept trailer|reaction)\b/.test(label))return false;
    const rest=label.replace(normalized,'').trim();
    if(/^\d{1,2}(?: |$)/.test(rest))return false;
    const published=Number(item.snippet?.publishedAt?.slice(0,4));
    return Number.isInteger(published)&&published>=title.year-1&&published<=title.year+1&&
      /^[A-Za-z0-9_-]{11}$/.test(item.id?.videoId||'');
  });
  return matches[0]?.id.videoId||null;
}

export async function findTitlePreview(title){
  if(!tmdbToken&&!youtubeTrailerKey)return null;
  const cached=previewCache.get(title.id);
  if(cached?.until>Date.now())return cached.promise;
  const fetchTmdb=async path=>{
    const result=await fetch('https://api.themoviedb.org/3'+path,{
      headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(3000)
    });
    if(!result.ok)throw new Error('Trailer lookup unavailable');
    return result.json();
  };
  const entry={until:Date.now()+3600000};
  entry.promise=(async()=>{
    if(!tmdbToken)return null;
    const type=title.type==='tv'?'tv':'movie';
    let id=tmdbIdForTitle(title);
    if(!id){
      const params=new URLSearchParams({query:title.title,[type==='tv'?'first_air_date_year':'year']:String(title.year)});
      const {results}=await fetchTmdb('/search/'+type+'?'+params);
      const normalized=value=>String(value||'').normalize('NFKC').trim().toLowerCase();
      const matches=(results||[]).filter(item=>Number.isInteger(item.id)&&
        Number((item.release_date||item.first_air_date||'').slice(0,4))===title.year&&
        [item.name,item.title,item.original_name,item.original_title].some(name=>normalized(name)===normalized(title.title)));
      if(matches.length!==1)return null;
      id=matches[0].id;
    }
    const {results}=await fetchTmdb('/'+type+'/'+id+'/videos');
    return officialTrailer(results)||results?.find(video=>video.site==='YouTube'&&video.type==='Teaser'&&video.official&&/^[A-Za-z0-9_-]{11}$/.test(video.key))?.key||null;
  })().catch(()=>null).then(trailer=>trailer||officialYoutubePreview(title)).catch(()=>{
    entry.until=Date.now()+60000;
    return null;
  });
  previewCache.set(title.id,entry);
  return entry.promise;
}

const regionalTrendingCache=new Map();
export async function regionalTrending(country){
  if(!tmdbToken)return [];
  const cached=regionalTrendingCache.get(country);
  if(cached?.until>Date.now())return cached.promise;
  const catalogIds=new Map(Object.entries(identifiers).map(([id,tmdbId])=>[tmdbId,id]));
  const entry={until:Date.now()+30*60000};
  entry.promise=(async()=>{
    const pages=await Promise.allSettled([1,2,3].map(async page=>{
      const params=new URLSearchParams({watch_region:country,
        with_watch_monetization_types:'flatrate|free|ads|rent|buy',sort_by:'popularity.desc',
        include_adult:'false',page:String(page)});
      const result=await fetch('https://api.themoviedb.org/3/discover/movie?'+params,{
        headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(4500)
      });
      if(!result.ok)throw new Error('Regional popularity unavailable');
      return (await result.json()).results||[];
    }));
    if(pages.every(page=>page.status==='rejected'))entry.until=Date.now()+60000;
    return [...new Set(pages.flatMap(page=>page.value||[]).map(movie=>catalogIds.get(movie.id)).filter(Boolean))].slice(0,12);
  })();
  if(regionalTrendingCache.size>=120)regionalTrendingCache.delete(regionalTrendingCache.keys().next().value);
  regionalTrendingCache.set(country,entry);
  return entry.promise;
}
