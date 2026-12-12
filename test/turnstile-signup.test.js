import assert from 'node:assert/strict';
import test from 'node:test';

test('Firebase signup checks the Turnstile token before Firebase creates the account',async t=>{
  // The test runner isolates this file in its own process.
  delete process.env.DATABASE_URL;
  delete process.env.RENDER;
  delete process.env.MOVIEDETECT_FIREBASE_SERVICE_ACCOUNT;
  process.env.NODE_ENV='test';
  process.env.MOVIEDETECT_DATABASE=':memory:';
  process.env.FIREBASE_AUTH_EMULATOR_HOST='127.0.0.1:9099';
  process.env.FIRESTORE_EMULATOR_HOST='127.0.0.1:8080';
  process.env.MOVIEDETECT_FIREBASE_WEB_CONFIG=JSON.stringify({
    projectId:'moviedetectai',apiKey:'fixture-api-key',authDomain:'fixture.invalid',appId:'fixture-app-id'
  });
  process.env.MOVIEDETECT_TURNSTILE_SITE_KEY='fixture-site-key';
  process.env.MOVIEDETECT_TURNSTILE_SECRET_KEY='fixture-secret-key';
  process.env.MOVIEDETECT_TURNSTILE_HOSTNAME='moviedetectai.com.ng';
  let verification={success:true,action:'signup',hostname:'moviedetectai.com.ng'};
  const verifier=t.mock.method(globalThis,'fetch',async (url,options)=>{
    assert.equal(url,'https://challenges.cloudflare.com/turnstile/v0/siteverify');
    assert.equal(options.method,'POST');
    assert.equal(options.body.get('response'),'fixture-token');
    return Response.json(verification);
  });
  const {accountApi}=await import('../accounts.js');
  const {db}=await import('../database.js');
  const req={method:'POST',headers:{'content-type':'application/json'}};
  const check=body=>accountApi(req,{},'/api/auth/signup',async()=>body,(_,status,data)=>({status,data}),[]);

  assert.equal((await check({provider:'firebase'})).status,400);
  assert.equal(verifier.mock.callCount(),0);
  assert.deepEqual(await check({provider:'firebase',humanToken:'fixture-token'}),{
    status:200,data:{humanVerified:true}
  });
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM users').get()).count,0);

  verification={success:true,action:'signin',hostname:'moviedetectai.com.ng'};
  assert.equal((await check({provider:'firebase',humanToken:'fixture-token'})).status,400);
  verification={success:true,action:'signup',hostname:'other.example'};
  assert.equal((await check({provider:'firebase',humanToken:'fixture-token'})).status,400);

  process.env.MOVIEDETECT_TURNSTILE_SITE_KEY='0x'+'x'.repeat(33);
  const invalidConfig=await import('../human-verification.js?invalid-site-key');
  assert.equal(invalidConfig.humanSiteKey,null);
  await assert.rejects(invalidConfig.verifyHuman('fixture-token','signup'),/misconfigured/);
});
