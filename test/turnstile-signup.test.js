import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { getAuth } from 'firebase-admin/auth';

test('Firebase signup checks the Turnstile token before Firebase creates the account',async t=>{
  // The test runner isolates this file in its own process.
  delete process.env.DATABASE_URL;
  delete process.env.RENDER;
  delete process.env.MOVIEDETECT_FIREBASE_SERVICE_ACCOUNT;
  process.env.NODE_ENV='test';
  process.env.MOVIEDETECT_DATABASE=':memory:';
  process.env.MOVIEDETECT_ADMIN_EMAILS='admin@example.test';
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
  const {adminApi}=await import('../admin.js');
  const req={method:'POST',headers:{'content-type':'application/json'}};
  const check=body=>accountApi(req,{},'/api/auth/signup',async()=>body,(_,status,data)=>({status,data}),[]);

  assert.equal((await check({provider:'firebase'})).status,400);
  assert.equal(verifier.mock.callCount(),0);
  assert.deepEqual(await check({provider:'firebase',humanToken:'fixture-token'}),{
    status:200,data:{humanVerified:true}
  });
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM users').get()).count,0);

  const email='viewer@example.test';
  const preflight=await check({provider:'firebase',humanToken:'fixture-token',email:' Viewer@example.test '});
  assert.equal(preflight.status,200);
  const {signupProof}=preflight.data;
  const claims={uid:'pending-viewer',email,name:'New Viewer',email_verified:false,
    auth_time:Math.floor(Date.now()/1000),firebase:{sign_in_provider:'password'}};
  t.mock.method(getAuth(),'verifyIdToken',async(idToken,checkRevoked)=>{
    assert.equal(idToken,'fixture-firebase-token');
    assert.equal(checkRevoked,true);
    return claims;
  });
  let session;
  const exchange=(body={})=>accountApi(req,{setHeader(_,value){session=value.split(';')[0];}},
    '/api/auth/firebase/session',async()=>({idToken:'fixture-firebase-token',...body}),(_,status,data)=>({status,data}),[]);
  assert.equal((await exchange()).status,401);
  assert.equal((await exchange({registration:true,signupProof:'invalid'})).status,400);
  claims.email='other-viewer@example.test';
  assert.equal((await exchange({registration:true,signupProof})).status,400);
  claims.email=email;
  assert.deepEqual(await exchange({registration:true,signupProof}),{status:200,data:{verificationRequired:true}});
  assert.equal(session,undefined);
  assert.equal((await exchange({registration:true,signupProof})).status,200);

  const admin=await db.prepare('INSERT INTO users (email,name,salt,password) VALUES (?,?,?,?) RETURNING id')
    .get('admin@example.test','Test Admin','fixture','fixture');
  await db.prepare('INSERT INTO account_profiles (user_id,verified_at) VALUES (?,?)').run(admin.id,new Date().toISOString());
  const adminToken='test-admin-session';
  await db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(createHash('sha256').update(adminToken).digest('hex'),admin.id,Date.now()+60000);
  const adminCall=(path,body,cookie='moviedetect_session='+adminToken)=>adminApi({method:body?'POST':'GET',
    headers:{cookie,'content-type':'application/json','x-moviedetect-admin':'1'}},{},new URL(path,'https://moviedetectai.com.ng'),{
    json:(_,status,data)=>({status,data}),readBody:async()=>body
  });
  const accounts=await adminCall('/api/admin/accounts?q='+encodeURIComponent(email));
  assert.equal(accounts.data.rows.length,1);
  const [viewer]=accounts.data.rows;
  assert.equal(viewer.verified_at,null);
  const assignment={userId:viewer.id,plan:6,currency:'NGN',term:1,reference:'RECEIPT-1001'};
  assert.equal((await adminCall('/api/admin/manual-membership',assignment,'')).status,401);
  const initial=await adminCall('/api/admin/manual-membership',assignment);
  assert.equal(initial.status,200);
  assert.equal(initial.data.membership.plan,'Basic');
  assert.equal(initial.data.membership.paid,1);
  assert.equal((await adminCall('/api/admin/manual-membership',assignment)).data.membership.id,initial.data.membership.id);

  claims.email_verified=true;
  assert.deepEqual(await exchange(),{status:200,data:{signedIn:true}});
  assert.ok(session);
  assert.equal((await adminCall('/api/admin/manual-membership',assignment,session)).status,403);
  const verified=await adminCall('/api/admin/accounts?q='+encodeURIComponent(email));
  assert.equal(verified.data.rows[0].id,viewer.id);
  assert.ok(verified.data.rows[0].verified_at);
  assert.equal(verified.data.rows[0].paid_orders,1);
  const upgrade=await adminCall('/api/admin/manual-membership',{...assignment,plan:5,reference:'RECEIPT-1002'});
  assert.equal(upgrade.data.membership.plan,'Premium');
  const downgrade=await adminCall('/api/admin/manual-membership',{userId:viewer.id,plan:0});
  assert.deepEqual(downgrade,{status:200,data:{membership:null}});
  assert.equal((await db.prepare('SELECT COUNT(*) AS count FROM membership_controls WHERE replaced_at IS NOT NULL').get()).count,2);

  verification={success:true,action:'signin',hostname:'moviedetectai.com.ng'};
  assert.equal((await check({provider:'firebase',humanToken:'fixture-token'})).status,400);
  verification={success:true,action:'signup',hostname:'other.example'};
  assert.equal((await check({provider:'firebase',humanToken:'fixture-token'})).status,400);
  verification={success:false,'error-codes':['invalid-input-secret']};
  assert.equal((await check({provider:'firebase',humanToken:'fixture-token'})).status,503);

  process.env.MOVIEDETECT_TURNSTILE_SITE_KEY='0x'+'x'.repeat(33);
  const invalidConfig=await import('../human-verification.js?invalid-site-key');
  assert.equal(invalidConfig.humanSiteKey,null);
  await assert.rejects(invalidConfig.verifyHuman('fixture-token','signup'),/misconfigured/);
});
