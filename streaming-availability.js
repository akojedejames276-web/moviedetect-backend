const directKey=process.env.MOVIEDETECT_STREAMING_AVAILABILITY_KEY;
const rapidKey=process.env.MOVIEDETECT_STREAMING_AVAILABILITY_RAPIDAPI_KEY;
export const streamingAvailabilityReady=Boolean(directKey||rapidKey);
const clients=[
  directKey&&{root:'https://api.movieofthenight.com/v4/',headers:{'X-API-Key':directKey}},
  rapidKey&&{root:'https://streaming-availability.p.rapidapi.com/',
    headers:{'X-RapidAPI-Key':rapidKey,'X-RapidAPI-Host':'streaming-availability.p.rapidapi.com'}}
].filter(Boolean);
async function getShow(path,params){
  for(const {root,headers} of clients){
    try{
      const url=new URL(path,root);
      url.search=params;
      const response=await fetch(url,{headers:{...headers,Accept:'application/json'},signal:AbortSignal.timeout(3500),redirect:'error'});
      if(response.status===404)return null;
      if(response.ok)return await response.json();
    }catch{}
  }
  throw new Error('Streaming Availability offer lookup failed');
}
const methods=new Map([
  ['free','Free'],['subscription','Subscription'],['addon','Add-on subscription'],['rent','Rent'],['buy','Buy']
]);
const listings=new Map();

function httpsLink(value){
  if(typeof value!=='string')return null;
  try{
    const url=new URL(value);
    return url.protocol==='https:'&&!url.username&&!url.password?url.href:null;
  }catch{return null;}
}

export function streamingAvailabilitySources(type,id,country,{language='en',granularity='show'}={}){
  const market=country.toLowerCase();
  const titleId=type+'/'+id;
  const key=[titleId,market,language,granularity].join(':');
  const cached=listings.get(key);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+3600000};
  entry.promise=(async()=>{
    const params=new URLSearchParams({country:market,output_language:language});
    if(type==='tv')params.set('series_granularity',granularity);
    const show=await getShow('shows/'+encodeURIComponent(titleId),params);
    if(show?.tmdbId!==titleId)return [];
    const optionsFor=item=>{
      const options=item?.streamingOptions?.[market];
      return Array.isArray(options)?options.flatMap(option=>{
      const method=methods.get(option?.type);
      const label=option?.type==='addon'?option.addon?.name:option?.service?.name;
      const name=typeof label==='string'?label.trim():'';
      const url=httpsLink(option?.link);
      const logo=httpsLink(option?.service?.imageSet?.darkThemeImage);
      if(!method||!name||!url||(option.expiresSoon&&Number.isFinite(option.expiresOn)&&option.expiresOn*1000<=Date.now()))return [];
      return [{name,method,url,logo,listingProvider:'Streaming Availability'}];
      }).slice(0,24):[];
    };
    if(granularity==='show')return optionsFor(show);
    return (Array.isArray(show.seasons)?show.seasons:[]).slice(0,40).map(season=>({
      title:season.title,sources:optionsFor(season),
      episodes:(Array.isArray(season.episodes)?season.episodes:[]).slice(0,120)
        .map(episode=>({title:episode.title,sources:optionsFor(episode)}))
    }));
  })().catch(error=>{
    entry.until=Date.now()+60000;
    throw error;
  });
  if(listings.size>=500)listings.delete(listings.keys().next().value);
  listings.set(key,entry);
  return entry.promise;
}
