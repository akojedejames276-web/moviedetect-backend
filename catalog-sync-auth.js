import { createPublicKey,verify } from 'node:crypto';

const issuer='https://token.actions.githubusercontent.com';
const audience='urn:moviedetectai:catalog-sync';
const workflow='akojedejames276-web/moviedetect-backend/.github/workflows/catalog-sync.yml@refs/heads/main';
let keys;

async function publicKeys(){
  if(keys?.expires>Date.now())return keys.promise;
  const entry={expires:Date.now()+600000};
  entry.promise=(async()=>{
    const response=await fetch(issuer+'/.well-known/jwks',{signal:AbortSignal.timeout(4500)});
    if(!response.ok)throw new Error('GitHub signing keys unavailable');
    return (await response.json()).keys||[];
  })().catch(error=>{if(keys===entry)keys=null;throw error;});
  keys=entry;
  return entry.promise;
}

export async function authorizeCatalogSync(authorization){
  if(typeof authorization!=='string'||authorization.length>8192||!authorization.startsWith('Bearer '))return false;
  const parts=authorization.slice(7).split('.');
  if(parts.length!==3||parts.some(part=>!part||!/^[A-Za-z0-9_-]+$/.test(part)))return false;
  try{
    const [encodedHeader,encodedClaims,signature]=parts;
    const header=JSON.parse(Buffer.from(encodedHeader,'base64url'));
    const claims=JSON.parse(Buffer.from(encodedClaims,'base64url'));
    const now=Math.floor(Date.now()/1000);
    if(header.alg!=='RS256'||typeof header.kid!=='string'||claims.iss!==issuer||claims.aud!==audience||
      !Number.isInteger(claims.exp)||claims.exp<=now||!Number.isInteger(claims.nbf)||claims.nbf>now+15||
      !Number.isInteger(claims.iat)||claims.iat<now-600||claims.iat>now+15||
      claims.ref!=='refs/heads/main'||claims.workflow_ref!==workflow||
      !['schedule','workflow_dispatch'].includes(claims.event_name))return false;
    const jwk=(await publicKeys()).find(key=>key.kid===header.kid&&key.kty==='RSA');
    return Boolean(jwk&&verify('RSA-SHA256',Buffer.from(encodedHeader+'.'+encodedClaims),
      createPublicKey({key:jwk,format:'jwk'}),Buffer.from(signature,'base64url')));
  }catch{return false;}
}
