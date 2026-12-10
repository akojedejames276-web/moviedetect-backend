const stop = new Set(['a','an','the','is','in','of','to','and','or','i','un','une','le','la','et','el','los','y']);
const normalize = value => value.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
const translateClues = value => value.replace(/pilule rouge|pastilla roja/g,'red pill').replace(/pilule bleue|pastilla azul/g,'blue pill')
  .replace(/trou noir|agujero negro/g,'black hole').replace(/vers des sables|gusanos de arena/g,'sandworms');
export function matchCatalog(clue,titles) {
  const query = translateClues(normalize(clue));
  const words = [...new Set(query.split(' ').filter(word => word.length > 2 && !stop.has(word)))];
  return titles.map(title => {
    const name = normalize(title.title);
    const clues = normalize(title.clues || '');
    const corpus = new Set(normalize([title.title,title.description,title.cast,title.genre,title.year].join(' ')).split(' '));
    const keywords = new Set(clues.split(' '));
    const matched = words.filter(word => corpus.has(word) || keywords.has(word));
    const score = (query === name ? 100 : query.includes(name) ? 40 : 0) + matched.reduce((total,word) => total + (keywords.has(word) ? 4 : 2),0);
    return { ...title, matched, score };
  }).filter(result => result.score > 0).sort((a,b) => b.score - a.score).slice(0,5);
}
