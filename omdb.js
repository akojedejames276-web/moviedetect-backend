import { tmdbIdForTitle } from './watch-options.js';

const apiKey=process.env.MOVIEDETECT_OMDB_KEY;
const tmdbToken=process.env.MOVIEDETECT_TMDB_TOKEN;
export const omdbReady=Boolean(apiKey&&tmdbToken);
const cache=new Map();
const field=(value,max=300)=>typeof value==='string'&&value.trim()!=='N/A'?value.trim().slice(0,max):'';

export function titleMetadata(title){
  const id=tmdbIdForTitle(title);
  if(!omdbReady||!Number.isSafeInteger(id)||id<1)return Promise.resolve(null);
  const type=title.type==='tv'?'tv':'movie';
  const key=type+':'+id;
  const cached=cache.get(key);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+86400000};
  entry.promise=(async()=>{
    const external=await fetch('https://api.themoviedb.org/3/'+type+'/'+id+'/external_ids',{
      headers:{Authorization:'Bearer '+tmdbToken,Accept:'application/json'},signal:AbortSignal.timeout(3500)
    });
    if(external.status===404)return null;
    if(!external.ok)throw new Error('IMDb lookup unavailable');
    const {imdb_id:imdbId}=await external.json();
    if(!/^tt\d{7,12}$/.test(imdbId||''))return null;
    const url=new URL('https://www.omdbapi.com/');
    url.search=new URLSearchParams({i:imdbId,apikey:apiKey});
    const response=await fetch(url,{signal:AbortSignal.timeout(3500),redirect:'error'});
    if(!response.ok)throw new Error('OMDb is unavailable');
    const item=await response.json();
    if(item.Response!=='True'||item.imdbID!==imdbId||item.Type!==(type==='tv'?'series':'movie'))return null;
    const ratings=(Array.isArray(item.Ratings)?item.Ratings:[]).flatMap(rating=>{
      const source=field(rating?.Source,60),value=field(rating?.Value,30);
      return source&&value?[{source,value}]:[];
    }).slice(0,5);
    return {imdbId,ratings,certification:field(item.Rated,24),runtime:field(item.Runtime,32),
      director:field(item.Director),writer:field(item.Writer),cast:field(item.Actors),awards:field(item.Awards)};
  })().catch(()=>{
    entry.until=Date.now()+60000;
    return null;
  });
  if(cache.size>=500)cache.delete(cache.keys().next().value);
  cache.set(key,entry);
  return entry.promise;
}
