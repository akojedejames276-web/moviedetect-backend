import { titles } from './catalog.js';
import { catalogIdForTmdb,findTitlePreview } from './watch-options.js';

const token=process.env.MOVIEDETECT_TMDB_TOKEN;
const genreNames={28:'Action',12:'Adventure',16:'Animation',35:'Comedy',80:'Crime',18:'Drama',
  14:'Fantasy',27:'Horror',9648:'Mystery',878:'Sci-fi',53:'Thriller',10749:'Romance'};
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

const image=(file,size)=>/^\/[A-Za-z0-9]+\.(jpg|png|webp)$/.test(file||'')?
  'https://image.tmdb.org/t/p/'+size+file:undefined;

function normalize(movie){
  if(!Number.isSafeInteger(movie.id)||movie.adult||!movie.title||!/^\d{4}-\d{2}-\d{2}$/.test(movie.release_date||''))return null;
  const localId=catalogIdForTmdb(movie.id);
  const local=titles.find(title=>title.id===localId);
  const genres=(movie.genre_ids||[]).map(id=>genreNames[id]).filter(Boolean);
  return {...local,id:local?.id||'tmdb-'+movie.id,tmdbId:movie.id,title:movie.title,type:'movie',
    releaseDate:movie.release_date,year:Number(movie.release_date.slice(0,4)),
    genre:genres[0]||local?.genre||'Film',genres:genres.length?genres:local?.genres||['Film'],
    posterUrl:image(movie.poster_path,'w342')||local?.posterUrl,backdropUrl:image(movie.backdrop_path,'w1280'),
    description:movie.overview||local?.description||'',rating:movie.vote_count?Number(Number(movie.vote_average||0).toFixed(1)):null,
    votes:Number(movie.vote_count)||0};
}

async function tmdb(path,params={}){
  const query=new URLSearchParams({include_adult:'false',...params});
  const response=await fetch('https://api.themoviedb.org/3'+path+'?'+query,{
    headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(4500)
  });
  if(!response.ok)return [];
  return ((await response.json()).results||[]).map(normalize).filter(Boolean);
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
    const discover=params=>tmdb('/discover/movie',params);
    const genre=ids=>discover({...audience,with_genres:ids,'vote_average.gte':'6','vote_count.gte':'50'});
    const feeds={
      trending:tmdb('/trending/movie/week'),
      newReleases:discover({sort_by:'popularity.desc','primary_release_date.gte':monthOffset(now,-3),'primary_release_date.lte':today}),
      popular:discover(audience),
      top:discover({...audience,sort_by:'vote_average.desc','vote_count.gte':'500'}),
      action:genre('28|878'),animation:genre('16'),drama:genre('18'),comedy:genre('35'),mystery:genre('9648|53'),
      upcoming:discover({...upcoming,sort_by:'primary_release_date.asc'}),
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
  const match=/^tmdb-([1-9]\d{0,11})$/.exec(id||'');
  if(!match)return null;
  return currentTitles.get(id)||await lookupMovie(match[1]);
}
export function homeTitles(){return [...currentTitles.values()];}
