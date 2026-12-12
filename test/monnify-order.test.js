import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

test('old payment orders offer a new quote only when they have no payments',async t=>{
  delete process.env.DATABASE_URL;
  process.env.MOVIEDETECT_DATABASE=':memory:';
  process.env.MOVIEDETECT_BASE_URL='https://movie.example.test';
  process.env.MONNIFY_MODE='sandbox';
  process.env.MONNIFY_API_KEY='fixture-key';
  process.env.MONNIFY_SECRET_KEY='fixture-secret';
  process.env.MONNIFY_CONTRACT_CODE='fixture-contract';
  const {db}=await import('../database.js');
  const {billingApi}=await import('../billing.js');
  const now=new Date();
  const older=new Date(now.getTime()-45*86400000).toISOString();
  const token='fixture-session';
  const digest=createHash('sha256').update(token).digest('hex');
  await db.prepare('INSERT INTO users (id,email,name,salt,password) VALUES (?,?,?,?,?)')
    .run(1,'viewer@example.test','Test Viewer','fixture','fixture');
  await db.prepare('INSERT INTO account_profiles (user_id,verified_at) VALUES (?,?)').run(1,now.toISOString());
  await db.prepare('INSERT INTO sessions VALUES (?,?,?)').run(digest,1,now.getTime()+86400000);
  const insert=db.prepare('INSERT INTO memberships (id,user_id,plan,currency,amount,split,started,sandbox,term,paid) VALUES (?,?,?,?,?,?,?,?,?,?)');
  await insert.run('legacy',1,4,'NGN',1000,0,now.toISOString(),1,1,0);
  await db.prepare('INSERT INTO checkout_sessions VALUES (?,?,?)').run('legacy',0,'cs_legacy_fixture');
  await insert.run('partially-paid',1,4,'USD',399,1,older,1,3,1);
  await insert.run('previous-mode',1,5,'NGN',2000,0,now.toISOString(),0,1,0);

  const requests=t.mock.method(globalThis,'fetch',async (address,options)=>{
    const target=new URL(address);
    assert.equal(target.origin,'https://sandbox.monnify.com');
    if(target.pathname==='/api/v1/auth/login')return Response.json({
      requestSuccessful:true,responseBody:{accessToken:'fixture-token',expiresIn:300}
    });
    assert.equal(target.pathname,'/api/v1/merchant/transactions/init-transaction');
    const payload=JSON.parse(options.body);
    assert.equal(payload.currencyCode,'NGN');
    assert.match(payload.paymentReference,/^md-test-/);
    return Response.json({requestSuccessful:true,responseBody:{
      paymentReference:payload.paymentReference,checkoutUrl:'https://sandbox.monnify.com/checkout/fixture'
    }});
  });
  const call=(path,method,payload)=>billingApi({method,headers:{cookie:'moviedetect_session='+token}},
    {},'/api/billing/'+path,async()=>payload,async()=>null,(_,status,data)=>({status,data}));
  const membershipResult=await call('memberships','GET');
  const byId=new Map(membershipResult.data.memberships.map(membership=>[membership.id,membership]));
  assert.equal(byId.get('legacy').canPay,false);
  assert.deepEqual(byId.get('legacy').newCheckout,{plan:4,term:1,split:false});
  assert.equal(byId.get('previous-mode').canPay,false);
  assert.equal(byId.get('partially-paid').requiresPaymentAssistance,true);
  assert.equal(byId.get('partially-paid').newCheckout,null);

  for(const id of ['legacy','previous-mode','partially-paid']){
    const response=await call('checkout','POST',{id});
    assert.equal(response.status,409);
    assert.equal(response.data.code,'MONNIFY_ORDER_INCOMPATIBLE');
  }
  assert.equal(requests.mock.callCount(),0);
  const checkout=await call('checkout','POST',{plan:4,term:1,split:false,currency:'NGN'});
  assert.equal(checkout.status,200);
  assert.equal(checkout.data.url,'https://sandbox.monnify.com/checkout/fixture');
  assert.equal(requests.mock.callCount(),2);
  assert.equal((await db.prepare('SELECT paid FROM memberships WHERE id=?').get('partially-paid')).paid,1);
  assert.equal((await db.prepare('SELECT session_id FROM checkout_sessions WHERE membership_id=?').get('legacy')).session_id,'cs_legacy_fixture');
});
