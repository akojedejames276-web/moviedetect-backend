import { DatabaseSync } from 'node:sqlite';
import { mkdirSync,readFileSync } from 'node:fs';
import pg from 'pg';

const url=process.env.DATABASE_URL;
let pool, sqlite;
let queued=Promise.resolve();

if(url){
  const supabase=/\.pooler\.supabase\.com$|\.supabase\.co$/.test(new URL(url).hostname);
  const ca=supabase?readFileSync(new URL('./certs/supabase-root.crt',import.meta.url)):undefined;
  pool=new pg.Pool({
    connectionString:url,
    ssl:{rejectUnauthorized:true,ca},
    onConnect:client=>client.query('SET search_path TO moviedetect'),
    max:5,
    connectionTimeoutMillis:5000
  });
  pool.on('error',()=>console.error('Unexpected PostgreSQL connection error'));
}else{
  mkdirSync(new URL('./data/',import.meta.url),{recursive:true,mode:0o700});
  sqlite=new DatabaseSync(process.env.MOVIEDETECT_DATABASE || new URL('./data/moviedetect.db',import.meta.url));
  sqlite.exec(`PRAGMA journal_mode = WAL;
CREATE TABLE IF NOT EXISTS admin_resolution (queue TEXT NOT NULL, item_id INTEGER NOT NULL, PRIMARY KEY(queue,item_id));
CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, password TEXT NOT NULL, saved TEXT NOT NULL DEFAULT '[]');
CREATE TABLE IF NOT EXISTS firebase_accounts (uid TEXT PRIMARY KEY, user_id INTEGER UNIQUE NOT NULL REFERENCES users(id));
CREATE TABLE IF NOT EXISTS supabase_accounts (uid TEXT PRIMARY KEY, user_id INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recovery (token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS messages (id INTEGER PRIMARY KEY, email TEXT, message TEXT, created TEXT);
CREATE TABLE IF NOT EXISTS title_feedback (
  id INTEGER PRIMARY KEY, user_id INTEGER REFERENCES users(id), title_id TEXT NOT NULL,
  category TEXT NOT NULL, message TEXT NOT NULL, created TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS memberships (
 id TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), plan INTEGER NOT NULL,
 currency TEXT NOT NULL, amount INTEGER NOT NULL, split INTEGER NOT NULL, started TEXT NOT NULL,
 paid INTEGER NOT NULL DEFAULT 0, sandbox INTEGER NOT NULL, term INTEGER NOT NULL DEFAULT 3
);
CREATE TABLE IF NOT EXISTS membership_payments (
 membership_id TEXT NOT NULL, step INTEGER NOT NULL, provider_id TEXT NOT NULL UNIQUE,
 PRIMARY KEY(membership_id,step)
);
CREATE TABLE IF NOT EXISTS checkout_sessions (
 membership_id TEXT NOT NULL, step INTEGER NOT NULL, session_id TEXT NOT NULL,
 PRIMARY KEY(membership_id,step)
);
CREATE TABLE IF NOT EXISTS viewer_preferences (
  user_id INTEGER PRIMARY KEY REFERENCES users(id), language TEXT NOT NULL,
  country TEXT NOT NULL, currency TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS viewer_progress (
  user_id INTEGER NOT NULL REFERENCES users(id), title_id TEXT NOT NULL,
  position REAL NOT NULL, duration REAL NOT NULL, completed INTEGER NOT NULL,
  updated INTEGER NOT NULL, PRIMARY KEY(user_id,title_id)
);
CREATE TABLE IF NOT EXISTS viewer_reminders (
  user_id INTEGER NOT NULL REFERENCES users(id), event_id TEXT NOT NULL,
  PRIMARY KEY(user_id,event_id)
);`);
  sqlite.exec(readFileSync(new URL('./catalog-index-schema.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('./push-schema.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('./profile-schema.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('./playback-agreement-schema.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('./playback-ratings.sql',import.meta.url),'utf8'));
  sqlite.exec(readFileSync(new URL('./memberships-schema.sql',import.meta.url),'utf8'));
  if(!sqlite.prepare('PRAGMA table_info(memberships)').all().some(column=>column.name==='term'))
    sqlite.exec('ALTER TABLE memberships ADD COLUMN term INTEGER NOT NULL DEFAULT 3');
}

function serialize(work){
  const next=queued.then(work);
  queued=next.catch(()=>{});
  return next;
}
function statements(pgClient, insideTransaction=false){
  return {prepare(sql){
    if(!pgClient){
      const statement=sqlite.prepare(sql);
      const execute=(method,args)=>insideTransaction?statement[method](...args):serialize(()=>statement[method](...args));
      return {
        get:(...args)=>execute('get',args),
        all:(...args)=>execute('all',args),
        run:(...args)=>execute('run',args)
      };
    }
    let index=0;
    const query=sql.replace(/\?/g,()=>'$'+ ++index);
    return {
      get:async (...args)=>(await pgClient.query(query,args)).rows[0],
      all:async (...args)=>(await pgClient.query(query,args)).rows,
      run:(...args)=>pgClient.query(query,args)
    };
  }};
}
async function transact(execute, begin, work){
  await execute(begin);
  try{
    const result=await work();
    await execute('COMMIT');
    return result;
  }catch(error){
    await execute('ROLLBACK');
    throw error;
  }
}
export const db={
  ...statements(pool),
  async transaction(work){
    if(!pool)return serialize(()=>transact(sql=>sqlite.exec(sql),'BEGIN IMMEDIATE',()=>work(statements(null,true))));
    const client=await pool.connect();
    try{return await transact(sql=>client.query(sql),'BEGIN',()=>work(statements(client,true)));}
    finally{client.release();}
  }
};

if(pool){
  try{
    await db.prepare('SELECT id FROM users LIMIT 0').all();
  }catch(error){
    console.error('PostgreSQL startup check failed:',error.code || error.name,error.message?.includes('Tenant or user not found')?'Pooler tenant or user not found':'');
    await pool.end();
    throw new Error('MovieDetect could not connect to PostgreSQL');
  }
}
