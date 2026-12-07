import { db } from './database.js';

export async function sourceRatings(keys,userId){
  if(!keys.length)return new Map();
  const placeholders=keys.map(()=>'?').join(',');
  const rows=await db.prepare(`SELECT source_id,AVG(rating) AS average,COUNT(*) AS votes,
    MAX(CASE WHEN user_id=? THEN rating ELSE NULL END) AS mine
    FROM playback_source_ratings WHERE source_id IN (${placeholders}) GROUP BY source_id`).all(userId??0,...keys);
  return new Map(rows.map(row=>[row.source_id,{
    average:Math.round(Number(row.average)*10)/10,votes:Number(row.votes),mine:row.mine==null?null:Number(row.mine)
  }]));
}

export async function rateSource(key,userId,rating){
  await db.prepare(`INSERT INTO playback_source_ratings (source_id,user_id,rating) VALUES (?,?,?)
    ON CONFLICT(source_id,user_id) DO UPDATE SET rating=excluded.rating`).run(key,userId,rating);
  return (await sourceRatings([key],userId)).get(key);
}
