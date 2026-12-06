export const extraMovies = [
  {id:'barbie',title:'Barbie',year:2023,genre:'Comedy',cast:'Margot Robbie, Ryan Gosling',rating:7.0,trailer:'pBk4NYhWNMM',description:'Barbie and Ken leave their familiar world and discover life outside Barbieland.',clues:'pink barbie ken doll real world'},
  {id:'everything',title:'Everything Everywhere All at Once',year:2022,genre:'Action',cast:'Michelle Yeoh, Ke Huy Quan',rating:7.8,trailer:'wxN1T1uxQ2g',description:'A laundromat owner is drawn into a multiverse conflict while trying to keep her family together.',clues:'laundromat multiverse bagel googly eyes'},
  {id:'arrival',title:'Arrival',year:2016,genre:'Sci-fi',cast:'Amy Adams, Jeremy Renner',rating:7.9,trailer:'tFMo3UJ4B4g',description:'A linguist works to communicate with visitors whose spacecraft have appeared around the world.',clues:'aliens linguist heptapod circular symbols language'},
  {id:'whiplash',title:'Whiplash',year:2014,genre:'Drama',cast:'Miles Teller, J. K. Simmons',rating:8.5,description:'An ambitious jazz drummer faces a demanding instructor at a music conservatory.',clues:'jazz drums conservatory tempo fletcher'},
  {id:'parasite',title:'Parasite',year:2019,genre:'Thriller',cast:'Song Kang-ho, Cho Yeo-jeong',rating:8.5,description:'A family finds work in a wealthy household, leading to an escalating clash between the two families.',clues:'korean basement wealthy house tutoring family'},
  {id:'dune-two',title:'Dune: Part Two',year:2024,genre:'Sci-fi',cast:'Timothée Chalamet, Zendaya',rating:8.2,trailer:'Way9Dexny3w',description:'Paul Atreides joins Chani and the Fremen in a struggle over the future of Arrakis.',clues:'paul chani fremen sandworm arrakis'},
  {id:'mad-max',title:'Mad Max: Fury Road',year:2015,genre:'Action',cast:'Charlize Theron, Tom Hardy',rating:8.0,description:'Furiosa and a group of fugitives cross a vast desert with a warlord pursuing them.',clues:'furiosa war rig desert chase v8 wasteland'},
  {id:'grand-budapest',title:'The Grand Budapest Hotel',year:2014,genre:'Comedy',cast:'Ralph Fiennes, Tony Revolori',rating:8.1,description:'A hotel concierge and his lobby boy become entangled in a dispute over a valuable painting.',clues:'pink hotel concierge lobby boy painting'},
  {id:'knives-out',title:'Knives Out',year:2019,genre:'Mystery',cast:'Daniel Craig, Ana de Armas',rating:7.8,description:'A detective investigates the death of a novelist whose relatives all have something to hide.',clues:'benoit blanc mansion novelist detective family'},
  {id:'puss-boots',title:'Puss in Boots: The Last Wish',year:2022,genre:'Animation',cast:'Antonio Banderas, Salma Hayek Pinault',rating:8.2,description:'A legendary cat sets out to recover his lost lives before his luck runs out.',clues:'cat wolf wishing star nine lives boots'},
  {id:'coco',title:'Coco',year:2017,genre:'Animation',cast:'Anthony Gonzalez, Gael García Bernal',rating:8.4,description:'A young musician travels to the Land of the Dead and discovers the story behind his family’s ban on music.',clues:'guitar miguel day of the dead remember me'},
  {id:'furiosa',title:'Furiosa: A Mad Max Saga',year:2024,genre:'Action',cast:'Anya Taylor-Joy, Chris Hemsworth',rating:7.5,description:'A young Furiosa is taken from her home and fights to find her way back across the wasteland.',clues:'furiosa dementus green place wasteland'},
  {id:'flow',title:'Flow',year:2024,genre:'Animation',cast:'',rating:7.8,description:'A cat joins other animals aboard a boat after a flood transforms their world.',clues:'black cat flood boat animals no dialogue'},
  {id:'poor-things',title:'Poor Things',year:2023,genre:'Fantasy',cast:'Emma Stone, Mark Ruffalo',rating:7.7,description:'Bella Baxter travels across continents as she learns about the world and claims her independence.',clues:'bella baxter scientist victorian travel'},
  {id:'past-lives',title:'Past Lives',year:2023,genre:'Drama',cast:'Greta Lee, Teo Yoo',rating:7.8,description:'Two childhood friends reconnect years after one moves away from South Korea.',clues:'korean childhood friends new york reunion'}
];

const archiveFilms = [
  ['night-living-dead','Night of the Living Dead',1968,'Horror',96,7.8,'Duane Jones, Judith O’Dea','A group of strangers barricade themselves in a farmhouse during a zombie outbreak.','zombie farmhouse ghoul undead','Night.Of.The.Living.Dead_1080p'],
  ['his-girl-friday','His Girl Friday',1940,'Comedy',92,7.8,'Cary Grant, Rosalind Russell','A newspaper editor tries to keep his star reporter from leaving by giving her one final story.','newspaper reporter editor newsroom','his_girl_friday'],
  ['charade','Charade',1963,'Mystery',113,7.7,'Audrey Hepburn, Cary Grant','A widow in Paris is pursued by strangers looking for money her husband left behind.','paris widow stolen fortune stamps','turner_video_341'],
  ['the-general','The General',1926,'Comedy',78,8,'Buster Keaton, Marion Mack','A train engineer sets out after the soldiers who have stolen his locomotive.','silent locomotive train engineer civil war','TheGeneral']
];
for(const [id,title,year,genre,runtime,rating,cast,description,clues,archiveId] of archiveFilms){
  extraMovies.push({id,title,year,genre,runtime,rating,cast,description,clues,freeProvider:{name:'Internet Archive',market:'US',url:'https://archive.org/details/'+archiveId}});
}
