import assert from 'node:assert/strict';
import test from 'node:test';

test('a secondary outage preserves TMDB results for the requested market',async t=>{
  const previousToken=process.env.MOVIEDETECT_TMDB_TOKEN;
  const previousWatchmodeKey=process.env.MOVIEDETECT_WATCHMODE_KEY;
  process.env.MOVIEDETECT_TMDB_TOKEN='test-token';
  process.env.MOVIEDETECT_WATCHMODE_KEY='test-token';
  t.after(()=>{
    if(previousToken===undefined)delete process.env.MOVIEDETECT_TMDB_TOKEN;
    else process.env.MOVIEDETECT_TMDB_TOKEN=previousToken;
    if(previousWatchmodeKey===undefined)delete process.env.MOVIEDETECT_WATCHMODE_KEY;
    else process.env.MOVIEDETECT_WATCHMODE_KEY=previousWatchmodeKey;
  });
  t.mock.method(globalThis,'fetch',async input=>{
    const url=new URL(input);
    if(url.hostname==='api.watchmode.com')return new Response(null,{status:503});
    if(url.pathname==='/3/movie/157336/watch/providers')return new Response(null,{status:503});
    assert.equal(url.pathname,'/3/movie/603/watch/providers');
    return Response.json({results:{US:{
      link:'https://www.themoviedb.org/movie/603/watch?locale=US',
      flatrate:[{provider_name:'Example streaming provider'}]
    }}});
  });

  const {watchOptions}=await import('../watch-options.js');
  const nigeria=await watchOptions({id:'matrix'},'NG');
  assert.equal(nigeria.available,false);
  assert.equal(nigeria.link,null);
  assert.deepEqual(nigeria.groups,[]);
  assert.deepEqual(nigeria.sources,[]);

  const usa=await watchOptions({id:'matrix'},'US');
  assert.equal(usa.available,true);
  assert.deepEqual(usa.groups,[['Stream',['Example streaming provider']]]);

  await assert.rejects(watchOptions({id:'interstellar'},'NG'),/Regional provider lookup unavailable/);
});
