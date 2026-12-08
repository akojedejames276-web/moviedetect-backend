import { db } from './database.js';
import { normalize,normalizeShow } from './home-feed.js';

const token=process.env.MOVIEDETECT_TMDB_TOKEN;
export const indexEnabled=process.env.MOVIEDETECT_CATALOG_INDEX==='1';
const fold=value=>String(value||'').normalize('NFKC').toLowerCase();
const escapeLike=value=>value.replace(/[!%_]/g,char=>'!'+char);
const monthOf=date=>date.toISOString().slice(0,7);
const monthBefore=month=>{
  const date=new Date(month+'-01T00:00:00Z');
  date.setUTCMonth(date.getUTCMonth()-1);
  return monthOf(date);
};
const currentMonth=()=>monthOf(new Date());
const firstYear=()=>new Date().getUTCFullYear()-30;
const pack=items=>'|'+(items||[]).map(fold).join('|')+'|';
let running;

async function discover(kind,month,page){
  const start=month+'-01';
  const end=new Date(start+'T00:00:00Z');
  end.setUTCMonth(end.getUTCMonth()+1,0);
  const dateField=kind==='movie'?'primary_release_date':'first_air_date';
  const params=new URLSearchParams({include_adult:'false',sort_by:'popularity.desc',page:String(page),
    [dateField+'.gte']:start,[dateField+'.lte']:end.toISOString().slice(0,10)});
  const response=await fetch('https://api.themoviedb.org/3/discover/'+kind+'?'+params,{
    headers:{Authorization:'Bearer '+token,Accept:'application/json'},signal:AbortSignal.timeout(5000)
  });
  if(!response.ok)throw new Error('TMDb catalog page returned HTTP '+response.status);
  const data=await response.json();
  const titles=(data.results||[]).flatMap(raw=>{
    const title=(kind==='movie'?normalize:normalizeShow)(raw);
    if(!title||(title.releaseDate||title.premiere)?.slice(0,7)!==month)return [];
    const originalTitle=raw.original_title||raw.original_name||'';
    return [{...title,originalTitle}];
  });
  return {titles,lastPage:Math.min(500,Math.max(1,Number(data.total_pages)||1))};
}

function advance(cursor,lastPage,now,earliest){
  const {kind,month,page}=cursor;
  if(page<lastPage)return {...cursor,page:page+1};
  if(kind==='movie')return {kind:'tv',month,page:1};
  return {kind:'movie',month:month>earliest?monthBefore(month):now,page:1};
}

const upsertSql='INSERT INTO catalog_index (id,kind,title,year,rating,genres,countries,search_text,payload) VALUES (?,?,?,?,?,?,?,?,?) '+
  'ON CONFLICT(id) DO UPDATE SET kind=excluded.kind,title=excluded.title,year=excluded.year,rating=excluded.rating,genres=excluded.genres,countries=excluded.countries,search_text=excluded.search_text,payload=excluded.payload';
function saveTitle(write,title){
  return write.run(title.id,title.type,fold(title.title),title.year,title.rating||0,pack(title.genres),
    pack(title.productionCountries),fold([title.title,title.originalTitle,title.description,title.cast,...(title.genres||[])].join(' ')),JSON.stringify(title));
}

async function batch(){
  if(!indexEnabled||!token)throw new Error('Catalog sync is not configured');
  const now=currentMonth();
  const earliest=firstYear()+'-01';
  const initial=JSON.stringify({kind:'movie',month:now,page:1});
  await db.prepare('INSERT INTO catalog_sync_cursor (id,cursor) VALUES (1,?) ON CONFLICT DO NOTHING').run(initial);
  let stored=(await db.prepare('SELECT cursor FROM catalog_sync_cursor WHERE id=1').get()).cursor;
  let indexed=0;
  const deadline=Date.now()+18000;
  for(let pages=0;pages<10&&Date.now()<deadline;pages++){
    const current=JSON.parse(stored);
    const cursor=current.month<earliest?JSON.parse(initial):current;
    const {titles,lastPage}=await discover(cursor.kind,cursor.month,cursor.page);
    const next=JSON.stringify(advance(cursor,lastPage,now,earliest));
    const updated=await db.transaction(async tx=>{
      const claimed=await tx.prepare('UPDATE catalog_sync_cursor SET cursor=? WHERE id=1 AND cursor=? RETURNING id').get(next,stored);
      if(!claimed)return false;
      const write=tx.prepare(upsertSql);
      for(const title of titles)await saveTitle(write,title);
      return true;
    });
    if(!updated)break;
    indexed+=titles.length;
    stored=next;
  }
  // Refresh the newest listings even while the historical cursor is farther back.
  if(Date.now()<deadline&&JSON.parse(stored).month!==now){
    const fresh=await Promise.allSettled(['movie','tv'].map(kind=>discover(kind,now,1)));
    await db.transaction(async tx=>{
      const write=tx.prepare(upsertSql);
      for(const result of fresh)for(const title of result.value?.titles||[])await saveTitle(write,title);
    });
  }
  return {indexed,next:JSON.parse(stored)};
}
export function syncCatalog(){
  running??=batch().finally(()=>{running=null;});
  return running;
}
export async function indexedTitle(id){
  if(!indexEnabled)return null;
  const row=await db.prepare('SELECT payload FROM catalog_index WHERE id=?').get(id);
  return row?JSON.parse(row.payload):null;
}
export async function searchIndex({query='',kind='',year='',rating=0,genre='',country='',sort='',offset=0,limit=24,includeDescription=true}={}){
  if(!indexEnabled)return [];
  const clauses=['year>=?'];
  const values=[firstYear()];
  if(kind){clauses.push('kind=?');values.push(kind);}
  if(/^\d{4}$/.test(year)){clauses.push('year=?');values.push(Number(year));}
  if(rating>0){clauses.push('rating>=?');values.push(rating);}
  if(genre){clauses.push("genres LIKE ? ESCAPE '!'");values.push('%'+escapeLike(pack([genre]))+'%');}
  if(/^[A-Z]{2}$/.test(country)){clauses.push("countries LIKE ? ESCAPE '!'");values.push('%'+escapeLike(pack([country]))+'%');}
  for(const word of fold(query).trim().split(/\s+/).filter(Boolean).slice(0,8)){
    clauses.push((includeDescription?'search_text':'title')+" LIKE ? ESCAPE '!'");
    values.push('%'+escapeLike(word)+'%');
  }
  const order=sort==='az'?'title,year DESC,id':'year DESC,title,id';
  const rows=await db.prepare('SELECT payload FROM catalog_index WHERE '+clauses.join(' AND ')+
    ' ORDER BY '+order+' LIMIT ? OFFSET ?').all(...values,limit,offset);
  return rows.map(row=>JSON.parse(row.payload));
}
