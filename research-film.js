export const researchQA=process.env.MOVIEDETECT_RESEARCH_QA==='1';

if(researchQA&&!process.env.MOVIEDETECT_PROXY_TOKEN){
  throw new Error('Research QA requires MOVIEDETECT_PROXY_TOKEN.');
}

const archiveItem='Sita_Sings_the_Blues';
const fileName='Sita_Sings_the_Blues_480p_2150kbps.mp4';
export const researchFilm={
  id:'sita-sings-the-blues',title:'Sita Sings the Blues',year:2008,type:'movie',
  genre:'Animation',runtime:82,productionCountries:['US'],poster:'catalog-placeholder',
  description:'Animator Nina Paley intertwines her own breakup with the story of Sita and Rama from the Ramayana, set to vintage jazz.',
  clues:'nina paley animated ramayana sita rama shadow puppets jazz annette hanshaw musical breakup',
  openFilm:true,attribution:'Sita Sings the Blues by Nina Paley · CC0',
  licenseSource:'https://archive.org/details/'+archiveItem
};

let current;
export function resolveResearchFilm(){
  if(current?.until>Date.now())return current.result;
  const entry={until:Date.now()+3600000};
  entry.result=(async()=>{
    try{
      const response=await fetch('https://archive.org/metadata/'+archiveItem,{signal:AbortSignal.timeout(6000)});
      if(!response.ok)throw new Error('Archive lookup failed.');
      const {metadata,files}=await response.json();
      if(metadata?.title!==researchFilm.title||metadata.creator!=='Nina Paley'||String(metadata.date).slice(0,4)!==String(researchFilm.year)||
        !/^https?:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\/?$/.test(metadata.licenseurl||''))return null;
      const movie=files?.find(file=>file.name===fileName&&Number(file.length)>=3600);
      if(!movie)return null;
      return {type:'mp4',url:'https://archive.org/download/'+archiveItem+'/'+fileName};
    }catch(error){
      if(current===entry)current=null;
      throw error;
    }
  })();
  current=entry;
  return entry.result;
}


export const youtubeResearchFilm={
  id:'blood-and-romance',title:'Blood & Romance',year:2026,type:'movie',
  genre:'Drama',productionCountries:['NG'],poster:'catalog-placeholder',
  cast:'Itele Dicon, Cynthia Clarke, Toosweet Annan, Emem Ufot',
  description:'A Nigerian film published by Prestige Filmworks.',
  clues:'blood and romance prestige filmworks nollywood nigerian movie'
};
export const youtubeResearchUpload={
  id:youtubeResearchFilm.id,videoId:'Zv0qK7VI-I0',handle:'@PrestigeFilmworksTV',countries:null
};
