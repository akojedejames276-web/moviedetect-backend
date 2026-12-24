import { applicationDefault,cert,initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';

const projectId='moviedetectai';
const config=process.env.MOVIEDETECT_FIREBASE_WEB_CONFIG;
const credentials=process.env.MOVIEDETECT_FIREBASE_SERVICE_ACCOUNT;
const authEmulator=process.env.FIREBASE_AUTH_EMULATOR_HOST;
const firestoreEmulator=process.env.FIRESTORE_EMULATOR_HOST;
const isLoopback=host=>/^127\.0\.0\.1:\d+$/.test(host||'');
const emulator=Boolean(authEmulator&&firestoreEmulator&&isLoopback(authEmulator)&&isLoopback(firestoreEmulator));
if((authEmulator||firestoreEmulator)&&(!emulator||process.env.RENDER||process.env.NODE_ENV==='production')){
  throw new Error('Firebase emulators are limited to local development.');
}
let app;
let webConfig;
if(config && (emulator || credentials || process.env.GOOGLE_APPLICATION_CREDENTIALS)){
  const { apiKey,authDomain,appId,storageBucket,messagingSenderId,measurementId,projectId:configured }=JSON.parse(config);
  const account=credentials?JSON.parse(credentials):null;
  if(configured!==projectId || !apiKey || !authDomain || !appId || (account && account.project_id!==projectId))
    throw new Error('Firebase configuration must match the moviedetectai project.');
  app=initializeApp(emulator?{projectId}:{projectId,credential:account?cert(account):applicationDefault()});
  webConfig={apiKey,authDomain,appId,projectId,storageBucket,messagingSenderId,measurementId,
    ...(emulator?{emulatorUrl:'http://'+authEmulator}:{})};
}
export {webConfig};
export async function firebaseIdentity(idToken,{allowPendingEmail=false}={}){
  if(!app||typeof idToken!=='string')return null;
  try{
    const token=await getAuth(app).verifyIdToken(idToken,true);
    if(!['password','google.com','phone'].includes(token.firebase.sign_in_provider) ||
       Date.now()/1000-token.auth_time>300)return null;
    const emailVerified=Boolean(token.email_verified&&token.email);
    const pending=allowPendingEmail&&token.firebase.sign_in_provider==='password'&&token.email&&!emailVerified;
    const email=emailVerified||pending?token.email.toLowerCase():null;
    if(!email&&token.firebase.sign_in_provider!=='phone')return null;
    return {uid:token.uid,email,emailVerified,pending:Boolean(pending),name:token.name};
  }catch{return null;}
}
export async function firebasePreferences(uid,prefs){
  const doc=getFirestore(app).collection('moviedetectViewerPreferences').doc(uid);
  if(prefs){await doc.set(prefs);return prefs;}
  return (await doc.get()).data()||null;
}
