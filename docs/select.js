// Logique de sélection : applique le profil et les réglages à l'édition du jour.
// Fichier sans dépendance, utilisé par l'app (et testable avec Node).

export const THEMES = [
  { id: 'inventions', fr: 'Inventions qui changent le monde', en: 'World-changing inventions' },
  { id: 'sante', fr: 'Santé et médecine', en: 'Health and medicine' },
  { id: 'ia', fr: 'Intelligence artificielle', en: 'Artificial intelligence' },
  { id: 'espace', fr: 'Espace et Starship', en: 'Space and Starship' },
  { id: 'ecologie', fr: 'Écologie et climat', en: 'Ecology and climate' },
  { id: 'animaux', fr: 'Animaux et nature', en: 'Animals and nature' },
  { id: 'reportages', fr: 'Beaux reportages', en: 'Beautiful stories' },
  { id: 'sourires', fr: 'Histoires qui font sourire', en: 'Feel-good stories' },
  { id: 'sport', fr: 'Sport', en: 'Sport' },
  { id: 'culture', fr: 'Culture, arts et gastronomie', en: 'Culture, arts and food' },
  { id: 'tech', fr: 'Technologie', en: 'Technology' },
  { id: 'economie', fr: 'Économie et entreprises', en: 'Business and economy' },
  { id: 'autre', fr: 'Autres bonnes nouvelles', en: 'Other good news' },
];

export const CATEGORY_LABELS = {
  inventions: { fr: 'Inventions qui changent le monde', en: 'World-changing inventions' },
  sante: { fr: 'Santé', en: 'Health' },
  ia: { fr: 'Intelligence artificielle', en: 'Artificial intelligence' },
  espace: { fr: 'Espace', en: 'Space' },
  ecologie: { fr: 'Écologie', en: 'Ecology' },
  animaux: { fr: 'Animaux et nature', en: 'Animals and nature' },
  reportages: { fr: 'Reportage', en: 'Story' },
  sourires: { fr: 'Histoire qui fait sourire', en: 'Feel-good story' },
  sport: { fr: 'Sport', en: 'Sport' },
  culture: { fr: 'Culture', en: 'Culture' },
  tech: { fr: 'Technologie', en: 'Technology' },
  economie: { fr: 'Économie', en: 'Business' },
  monde: { fr: 'Monde', en: 'World' },
  aviation: { fr: 'Aviation', en: 'Aviation' },
  autre: { fr: 'Actualité', en: 'News' },
};

export const LEVELS = [
  { id: 'min', fr: { label: 'Minimum', desc: 'Uniquement les événements mondiaux majeurs, ceux que tout le monde doit connaître.' },
    en: { label: 'Minimum', desc: 'Only major world events, the ones everyone should know about.' } },
  { id: 'eq', fr: { label: 'Équilibré', desc: 'Les événements majeurs, plus ce qui touche tes lieux et sujets suivis. Le reste est filtré.' },
    en: { label: 'Balanced', desc: 'Major events, plus anything touching the places and topics you follow. The rest is filtered out.' } },
  { id: 'full', fr: { label: 'Complet', desc: 'Toute l\u2019actualité importante, bonne ou mauvaise, toujours sans faits divers.' },
    en: { label: 'Full', desc: 'All the important news, good or bad, still without minor incidents and gossip.' } },
];

// Réglages neutres d'un nouveau profil (le texte « Parle-moi de toi » les remplit).
export const DEFAULT_SETTINGS = {
  level: 'eq',
  places: [],
  topics: ['monde'],
  themes: THEMES.map((t) => t.id),
  count: 20,
  interests: [],      // [{label, keywords[]}]
  keep_informed: [],  // [{label, keywords[]}] : à savoir même si c'est grave
  avoid: [],          // [{label, keywords[]}] : à ne plus voir
  resume: '',
  profileText: '',
  lang: 'fr',
  articleLang: 'translated', // 'translated' = dans la langue de l'app, 'original' = version d'origine
  sound: true,
  audioFull: true,  // écouter l'article complet quand on a du réseau
  haptics: true,
  localNews: true,  // actus locales quand tu voyages
  eveningOn: false, // rappel du soir : désactivé par défaut
  eveningHour: 20,
};

// Catégories qui méritent leur place dans le fil même quand le ton est neutre
// (ex. un lancement de Starship, une annonce sur l'IA).
const NEUTRAL_OK = ['inventions', 'sante', 'ia', 'espace', 'ecologie', 'animaux', 'reportages', 'culture', 'tech', 'sport'];

export const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();
const words = (s) => ` ${norm(s).replace(/[^a-z0-9]+/g, ' ').trim()} `;

const textCache = new WeakMap();
function textOf(item) {
  if (!textCache.has(item)) textCache.set(item, words([...(item.tags || []), item.title, item.summary, item.title_en, item.summary_en, item.orig_title].join(' ')));
  return textCache.get(item);
}

// Groupes (intérêts, à suivre, à éviter) dont un mot-clé apparaît dans l'article.
// Par défaut, un mot-clé seul et court ne suffit pas (« piste » dans « sur la piste de Surcouf » n'est pas du ski) :
// il faut le nom du sujet, un mot-clé dans les thèmes de l'article choisis par l'IA, une expression de
// plusieurs mots, un mot-clé long et précis (8 lettres ou plus), ou deux mots-clés différents.
// loose = un seul mot-clé suffit (pour « à éviter » : mieux vaut écarter un article de trop).
export function matchGroups(item, groups, loose = false) {
  const t = textOf(item);
  const tags = words((item.tags || []).join(' '));
  return (groups || []).filter((g) => {
    const kws = (g.keywords || []).map(words).filter((k) => k.trim());
    if (loose) return kws.some((k) => t.includes(k));
    const label = words(g.label);
    if (label.trim() && t.includes(label)) return true;
    let n = 0;
    for (const k of kws) {
      if (!t.includes(k)) continue;
      const w = k.trim();
      if (tags.includes(k) || w.includes(' ') || w.length >= 8) return true;
      if (++n >= 2) return true;
    }
    return false;
  });
}

// --- Doublons : la même histoire racontée par plusieurs médias ---
const STOP = new Set(('les des une pour par sur dans avec aux est sont qui que ses son leur plus apres avant entre lors face sans sous vers chez cette ces mais elle ils nous vous tout tous toute pas comme encore deja '
  + 'the and for with from that this into over after amid says said new will has have are was its their about than').split(' '));
const sigCache = new WeakMap();
// Mots significatifs d'un titre, avec une racine simple (« approves » = « approve », « stabilization » = « stabilisation »).
function wordSet(text, extra) {
  return new Set(words([text, ...extra].join(' ')).trim().split(' ')
    .filter((w) => w.length >= 3 && !STOP.has(w))
    .map((w) => (w.length > 4 ? w.replace(/iz/g, 'is').replace(/(es|s|e)$/, '') : w)));
}
// Une signature par version du titre (français, anglais, langue d'origine) : deux articles sur la même
// histoire se ressemblent souvent plus dans la langue d'origine que dans leurs traductions.
function signature(item) {
  if (!sigCache.has(item)) {
    const extra = [...(item.tags || []), ...(item.places || [])];
    sigCache.set(item, [item.title, item.title_en, item.orig_title].map((t) => (t ? wordSet(t, extra) : null)));
  }
  return sigCache.get(item);
}
const close = (A, B) => {
  let shared = 0;
  for (const w of A) if (B.has(w)) shared++;
  return shared >= 3 && shared / Math.min(A.size, B.size) >= 0.45;
};
export function sameStory(a, b) {
  const A = signature(a), B = signature(b);
  return A.some((x, k) => x && B[k] && close(x, B[k]));
}
// Garde une seule version de chaque histoire : la plus importante, de préférence avec photo.
export function dedupe(items) {
  const sorted = [...items].sort((a, b) => b.importance - a.importance || (b.image ? 1 : 0) - (a.image ? 1 : 0));
  const kept = [];
  for (const i of sorted) if (!kept.some((k) => sameStory(k, i))) kept.push(i);
  return kept;
}

export function themeOf(category) {
  return THEMES.some((t) => t.id === category) ? category : 'autre';
}

function placeMatch(item, s) {
  for (const p of item.places || []) {
    const f = (s.places || []).find((x) => norm(p).includes(norm(x)) || norm(x).includes(norm(p)));
    if (f) return f;
  }
  // Le lieu peut aussi n'apparaître que dans les mots-clés ou le titre.
  return (s.places || []).find((x) => textOf(item).includes(words(x))) || null;
}

// Pourquoi une info grave passe le filtre : {kind: 'place'|'keep'|'topic', name}, ou null.
export function followedReason(item, s) {
  const place = placeMatch(item, s);
  if (place) return { kind: 'place', name: place };
  const keep = matchGroups(item, s.keep_informed)[0];
  if (keep) return { kind: 'keep', name: keep.label };
  if ((s.topics || []).includes(item.category)) return { kind: 'topic', name: item.category };
  return null;
}

// Sujets prioritaires : ceux marqués d'une étoile parmi « Ce que tu aimes » et « À savoir même si c'est grave ».
export const priorityGroups = (s) => [...(s.interests || []), ...(s.keep_informed || [])].filter((g) => g.priority);
export const MAX_PRIORITY = 5;
const TOPIC_CAP = 3; // cartes au plus par sujet suivi dans le fil
const PRIO_CAP = 4;  // cartes ★ au plus en tout

export function select(edition, s) {
  const avoided = (i) => i.importance < 9 && matchGroups(i, s.avoid, true).length > 0;
  const prios = priorityGroups(s);
  // Articles venus de la recherche d'un sujet ajouté par quelqu'un : seulement pour ceux qui le suivent.
  const mine = [...(s.interests || []), ...(s.keep_informed || [])];
  // Articles trouvés seulement par la recherche d'une ville (lecteurs en voyage) : jamais dans le fil commun,
  // ils ne s'affichent que dans « 📍 À … » pour ceux qui sont dans cette ville.
  const forMe = (i) => !i.local && (!i.search || matchGroups(i, mine, true).length > 0);
  const items = dedupe((edition.items || []).filter((i) => !i.fait_divers && !avoided(i) && forMe(i)));
  const threshold = s.level === 'full' ? 6 : 8;

  // 1. L'essentiel : infos graves ou neutres, seulement si elles comptent vraiment.
  const serious = items.filter((i) => {
    if (i.tone === 'positive') return false;
    if (i.importance >= threshold) return true;
    return s.level !== 'min' && i.importance >= 5 && followedReason(i, s) !== null;
  });
  const essentiel = serious.sort((a, b) => b.importance - a.importance).slice(0, s.level === 'full' ? 7 : 4);
  const topGood = items.filter((i) => i.tone === 'positive' && i.importance >= 6).sort((a, b) => b.importance - a.importance)[0];
  if (topGood) essentiel.push(topGood);
  const used = new Set(essentiel.map((i) => i.id));

  // 2. Le fil : bonnes nouvelles et infos neutres utiles, dans tes thèmes ou tes centres d'intérêt.
  // 2 bis. Sujets prioritaires : toujours en tête du fil, même quand la nouvelle est neutre ou mauvaise.
  // Au plus 3 cartes par sujet suivi dans tout le fil, et 4 cartes ★ en tout, réparties (1re, 4e, 7e, 10e place).
  const followed = [...(s.interests || []), ...(s.keep_informed || [])];
  const perTopic = new Map();
  const full = (labels) => labels.some((l) => (perTopic.get(l) || 0) >= TOPIC_CAP);
  const take = (labels) => labels.forEach((l) => perTopic.set(l, (perTopic.get(l) || 0) + 1));
  const top = [];
  for (const i of items) {
    if (used.has(i.id) || i.importance < 2) continue;
    const p = matchGroups(i, prios)[0];
    if (p) top.push({ ...i, why: p.label, prio: true, score: i.importance, labels: matchGroups(i, followed).map((g) => g.label) });
  }
  top.sort((a, b) => b.score - a.score);
  const prioFil = [];
  for (const i of top) {
    if (prioFil.length >= PRIO_CAP || full(i.labels)) continue;
    prioFil.push(i);
    take(i.labels);
    used.add(i.id);
  }

  const pool = [];
  for (const i of items) {
    if (used.has(i.id) || i.tone === 'negative') continue;
    const loves = matchGroups(i, [...(s.interests || []), ...(s.keep_informed || [])]); // sujets suivis : remontent aussi dans le fil
    const inTheme = s.themes.includes(themeOf(i.category));
    const toneOk = i.tone === 'positive' || (i.tone === 'neutral' && (loves.length ? i.importance >= 3 : NEUTRAL_OK.includes(i.category) && i.importance >= 4));
    if (!toneOk || (!inTheme && !loves.length)) continue;
    pool.push({
      ...i,
      score: i.importance + 4 * Math.min(2, loves.length),
      why: loves.length ? loves[0].label : '',
      labels: loves.map((g) => g.label),
      group: loves.length ? `i:${loves[0].label}` : `t:${themeOf(i.category)}`,
    });
  }
  pool.sort((a, b) => b.score - a.score);

  // On alterne les sujets pour éviter dix cartes d'affilée sur le même thème.
  const groups = new Map();
  for (const i of pool) {
    if (!groups.has(i.group)) groups.set(i.group, []);
    groups.get(i.group).push(i);
  }
  const rest = [];
  const target = s.count - prioFil.length;
  while (rest.length < target && [...groups.values()].some((g) => g.length)) {
    for (const g of groups.values()) {
      if (!g.length || rest.length >= target) continue;
      const i = g.shift();
      if (full(i.labels)) continue;
      take(i.labels);
      rest.push(i);
    }
  }
  const fil = [];
  prioFil.forEach((p, k) => { fil.push(p, ...rest.splice(0, k === prioFil.length - 1 ? 0 : 2)); });
  fil.push(...rest);
  return { essentiel, fil };
}
