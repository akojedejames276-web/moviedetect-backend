import { normalize,normalizeShow,rememberCatalogTitles } from './home-feed.js';
import { tmdbIdForTitle } from './watch-options.js';
import { tmdbImage,tmdbJson,tmdbLanguage } from './tmdb-client.js';

const hour=3600000;
const positiveId=id=>Number.isSafeInteger(id)&&id>0;
const asList=value=>Array.isArray(value)?value:[];
const cleanText=(value,limit)=>typeof value==='string'?value.trim().slice(0,limit):'';
const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(value)?value:null;
const person=item=>({id:item.id,name:cleanText(item.name,200),photo:tmdbImage(item.profile_path,'w185'),
  department:cleanText(item.known_for_department,80)});
const usablePerson=item=>positiveId(item.id)&&!item.adult&&typeof item.name==='string'&&item.name.trim();
const catalogEntry=item=>item.media_type==='movie'?normalize(item):item.media_type==='tv'?normalizeShow(item):null;
const normalizedName=name=>cleanText(name,300).normalize('NFKC').toLowerCase();

async function enrichmentId(title){
  const known=tmdbIdForTitle(title);
  if(positiveId(known))return known;
  if(title.sample||title.openFilm)return null;
  const type=title.type==='tv'?'tv':'movie';
  if(/^tt\d{7,12}$/.test(title.imdbId||'')){
    const data=await tmdbJson('/find/'+title.imdbId,{external_source:'imdb_id'},hour);
    const matches=asList(data?.[type+'_results']).filter(item=>positiveId(item.id)&&!item.adult);
    if(matches.length===1)return matches[0].id;
  }
  if(!title.title||!Number.isInteger(title.year))return null;
  const data=await tmdbJson('/search/'+type,{query:title.title,include_adult:'false',
    [type==='tv'?'first_air_date_year':'year']:String(title.year)},hour);
  const matches=asList(data?.results).filter(item=>positiveId(item.id)&&!item.adult&&
    Number((item.first_air_date||item.release_date||'').slice(0,4))===title.year&&
    [item.name,item.original_name,item.title,item.original_title].some(name=>normalizedName(name)===normalizedName(title.title)));
  return matches.length===1?matches[0].id:null;
}

export async function titleExtras(title,language){
  const id=await enrichmentId(title);
  if(!id)return null;
  const tv=title.type==='tv';
  const data=await tmdbJson('/'+(tv?'tv':'movie')+'/'+id,{language:tmdbLanguage(language),
    append_to_response:tv?'aggregate_credits':'credits'},hour);
  if(!data||data.adult)return null;
  const credits=tv?data.aggregate_credits:data.credits;
  const cast=asList(credits?.cast).filter(usablePerson).slice(0,40).map(item=>({...person(item),role:
    cleanText(item.character,200)||asList(item.roles).slice(0,3).map(role=>cleanText(role.character,80)).filter(Boolean).join(', ')}));
  const crew=new Map();
  for(const item of asList(credits?.crew).filter(usablePerson)){
    const roles=(item.job?[item.job]:asList(item.jobs).map(job=>job.job)).filter(job=>
      ['Director','Writer','Screenplay','Story','Executive Producer','Producer','Creator','Original Music Composer','Director of Photography','Editor'].includes(job));
    if(!roles.length)continue;
    const entry=crew.get(item.id)||{...person(item),roles:new Set()};
    for(const role of roles)entry.roles.add(role);
    crew.set(item.id,entry);
  }
  const crewRows=[...crew.values()].slice(0,30).map(({roles,...item})=>({...item,role:[...roles].join(', ')}));
  const seasons=asList(data.seasons).filter(item=>Number.isInteger(item.season_number)&&item.season_number>=0)
    .map(item=>({number:item.season_number,name:cleanText(item.name,120),episodeCount:item.episode_count}));
  return {cast,crew:crewRows,seasons};
}

export async function seasonEpisodes(title,season,language){
  const id=await enrichmentId(title);
  if(!id)return null;
  const data=await tmdbJson('/tv/'+id+'/season/'+season,{language:tmdbLanguage(language)},hour);
  if(!data)return null;
  return {number:season,name:cleanText(data.name,120),episodes:asList(data.episodes)
    .filter(item=>item.season_number===season&&positiveId(item.episode_number))
    .map(item=>({number:item.episode_number,name:cleanText(item.name,180),overview:cleanText(item.overview,1200),
      still:tmdbImage(item.still_path,'w300'),airDate:date(item.air_date),runtime:positiveId(item.runtime)?item.runtime:null}))};
}

export async function personDetails(id,language){
  const data=await tmdbJson('/person/'+id,{language:tmdbLanguage(language),append_to_response:'combined_credits'},hour);
  if(!data||!usablePerson(data))return null;
  const acting=asList(data.combined_credits?.cast), behindCamera=asList(data.combined_credits?.crew);
  const filmography=[...new Map([...acting,...behindCamera].sort((a,b)=>(b.popularity||0)-(a.popularity||0))
    .map(catalogEntry).filter(Boolean).map(title=>[title.id,title])).values()];
  const movies=filmography.filter(title=>title.type==='movie').slice(0,24);
  const series=filmography.filter(title=>title.type==='tv').slice(0,24);
  rememberCatalogTitles([...movies,...series]);
  return {...person(data),photo:tmdbImage(data.profile_path,'w342'),biography:cleanText(data.biography,12000),
    birthday:date(data.birthday),birthplace:cleanText(data.place_of_birth,200),movies,series};
}

export async function searchTmdb({q,scope,page,language}){
  const data=await tmdbJson('/search/'+(scope==='all'?'multi':scope),{query:q,page:String(page),
    language:tmdbLanguage(language),include_adult:'false'},5*60000);
  const results=asList(data?.results).map(item=>{
    const kind=scope==='all'?item.media_type:scope;
    if(kind==='person')return usablePerson(item)?{kind,person:person(item)}:null;
    const title=catalogEntry({...item,media_type:kind});
    return title?{kind,title}:null;
  }).filter(Boolean);
  rememberCatalogTitles(results.flatMap(item=>item.title?[item.title]:[]));
  return {results,nextPage:page<Math.min(500,data?.total_pages||0)?page+1:null};
}

export async function catalogProviders(type,market,language){
  const data=await tmdbJson('/watch/providers/'+type,{watch_region:market,language:tmdbLanguage(language)},hour);
  return asList(data?.results).filter(item=>positiveId(item.provider_id)&&typeof item.provider_name==='string')
    .sort((a,b)=>a.provider_name.localeCompare(b.provider_name)).map(item=>({id:item.provider_id,name:item.provider_name}));
}
