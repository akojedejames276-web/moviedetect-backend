const token=process.env.MOVIEDETECT_TMDB_TOKEN;
export const tmdbReady=Boolean(token);
const cache=new Map();

export function tmdbImage(path,size){
  return typeof path==='string'&&/^\/[A-Za-z0-9]+\.(jpg|png|webp)$/.test(path)?
    'https://image.tmdb.org/t/p/'+size+path:undefined;
}

export function tmdbLanguage(language){
  const languages={en:'en-US',es:'es-ES',fr:'fr-FR',tr:'tr-TR'};
  return Object.hasOwn(languages,language)?languages[language]:'en-US';
}

export function tmdbJson(path,params={},ttl=0){
  const query=new URLSearchParams(params);
  const key=path+(query.size?'?'+query:'');
  const cached=cache.get(key);
  if(cached?.until>Date.now())return cached.promise;
  if(!tmdbReady)return Promise.resolve(null);
  const promise=(async()=>{
    const response=await fetch('https://api.themoviedb.org/3'+key,{
      headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(5000)
    });
    if(response.status===404)return null;
    if(!response.ok)throw new Error('TMDB returned HTTP '+response.status);
    return response.json();
  })();
  if(ttl){
    const entry={until:Date.now()+ttl,promise};
    if(cache.size>=600)cache.delete(cache.keys().next().value);
    cache.set(key,entry);
    void promise.catch(()=>{if(cache.get(key)===entry)cache.delete(key);});
  }
  return promise;
}
