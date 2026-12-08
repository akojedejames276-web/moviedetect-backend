const file='File:Cosmos Laundromat - First Cycle - Official Blender Foundation release.webm';
export const commonsFilm={
  id:'cosmos-laundromat',type:'movie',title:'Cosmos Laundromat',year:2015,
  genre:'Animation',runtime:12,productionCountries:['NL'],poster:'catalog-placeholder',openFilm:true,
  description:'A sheep on a remote island encounters a mysterious traveler who offers him a new life.',
  clues:'blender gooseberry sheep laundromat cosmos first cycle victor franck animated',
  attribution:'Blender Foundation · CC BY-SA 3.0',
  licenseSource:'https://commons.wikimedia.org/wiki/'+encodeURIComponent(file.replaceAll(' ','_'))
};

const films=new Map([
  [commonsFilm.id,{file,license:'CC BY-SA 3.0',minimumDuration:720}],
  ['coffee-run',{file:'File:Coffee Run - Blender Open Movie-full movie.webm',license:'CC BY 4.0',minimumDuration:180}],
  ['tears-of-steel',{file:'File:Tears of Steel in 4k - Official Blender Foundation release.webm',
    license:'CC BY 3.0',minimumDuration:730}],
  ['sintel',{file:'File:Sintel movie 4K.webm',license:'CC BY 3.0',minimumDuration:880}],
  ['bunny',{file:'File:Big Buck Bunny 4K.webm',license:'CC BY 3.0',minimumDuration:600}],
  ['spring',{file:'File:Spring - Blender Open Movie.webm',license:'CC BY 4.0',minimumDuration:450}],
  ['elephants-dream',{file:'File:Elephants Dream (2006) 1080p24.webm',license:'CC BY 2.5',minimumDuration:650}],
  ['wing-it',{file:'File:WING IT! - Blender Open Movie-full movie.webm',license:'CC BY 4.0',minimumDuration:230}],
  ['charge',{file:'File:Charge - Blender Open Movie-full movie.webm',license:'CC BY 4.0',minimumDuration:255}]
]);
export const isCommonsTitle=id=>films.has(id);
const cache=new Map();
export async function commonsPlayback(id){
  const title=films.get(id);
  if(!title)return null;
  const cached=cache.get(id);
  if(cached?.until>Date.now())return cached.promise;
  const entry={until:Date.now()+3600000};
  entry.promise=(async()=>{
    const params=new URLSearchParams({action:'query',format:'json',formatversion:'2',titles:title.file,prop:'imageinfo',iiprop:'url|mime|size|extmetadata'});
    const response=await fetch('https://commons.wikimedia.org/w/api.php?'+params,{
      headers:{'User-Agent':'MovieDetect/1.0 (support@moviedetectai.com.ng)'},signal:AbortSignal.timeout(5000)
    });
    if(!response.ok)throw new Error('Wikimedia Commons verification unavailable');
    const page=(await response.json()).query?.pages?.[0];
    const image=page?.imageinfo?.[0];
    if(page?.title!==title.file||image?.mime!=='video/webm'||!(image.duration>=title.minimumDuration)||
      image.extmetadata?.LicenseShortName?.value!==title.license)return null;
    const url=new URL(image.url);
    if(url.origin!=='https://upload.wikimedia.org'||!url.pathname.startsWith('/wikipedia/commons/'))return null;
    return {id,access:'free',countries:null,qualityHeight:image.height,stream:{type:'webm',url:url.origin+url.pathname}};
  })().catch(error=>{if(cache.get(id)===entry)cache.delete(id);throw error;});
  cache.set(id,entry);
  return entry.promise;
}
