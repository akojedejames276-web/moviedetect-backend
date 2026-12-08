import { commonsFilm } from './commons-playback.js';
import { researchQA,researchFilm,youtubeResearchFilm } from './research-film.js';
import { openFilms } from './open-films.js';
import extraShows from './show-catalog.json' with { type:'json' };
import { extraMovies } from './movie-catalog.js';

export const titles = [
  { id:'blade', title:'Blade Runner 2049', year:2017, genre:'Sci-fi', cast:'Ryan Gosling, Harrison Ford', description:'A young blade runner uncovers a buried secret that leads him to a former officer missing for thirty years.', clues:'replicant detective orange desert hologram joi officer k' },
  { id:'dune', title:'Dune', year:2021, genre:'Adventure', cast:'Timothée Chalamet, Zendaya', description:'A gifted young man travels to a desert planet to protect the future of his family and his people.', clues:'sandworms spice arrakis paul atreides desert' },
  { id:'matrix', title:'The Matrix', year:1999, genre:'Sci-fi', cast:'Keanu Reeves, Laurence Fishburne', description:'A computer hacker discovers that the world he knows is a simulation.', clues:'red pill blue pill neo morpheus simulated reality hacker bullet time' },
  { id:'maverick', title:'Top Gun: Maverick', year:2022, genre:'Action', cast:'Tom Cruise, Miles Teller, Jennifer Connelly', description:'After more than thirty years of service, Maverick trains a new generation of elite naval aviators.', clues:'fighter jets pilot topgun naval aviator rooster maverick', rating:8.3, runtime:130, trailer:'giXco2jaZ_4', genres:['Action','Drama'], backdrop:'maverick-backdrop', poster:'rail-maverick' },
  { id:'oppenheimer', title:'Oppenheimer', year:2023, genre:'Drama', cast:'Cillian Murphy, Emily Blunt', description:'A physicist leads the effort to develop the first atomic bomb.', clues:'manhattan project atomic bomb trinity physicist' },
  { id:'avatar', title:'Avatar: The Way of Water', year:2022, genre:'Adventure', cast:'Sam Worthington, Zoe Saldaña', description:'Jake Sully and Neytiri protect their family as an old threat returns to Pandora.', clues:'blue aliens pandora underwater ocean na vi' },
  { id:'interstellar', title:'Interstellar', year:2014, genre:'Sci-fi', cast:'Matthew McConaughey, Anne Hathaway', description:'A team of explorers ventures beyond the solar system in search of a new home.', clues:'black hole wormhole bookshelf tesseract water planet daughter time dilation' },
  { id:'spider', title:'Spider-Man: Across the Spider-Verse', year:2023, genre:'Animation', cast:'Shameik Moore, Hailee Steinfeld', description:'Miles Morales crosses the multiverse and meets a society of Spider-People.', clues:'miles morales gwen multiverse spider society' },
  { id:'bunny', title:'Big Buck Bunny', year:2008, genre:'Animation', cast:'Blender Foundation', description:'A gentle giant confronts three mischievous woodland creatures in this open animated short.', clues:'rabbit butterflies woodland animation blender', sample:true }
];
export const prices = { USD:[0,599,699,999], CAD:[0,799,899,1299], EUR:[0,549,649,899], GBP:[0,449,549,749], NGN:[0,300000,350000,500000], GHS:[0,4999,5999,7999], KES:[0,49900,59900,89900], ZAR:[0,5999,6999,9999] };
export const plans = ['Free','Movies','Live','All Access'];

titles.push(
  {id:'dragon',title:'House of the Dragon',year:2022,genre:'Fantasy',cast:'Emma D’Arcy, Matt Smith',description:'The Targaryen dynasty faces a succession dispute that threatens to tear it apart.',clues:'targaryen dragons succession westeros',type:'tv',rating:8.4},
  {id:'lastofus',title:'The Last of Us',year:2023,genre:'Drama',cast:'Pedro Pascal, Bella Ramsey',description:'A smuggler escorts a teenager across a country devastated by a fungal outbreak.',clues:'joel ellie cordyceps clickers fungus',type:'tv',rating:8.7},
  {id:'bear',title:'The Bear',year:2022,genre:'Drama',cast:'Jeremy Allen White, Ayo Edebiri',description:'A young chef returns to Chicago to run his family’s sandwich shop.',clues:'carmy sydney chicago chef restaurant sandwich',type:'tv',rating:8.6},
  {id:'wednesday',title:'Wednesday',year:2022,genre:'Mystery',cast:'Jenna Ortega',description:'Wednesday Addams investigates a mystery at Nevermore Academy.',clues:'addams nevermore thing hand school',type:'tv',rating:8.1},
);
const details = {
  blade:{rating:8.0,runtime:164,trailer:'gCcx85zbxz4',genres:['Sci-fi','Drama'],poster:'rail-blade',backdrop:'hero'},
  dune:{rating:8.0,runtime:155,trailer:'n9xhJrPXop4',genres:['Adventure','Sci-fi'],poster:'rail-dune',backdrop:'dune-backdrop'},
  matrix:{rating:8.7,runtime:136,trailer:'vKQi3bBA1y8',genres:['Action','Sci-fi'],poster:'rail-matrix'},
  oppenheimer:{rating:8.1,trailer:'uYPbbksJxIg'},
  avatar:{rating:7.6,runtime:192,trailer:'d9MyW72ELq0',backdrop:'avatar-backdrop'},
  interstellar:{rating:8.4,trailer:'zSWdZVtXT7E'},
  spider:{rating:8.6,trailer:'cqGjhVJWtEg'}
};
for (const title of titles) Object.assign(title,details[title.id]);

titles.push(...extraMovies,...extraShows);


titles.push(
  {id:'beyond-spider-verse',title:'Spider-Man: Beyond the Spider-Verse',year:2027,genre:'Animation',cast:'Shameik Moore, Hailee Steinfeld',
    description:'Miles Morales returns for the final chapter of the Spider-Verse saga.',clues:'spider man miles morales spider verse',poster:'catalog-placeholder',
    productionCountries:['US'],releaseDates:{US:'2027-06-18'},releaseSource:'https://www.sonypicturesanimation.com/index.php/projects/films/spider-man-beyond-spider-verse'},
  {id:'lionheart',title:'Lionheart',year:2018,genre:'Drama',cast:'Genevieve Nnaji, Nkem Owoh',description:'A woman steps in to help keep her family’s transport company afloat.',clues:'nigerian family transport company',poster:'catalog-placeholder',productionCountries:['NG']},
  {id:'king-of-boys',title:'King of Boys',year:2018,genre:'Crime',cast:'Sola Sobowale, Adesua Etomi',description:'A businesswoman with political ambitions faces a dangerous struggle for power.',clues:'nigerian political crime businesswoman',poster:'catalog-placeholder',productionCountries:['NG']},
  {id:'dangal',title:'Dangal',year:2016,genre:'Drama',cast:'Aamir Khan, Fatima Sana Shaikh',description:'A former wrestler coaches his daughters to compete at the highest level.',clues:'indian bollywood wrestling sisters',poster:'catalog-placeholder',productionCountries:['IN']},
  {id:'three-idiots',title:'3 Idiots',year:2009,genre:'Comedy',cast:'Aamir Khan, R. Madhavan',description:'Two friends retrace their engineering college days while searching for a missing classmate.',clues:'bollywood engineering college friends rancho',poster:'catalog-placeholder',productionCountries:['IN']}
);

const productionMarkets={
  bunny:['NL'], parasite:['KR'], 'mad-max':['AU','US'], furiosa:['AU','US'],
  flow:['LV','FR','BE'], 'grand-budapest':['US','DE'], 'past-lives':['US','KR'],
  'poor-things':['US','GB','IE'], oppenheimer:['US','GB'], interstellar:['US','GB'],
  dune:['US','CA'], 'dune-two':['US','CA'], barbie:['US','GB'], matrix:['US','AU'],
  'blade':['US','GB','CA'], dark:['DE'], arcane:['US','FR'], shogun:['US'],
};
for(const title of titles)title.productionCountries=title.productionCountries||productionMarkets[title.id]||['US'];
const severance=titles.find(title=>title.id==='severance');
severance.trailer='xEQP4VVuyrY';
severance.officialProvider={name:'Apple TV',url:'https://www.apple.com/tv-pr/originals/severance/'};
const bunny=titles.find(title=>title.id==='bunny');
bunny.runtime=10;
bunny.attribution='Big Buck Bunny © 2008 Blender Foundation, licensed under CC BY 3.0.';

titles.push(...openFilms.map(({videoId,sourceUrl,license,...film})=>({
  ...film,youtubeVideoId:videoId,poster:'catalog-placeholder',posterUrl:'https://i.ytimg.com/vi/'+videoId+'/hqdefault.jpg',openFilm:true,attribution:'© Blender Foundation · '+license,licenseSource:sourceUrl
})));
bunny.openFilm=true;
bunny.licenseSource='https://peach.blender.org/about/';

titles.push(researchFilm);
if(researchQA)titles.push(youtubeResearchFilm);

titles.push(commonsFilm);
