import { titles } from './catalog.js';
import { catalogIdForTmdb,findTitlePreview } from './watch-options.js';
import { tmdbJson,tmdbImage as image,tmdbLanguage } from './tmdb-client.js';

const token=process.env.MOVIEDETECT_TMDB_TOKEN;
const genreNames={28:'Action',12:'Adventure',16:'Animation',35:'Comedy',80:'Crime',18:'Drama',
  14:'Fantasy',27:'Horror',9648:'Mystery',878:'Sci-fi',53:'Thriller',10749:'Romance',99:'Documentary',10751:'Family',36:'History',
  10402:'Music',10752:'War',37:'Western'};
let cache;
let currentTitles=new Map();

function monthOffset(date,offset){
  const copy=new Date(date);
  const day=copy.getUTCDate();
  copy.setUTCDate(1);
  copy.setUTCMonth(copy.getUTCMonth()+offset);
  const last=new Date(Date.UTC(copy.getUTCFullYear(),copy.getUTCMonth()+1,0)).getUTCDate();
  copy.setUTCDate(Math.min(day,last));
  return copy.toISOString().slice(0,10);
}

export function normalize(movie){
  if(!Number.isSafeInteger(movie.id)||movie.adult||!movie.title||!/^\d{4}-\d{2}-\d{2}$/.test(movie.release_date||''))return null;
  const localId=catalogIdForTmdb(movie.id);
  const local=titles.find(title=>title.id===localId);
  const genres=(movie.genre_ids||[]).map(id=>genreNames[id]).filter(Boolean);
  return {...local,id:local?.id||'tmdb-'+movie.id,tmdbId:movie.id,title:movie.title,type:'movie',
    releaseDate:movie.release_date,year:Number(movie.release_date.slice(0,4)),
    genre:genres[0]||local?.genre||'Film',genres:genres.length?genres:local?.genres||['Film'],
    posterUrl:image(movie.poster_path,'w342')||local?.posterUrl,backdropUrl:image(movie.backdrop_path,'w1280'),
    description:movie.overview||local?.description||'',rating:movie.vote_count?Number(Number(movie.vote_average||0).toFixed(1)):null,
    votes:Number(movie.vote_count)||0,productionCountries:movie.origin_country?.length?movie.origin_country:(movie.production_countries?.map(country=>country.iso_3166_1)||local?.productionCountries||[])};
}

export function normalizeShow(show){
  if(!Number.isSafeInteger(show.id)||show.adult||!show.name||!/^\d{4}-\d{2}-\d{2}$/.test(show.first_air_date||''))return null;
  const genres=(show.genre_ids||show.genres?.map(item=>item.id)||[]).map(id=>genreNames[id]||(({10765:'Sci-fi',10759:'Action',10768:'War'})[id])).filter(Boolean);
  return {id:'tmdb-tv-'+show.id,tmdbId:show.id,title:show.name,type:'tv',year:Number(show.first_air_date.slice(0,4)),
    premiere:show.first_air_date,genre:genres[0]||'TV series',genres,productionCountries:show.origin_country||[],
    posterUrl:image(show.poster_path,'w342'),backdropUrl:image(show.backdrop_path,'w1280'),description:show.overview||'',
    rating:show.vote_count?Number(Number(show.vote_average||0).toFixed(1)):null};
}
async function fillShelf(path,params){
  const first=await tmdb(path,params);
  if(first.length>=14)return first;
  const next=await tmdb(path,{...params,page:'2'}).catch(()=>[]);
  return [...new Map([...first,...next].map(item=>[item.id,item])).values()];
}

async function tmdb(path,params={}){
  const query=new URLSearchParams({include_adult:'false',...params});
  const response=await fetch('https://api.themoviedb.org/3'+path+'?'+query,{
    headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(4500)
  });
  if(!response.ok)return [];
  return ((await response.json()).results||[]).map(path.includes('/tv')?normalizeShow:normalize).filter(Boolean);
}

function shelfRequest(shelf,now=new Date()){
  const today=now.toISOString().slice(0,10);
  const tomorrow=new Date(now.getTime()+86400000).toISOString().slice(0,10);
  const released={'primary_release_date.lte':today};
  const audience={...released,sort_by:'vote_count.desc'};
  const genres={action:'28|878',animation:'16',drama:'18',comedy:'35',mystery:'9648|53'};
  if(Object.hasOwn(genres,shelf))return ['/discover/movie',{...audience,with_genres:genres[shelf],'vote_average.gte':'6','vote_count.gte':'50'}];
  const markets={nollywood:'NG',ghana:'GH',southAfrica:'ZA',bollywood:'IN',hollywood:'US'};
  if(Object.hasOwn(markets,shelf))return ['/discover/movie',{...released,with_origin_country:markets[shelf],sort_by:'popularity.desc','vote_count.gte':'1'}];
  const options={
    trending:['/trending/movie/week',{}],trendingShows:['/trending/tv/week',{}],
    newReleases:['/discover/movie',{...released,'primary_release_date.gte':monthOffset(now,-3),sort_by:'primary_release_date.desc'}],
    upcoming:['/discover/movie',{'primary_release_date.gte':tomorrow,'primary_release_date.lte':monthOffset(now,3),sort_by:'primary_release_date.asc'}],
    popular:['/discover/movie',audience],boxOffice:['/discover/movie',{...released,sort_by:'revenue.desc','vote_count.gte':'100'}],
    top:['/discover/movie',{...released,sort_by:'vote_average.desc','vote_count.gte':'500'}],
    newShows:['/discover/tv',{'first_air_date.gte':monthOffset(now,-3),'first_air_date.lte':today,sort_by:'first_air_date.desc'}],
    upcomingShows:['/discover/tv',{'first_air_date.gte':tomorrow,'first_air_date.lte':monthOffset(now,3),sort_by:'first_air_date.asc'}],
    onAirShows:['/discover/tv',{'air_date.gte':today,'air_date.lte':monthOffset(now,1),sort_by:'popularity.desc'}],
    recommendedShows:['/discover/tv',{sort_by:'vote_average.desc','vote_count.gte':'500'}],
    sciFiShows:['/discover/tv',{sort_by:'popularity.desc',with_genres:'10765'}]
  };
  return Object.hasOwn(options,shelf)?options[shelf]:null;
}

export function homeFeed(){
  if(!token)return Promise.resolve({});
  if(cache?.until>Date.now())return cache.promise;
  const entry={until:Date.now()+15*60000};
  entry.promise=(async()=>{
    const now=new Date();
    const today=now.toISOString().slice(0,10);
    const tomorrow=new Date(now.getTime()+86400000).toISOString().slice(0,10);
    const audience={sort_by:'vote_count.desc','primary_release_date.lte':today};
    const upcoming={'primary_release_date.gte':tomorrow,'primary_release_date.lte':monthOffset(now,3)};
    const discover=params=>fillShelf('/discover/movie',params);
    const genre=ids=>discover({...audience,with_genres:ids,'vote_average.gte':'6','vote_count.gte':'50'});
    const feeds={
      trending:fillShelf('/trending/movie/week',{}),
      trendingShows:fillShelf('/trending/tv/week',{}),
      newShows:fillShelf('/discover/tv',{sort_by:'popularity.desc','first_air_date.gte':monthOffset(now,-3),'first_air_date.lte':today}),
      recommendedShows:fillShelf('/discover/tv',{sort_by:'vote_average.desc','vote_count.gte':'500'}),
      sciFiShows:fillShelf('/discover/tv',{sort_by:'popularity.desc',with_genres:'10765'}),
      newReleases:discover({sort_by:'popularity.desc','primary_release_date.gte':monthOffset(now,-3),'primary_release_date.lte':today}),
      popular:discover(audience),
      top:discover({...audience,sort_by:'vote_average.desc','vote_count.gte':'500'}),
      action:genre('28|878'),animation:genre('16'),drama:genre('18'),comedy:genre('35'),mystery:genre('9648|53'),
      upcoming:Promise.all([0,1,2].map(month=>discover({
        'primary_release_date.gte':month===0?tomorrow:monthOffset(now,month),
        'primary_release_date.lte':monthOffset(now,month+1),sort_by:'popularity.desc'
      }).catch(()=>[]))).then(lists=>[...new Map(lists.flatMap(list=>list.slice(0,5)).map(title=>[title.id,title])).values()]),
      ...Object.fromEntries(['boxOffice','nollywood','ghana','southAfrica','bollywood','hollywood','upcomingShows','onAirShows'].map(key=>{
        const [path,params]=shelfRequest(key,now);
        return [key,fillShelf(path,params)];
      })),
      ratedUpcoming:discover({...upcoming,sort_by:'popularity.desc','vote_average.gte':'4','vote_average.lte':'10','vote_count.gte':'1'})
    };
    const rows=Object.fromEntries(await Promise.all(Object.entries(feeds).map(async ([key,request])=>
      [key,(await request.catch(()=>[])).slice(0,14)])));
    const hero=rows.ratedUpcoming.filter(movie=>movie.releaseDate>=tomorrow&&movie.releaseDate<=upcoming['primary_release_date.lte']&&movie.rating>=4&&movie.rating<=10).slice(0,4);
    rows.hero=await Promise.all(hero.map(async movie=>({...movie,trailer:movie.trailer||await findTitlePreview(movie)})));
    rows.upcoming=rows.upcoming.filter(movie=>movie.releaseDate>=tomorrow&&movie.releaseDate<=upcoming['primary_release_date.lte']);
    rows.newReleases=rows.newReleases.filter(movie=>movie.releaseDate>=monthOffset(now,-3)&&movie.releaseDate<=today);
    const nextTitles=new Map(currentTitles);
    for(const movie of Object.values(rows).flat())nextTitles.set(movie.id,movie);
    while(nextTitles.size>1200)nextTitles.delete(nextTitles.keys().next().value);
    currentTitles=nextTitles;
    if(!Object.values(rows).some(row=>row.length))entry.until=Date.now()+60000;
    return rows;
  })();
  cache=entry;
  return entry.promise;
}

export function movieReference(value){
  const input=value.trim();
  const match=/^(?:https:\/\/vidsrc\.mov\/embed\/movie\/|(?:tmdb|imdb)[: ]+)?(tt\d{7,12}|[1-9]\d{0,11})\/?$/i.exec(input);
  return match?.[1].toLowerCase()||null;
}

const lookupCache=new Map();
export function lookupMovie(reference){
  if(!token||!reference)return Promise.resolve(null);
  const cached=lookupCache.get(reference);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+3600000};
  entry.promise=(async()=>{
    const imdb=reference.startsWith('tt');
    const path=imdb?'/find/'+reference+'?external_source=imdb_id':'/movie/'+reference;
    const response=await fetch('https://api.themoviedb.org/3'+path,{
      headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(4000)
    });
    if(!response.ok){entry.until=Date.now()+60000;return null;}
    const data=await response.json();
    const raw=imdb?data.movie_results?.[0]:data;
    if(!raw)return null;
    const title=normalize({...raw,genre_ids:raw.genre_ids||raw.genres?.map(genre=>genre.id)});
    if(!title)return null;
    if(imdb||/^tt\d{7,12}$/.test(raw.imdb_id||''))title.imdbId=imdb?reference:raw.imdb_id;
    if(Number.isSafeInteger(raw.runtime)&&raw.runtime>0)title.runtime=raw.runtime;
    currentTitles.set(title.id,title);
    if(currentTitles.size>1200)currentTitles.delete(currentTitles.keys().next().value);
    return title;
  })().catch(()=>{entry.until=Date.now()+60000;return null;});
  if(lookupCache.size>=250)lookupCache.delete(lookupCache.keys().next().value);
  lookupCache.set(reference,entry);
  return entry.promise;
}

export async function findHomeTitle(id){
  const known=currentTitles.get(id);
  if(known)return known;
  const show=/^tmdb-tv-([1-9]\d{0,11})$/.exec(id||'');
  if(show&&token){
    const response=await fetch('https://api.themoviedb.org/3/tv/'+show[1],{
      headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(4000)
    }).catch(()=>null);
    return response?.ok?normalizeShow(await response.json()):null;
  }
  const match=/^tmdb-([1-9]\d{0,11})$/.exec(id||'');
  if(!match)return null;
  return currentTitles.get(id)||await lookupMovie(match[1]);
}
export function homeTitles(){return [...currentTitles.values()];}

export function rememberCatalogTitles(titles){
  for(const title of titles)currentTitles.set(title.id,title);
  while(currentTitles.size>1200)currentTitles.delete(currentTitles.keys().next().value);
}

export function usesTmdbDiscovery(params){
  return ['shelf','nowPlaying','runtimeMin','originalLanguage','offer','provider'].some(key=>params.has(key))||
    ['popular','top'].includes(params.get('sort'));
}

export async function discoverCatalog(params){
  if(!token)return {results:[],nextPage:null};
  const tv=params.get('type')==='tv';
  const type=tv?'tv':'movie';
  const page=Math.min(500,Math.max(1,parseInt(params.get('page'),10)||1));
  const shelf=shelfRequest(params.get('shelf'));
  if(shelf){
    const [path,settings]=shelf;
    const query=new URLSearchParams({...settings,page:String(page),include_adult:'false',language:tmdbLanguage(params.get('language'))});
    const data=await tmdbJson(path,query,5*60000);
    const results=(data?.results||[]).map(path.includes('/tv')?normalizeShow:normalize).filter(Boolean);
    rememberCatalogTitles(results);
    return {results,nextPage:page<Math.min(500,data?.total_pages||0)?page+1:null};
  }
  const q=(params.get('q')||'').trim().slice(0,150);
  const year=params.get('year')||'';
  const genre=params.get('genre')||'';
  const country=params.get('country')||'';
  const rating=Number(params.get('rating'))||0;
  const order=params.get('sort');
  const sorts={az:tv?'name.asc':'title.asc',popular:'popularity.desc',top:'vote_average.desc'};
  const sort=Object.hasOwn(sorts,order)?sorts[order]:(tv?'first_air_date.desc':'primary_release_date.desc');
  const tvGenres={'Sci-fi':'10765',Fantasy:'10765',Action:'10759',Adventure:'10759',War:'10768'};
  const genreId=tv&&Object.hasOwn(tvGenres,genre)?tvGenres[genre]:Object.keys(genreNames).find(key=>genreNames[key]===genre);
  const query=new URLSearchParams({include_adult:'false',page:String(page)});
  const advanced=usesTmdbDiscovery(params);
  if(q){
    query.set('query',q);
    if(/^\d{4}$/.test(year))query.set(tv?'first_air_date_year':'year',year);
  }else{
    query.set('sort_by',sort);
    if(params.get('recent')==='1'){
      const now=new Date();
      const dateField=tv?'first_air_date':'primary_release_date';
      query.set(dateField+'.gte',monthOffset(now,-3));
      query.set(dateField+'.lte',now.toISOString().slice(0,10));
    }
    if(/^\d{4}$/.test(year))query.set(tv?'first_air_date_year':'primary_release_year',year);
    if(genreId)query.set('with_genres',genreId);
    if(/^[A-Z]{2}$/.test(country))query.set('with_origin_country',country);
    if(rating>0&&rating<=10)query.set('vote_average.gte',String(rating));
    if(order==='top')query.set('vote_count.gte','100');
    if(advanced){
      query.set('language',tmdbLanguage(params.get('language')));
      const market=params.get('market')||'';
      const runtime=params.get('runtimeMin')||'';
      const originalLanguage=params.get('originalLanguage')||'';
      const offer=params.get('offer');
      const provider=params.get('provider')||'';
      if(!tv&&params.get('nowPlaying')==='1'&&/^[A-Z]{2}$/.test(market)){
        const today=new Date(), start=new Date(today.getTime()-28*86400000);
        query.set('region',market);
        query.set('with_release_type','2|3');
        query.set('release_date.gte',start.toISOString().slice(0,10));
        query.set('release_date.lte',today.toISOString().slice(0,10));
      }
      if(/^[1-9]\d{0,2}$/.test(runtime))query.set('with_runtime.gte',runtime);
      if(/^[a-z]{2}$/.test(originalLanguage))query.set('with_original_language',originalLanguage);
      if(/^[A-Z]{2}$/.test(market)){
        if(['flatrate','free','ads','rent','buy'].includes(offer))query.set('with_watch_monetization_types',offer);
        if(/^[1-9]\d{0,7}$/.test(provider))query.set('with_watch_providers',provider);
        if(query.has('with_watch_monetization_types')||query.has('with_watch_providers'))query.set('watch_region',market);
      }
    }
  }
  const data=await tmdbJson('/'+(q?'search/':'discover/')+type,query,5*60000);
  const candidates=(data?.results||[]).filter(item=>
    (!genre||item.genre_ids?.includes(Number(genreId)))&&(!rating||item.vote_average>=rating));
  const matching=q&&country?await Promise.all(candidates.map(async item=>{
    if(item.origin_country?.includes(country))return item;
    if(tv||!Number.isSafeInteger(item.id))return null;
    const match=await fetch('https://api.themoviedb.org/3/movie/'+item.id,{
      headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(3500)
    }).catch(()=>null);
    const details=match?.ok?await match.json():null;
    return details?.origin_country?.includes(country)||details?.production_countries?.some(entry=>entry.iso_3166_1===country)?item:null;
  })):candidates;
  const results=matching.filter(Boolean).map(tv?normalizeShow:normalize).filter(Boolean);
  if(q)results.sort((a,b)=>params.get('sort')==='az'?a.title.localeCompare(b.title):b.year-a.year||a.title.localeCompare(b.title));
  rememberCatalogTitles(results);
  return {results,nextPage:page<Math.min(500,data?.total_pages||0)?page+1:null};
}
