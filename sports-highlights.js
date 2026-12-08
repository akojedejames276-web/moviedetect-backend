const key=process.env.MOVIEDETECT_YOUTUBE_API_KEY;
const publishers=['@FIFA','@NBA','@MLB','@NFL','@NHL','@Wimbledon','@PGATOUR'];
const videoId=/^[A-Za-z0-9_-]{11}$/;
let feed;

async function youtube(resource,params){
  const query=new URLSearchParams({key,...params});
  const response=await fetch('https://www.googleapis.com/youtube/v3/'+resource+'?'+query,{signal:AbortSignal.timeout(4500)});
  if(!response.ok)throw new Error('YouTube sports highlights unavailable');
  return (await response.json()).items||[];
}

async function collect(){
  const uploads=await Promise.allSettled(publishers.map(async handle=>{
    const [channel]=await youtube('channels',{part:'contentDetails',forHandle:handle});
    const playlistId=channel?.contentDetails?.relatedPlaylists?.uploads;
    if(!playlistId)return [];
    const items=await youtube('playlistItems',{part:'snippet,contentDetails',playlistId,maxResults:'20'});
    return items.filter(item=>/\bhighlights?\b/i.test(item.snippet?.title||''))
      .map(item=>item.contentDetails?.videoId).filter(id=>videoId.test(id||'')).slice(0,6);
  }));
  const ids=[...new Set(uploads.flatMap(result=>result.value||[]))];
  if(!ids.length)return [];
  return youtube('videos',{id:ids.join(','),part:'snippet,status,contentDetails'});
}

export async function sportsHighlights(country){
  if(!key)return [];
  if(!feed||feed.until<=Date.now()){
    const entry={until:Date.now()+30*60000};
    entry.promise=collect().then(items=>{
      if(!items.length)entry.until=Date.now()+120000;
      return items;
    }).catch(()=>{entry.until=Date.now()+120000;return [];});
    feed=entry;
  }
  return (await feed.promise).filter(item=>{
    const region=item.contentDetails?.regionRestriction;
    return videoId.test(item.id||'')&&item.status?.privacyStatus==='public'&&item.status.embeddable===true&&
      item.snippet?.liveBroadcastContent==='none'&&item.contentDetails?.contentRating?.ytRating!=='ytAgeRestricted'&&
      (!region?.allowed||region.allowed.includes(country))&&!region?.blocked?.includes(country);
  }).sort((a,b)=>String(b.snippet.publishedAt).localeCompare(String(a.snippet.publishedAt))).slice(0,14)
    .map(item=>({id:item.id,title:item.snippet.title,publisher:item.snippet.channelTitle,
      poster:'https://i.ytimg.com/vi/'+item.id+'/hqdefault.jpg'}));
}
