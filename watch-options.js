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
export const providerReady=Boolean(process.env.MOVIEDETECT_TMDB_TOKEN);
const cache=new Map();
function providerList(items){
  return (items||[]).flatMap(item=>typeof item.provider_name==='string'?[item.provider_name]:[]).slice(0,16);
}
export async function watchOptions(title,country){
  const id=identifiers[title.id];
  if(!providerReady||!Number.isInteger(id))return {configured:providerReady,available:false};
  const key=title.id;
  let cached=cache.get(key);
  if(!cached || cached.until<=Date.now()){
    const response=await fetch('https://api.themoviedb.org/3/'+(title.type==='tv'?'tv':'movie')+'/'+id+'/watch/providers',{
      headers:{Authorization:'Bearer '+process.env.MOVIEDETECT_TMDB_TOKEN,Accept:'application/json'},signal:AbortSignal.timeout(6000)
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
  return {configured:true,available:Boolean(groups.length&&link),groups,link};
}
