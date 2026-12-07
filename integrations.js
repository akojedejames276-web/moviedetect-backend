const appUrl=process.env.MOVIEDETECT_BASE_URL;
export const baseUrl=appUrl && /^https?:\/\/[^/]+\/?$/.test(appUrl)?appUrl.replace(/\/$/,''):null;
export const aiReady=Boolean(process.env.OPENAI_API_KEY);
export const emailReady=Boolean(process.env.RESEND_API_KEY && process.env.MOVIEDETECT_FROM_EMAIL);
export const supportReady=Boolean(emailReady && process.env.MOVIEDETECT_SUPPORT_EMAIL);
export const stripeReady=Boolean((process.env.MOVIEDETECT_RESEARCH_QA!=='1'||/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'')) && /^(sk|rk)_(test|live)_/.test(process.env.STRIPE_SECRET_KEY||'') && process.env.STRIPE_WEBHOOK_SECRET?.startsWith('whsec_') && baseUrl);
export const stripeTestMode=/^(sk|rk)_test_/.test(process.env.STRIPE_SECRET_KEY||'');
export async function sendEmail(to,subject,text,replyTo) {
  const response=await fetch('https://api.resend.com/emails',{
    method:'POST',headers:{Authorization:'Bearer '+process.env.RESEND_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({from:process.env.MOVIEDETECT_FROM_EMAIL,to:[to],subject,text,reply_to:replyTo}),
    signal:AbortSignal.timeout(10000)
  });
  if(!response.ok) throw new Error('Email delivery failed');
}
export async function aiRank(clue,catalog,language='en') {
  const response=await fetch('https://api.openai.com/v1/responses',{
    method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY,'Content-Type':'application/json'},
    body:JSON.stringify({
      model:process.env.MOVIEDETECT_AI_MODEL || 'gpt-4.1-mini',store:false,max_output_tokens:650,
      instructions:'Rank only titles from the catalog provided in the input. Match clues to evidence, leave matches empty if there is no plausible evidence, and do not claim playback availability. Return at most five ranked matches with brief explanations and one optional follow-up question in the requested language.',
      input:JSON.stringify({clue,language,catalog:catalog.map(({id,title,description,clues,cast,year})=>({id,title,description,clues,cast,year}))}),
      text:{format:{type:'json_schema',name:'catalog_matches',strict:true,schema:{
        type:'object',additionalProperties:false,required:['matches','followUp'],
        properties:{matches:{type:'array',items:{type:'object',additionalProperties:false,required:['id','reason'],properties:{id:{type:'string'},reason:{type:'string'}}}},followUp:{type:'string'}}
      }}}
    }),signal:AbortSignal.timeout(12000)
  });
  if(!response.ok){
    console.warn('OpenAI ranking request failed with HTTP status',response.status);
    throw new Error('AI search unavailable');
  }
  const data=await response.json();
  const content=data.output?.flatMap(item=>item.content||[]).find(item=>item.type==='output_text');
  const output=JSON.parse(content?.text || '');
  const used=new Set();
  const results=output.matches.flatMap(match=>{
    const title=catalog.find(item=>item.id===match.id);
    if(!title || used.has(title.id) || !match.reason) return [];
    used.add(title.id);
    return [{...title,matched:[],reason:match.reason.slice(0,400)}];
  }).slice(0,5);
  return {results,followUp:output.followUp.slice(0,220),engine:'ai-catalog'};
}
export async function transcribe(bytes,format) {
  const data=new FormData();
  data.set('file',new Blob([bytes],{type:format.mime}),'clue.'+format.ext);
  data.set('model',process.env.MOVIEDETECT_TRANSCRIPTION_MODEL || 'gpt-4o-mini-transcribe');
  const response=await fetch('https://api.openai.com/v1/audio/transcriptions',{
    method:'POST',headers:{Authorization:'Bearer '+process.env.OPENAI_API_KEY},body:data,signal:AbortSignal.timeout(25000)
  });
  if(!response.ok) throw new Error('Transcription unavailable');
  return (await response.json()).text?.trim().slice(0,1000) || '';
}
