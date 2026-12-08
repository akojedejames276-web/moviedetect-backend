const archiveOrigin='https://archive.org';
const openLicense=/^https?:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/\d\.\d|publicdomain\/(?:zero|mark)\/1\.0)\/?$/i;
const normalize=value=>String(value??'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,' ').trim();

async function readArchive(path){
  const response=await fetch(archiveOrigin+path,{signal:AbortSignal.timeout(3500)});
  if(!response.ok)throw new Error('Internet Archive verification unavailable');
  return response.json();
}

export async function archivePlayback(title,runtimeMinutes){
  if(!title?.title||!Number.isSafeInteger(title.year)||!Number.isFinite(runtimeMinutes)||runtimeMinutes<=0)return [];
  const term=title.title.replace(/["\\]/g,' ');
  const year=title.year;
  const params=new URLSearchParams({q:`title:"${term}" AND year:${year} AND mediatype:movies AND licenseurl:*`,rows:'5',output:'json'});
  for(const field of ['identifier','title','year'])params.append('fl[]',field);
  const {response}=await readArchive('/advancedsearch.php?'+params);
  const checked=await Promise.allSettled((response?.docs||[]).slice(0,5).map(async entry=>{
    const identifier=entry.identifier;
    if(!/^[\w.-]{1,100}$/.test(identifier)||Number(entry.year)!==year||normalize(entry.title)!==normalize(title.title))return [];
    const {metadata,files}=await readArchive('/metadata/'+encodeURIComponent(identifier));
    if(!openLicense.test(metadata?.licenseurl||'')||String(metadata?.access_restricted_item)==='true'||
      normalize(metadata?.title)!==normalize(title.title))return [];
    return (files||[]).filter(file=>{
      const seconds=Number(file.length);
      return file.name?.toLowerCase().endsWith('.mp4')&&!file.name.includes('/')&&String(file.private)!=='true'&&
        Number.isFinite(seconds)&&Math.abs(seconds-runtimeMinutes*60)<=Math.min(90,runtimeMinutes*6);
    }).sort((a,b)=>(Number(b.height)||0)-(Number(a.height)||0)).slice(0,1).map(file=>({
      id:title.id,access:'free',countries:null,qualityHeight:Number(file.height)||null,
      stream:{type:'mp4',url:archiveOrigin+'/download/'+encodeURIComponent(identifier)+'/'+encodeURIComponent(file.name)}
    }));
  }));
  const items=checked.flatMap(result=>result.value||[]);
  if(!items.length&&checked.some(result=>result.status==='rejected'))throw new Error('Internet Archive metadata unavailable');
  return items;
}
