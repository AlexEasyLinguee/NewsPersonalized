// Construit l'édition du jour : récupère les flux RSS, fait noter chaque article
// par une IA (importance + ton + thème), puis écrit docs/edition.json.
// L'app (docs/index.html) applique ensuite TES réglages (dosage, lieux, thèmes).

import { XMLParser } from 'fast-xml-parser';
import fs from 'node:fs/promises';

const ROOT = new URL('..', import.meta.url);
const SOURCES = JSON.parse(await fs.readFile(new URL('sources.json', ROOT), 'utf8'));

const MAX_AGE_HOURS = 30;     // on ne garde que les articles récents
const PER_SOURCE = 10;        // max d'articles lus par source
const MAX_ITEMS = 330;        // plafond total envoyé à l'IA (limites de l'offre gratuite)
const BATCH = 15;             // articles par requête IA
const PAUSE_MS = 4500;        // pause entre deux requêtes IA
// IA : Google Gemini, offre gratuite (clé dans le secret GEMINI_API_KEY du dépôt).
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
const ENDPOINT = `${GEMINI}/openai/chat/completions`;
const TOKEN = process.env.GEMINI_API_KEY;
let MODEL = process.env.MODEL || '';

export const CATEGORIES = ['inventions', 'sante', 'ia', 'espace', 'ecologie', 'animaux', 'reportages', 'sourires', 'sport', 'culture', 'tech', 'economie', 'monde', 'aviation', 'autre'];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const arr = (v) => (v == null ? [] : Array.isArray(v) ? v : [v]);

function txt(v) {
  if (v == null) return '';
  if (typeof v === 'string' || typeof v === 'number') return String(v);
  if (Array.isArray(v)) return txt(v[0]);
  if (typeof v === 'object') return txt(v['#text'] ?? '');
  return '';
}

function strip(html) {
  return html
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;|&rsquo;|&lsquo;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function findImage(it) {
  for (const k of ['media:content', 'media:thumbnail', 'enclosure']) {
    for (const m of arr(it[k])) {
      const u = m?.['@_url'];
      const t = m?.['@_type'] || '';
      if (u && (!t || t.startsWith('image'))) return u;
    }
  }
  for (const g of arr(it['media:group'])) {
    for (const m of arr(g?.['media:content'])) if (m?.['@_url']) return m['@_url'];
  }
  const html = txt(it['content:encoded']) + txt(it.description) + txt(it.content) + txt(it.summary);
  const m = html.replace(/&lt;/g, '<').replace(/&quot;/g, '"').match(/<img[^>]+src=["']([^"']+)["']/i);
  return m ? m[1] : null;
}

function linkOf(it) {
  const l = it.link;
  if (typeof l === 'string') return l;
  for (const x of arr(l)) {
    if (typeof x === 'string') return x;
    if (x?.['@_href'] && (!x['@_rel'] || x['@_rel'] === 'alternate')) return x['@_href'];
  }
  return txt(it.guid);
}

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text' });
// Certains flux (The Guardian) dépassent la limite d'entités du parseur : on les lit sans décodage.
const rawParser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', textNodeName: '#text', processEntities: false });

export function parseFeed(xml, src) {
  let doc;
  try { doc = parser.parse(xml); } catch { doc = rawParser.parse(xml); }
  const raw = arr(doc?.rss?.channel?.item).concat(arr(doc?.feed?.entry), arr(doc?.['rdf:RDF']?.item));
  const now = Date.now();
  const out = [];
  for (const it of raw) {
    const title = strip(txt(it.title));
    const url = linkOf(it);
    if (!title || !url) continue;
    const dateStr = txt(it.pubDate) || txt(it.published) || txt(it.updated) || txt(it['dc:date']);
    const published = dateStr ? new Date(dateStr) : null;
    if (published && !isNaN(published) && now - published.getTime() > MAX_AGE_HOURS * 3600e3) continue;
    const desc = strip(txt(it.description) || txt(it.summary) || txt(it['content:encoded']) || txt(it.content)).slice(0, 300);
    out.push({
      title,
      desc,
      url,
      image: findImage(it),
      published: published && !isNaN(published) ? published.toISOString() : null,
      source: src.name,
    });
    if (out.length >= PER_SOURCE) break;
  }
  return out;
}

async function fetchSource(src) {
  if (process.env.FIXTURE_DIR) {
    const file = new URL(`${process.env.FIXTURE_DIR}/${encodeURIComponent(src.name)}.xml`, 'file://');
    try { return parseFeed(await fs.readFile(file, 'utf8'), src); } catch { return []; }
  }
  try {
    const res = await fetch(src.url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36', Accept: 'application/rss+xml, application/xml, text/xml, */*' },
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = parseFeed(await res.text(), src);
    console.log(`✓ ${src.name}: ${items.length}`);
    return items;
  } catch (e) {
    console.log(`✗ ${src.name}: ${e.message}`);
    return [];
  }
}

const SYSTEM = `Tu tries l'actualité pour une app d'infos qui met en avant les bonnes nouvelles sans cacher l'essentiel.
Juge chaque article pour un lecteur citoyen du monde : sa pertinence et sa portée comptent, pas le pays ni le média d'origine. Une avancée majeure rapportée par un journal indien, africain ou sud-américain vaut autant que si elle venait d'un grand média européen ou américain ; ne privilégie pas l'Europe ni les États-Unis.
Pour chaque article reçu, renvoie un objet avec :
- "id" : l'id reçu
- "importance" : entier 0-10. 10 = événement historique mondial. 8-9 = info mondiale majeure que tout le monde devrait connaître (catastrophe naturelle de grande ampleur, crash d'avion de ligne, escalade d'une guerre, élection majeure, découverte scientifique majeure). 5-7 = info significative à l'échelle d'un pays ou d'une région. 0-4 = info mineure, locale, anecdotique. 0 = publicité, bon plan, contenu promotionnel.
- "tone" : "positive" (progrès, découverte, solution, invention utile, réussite écologique, histoire humaine qui fait du bien, belle nature), "neutral" (information factuelle sans charge négative, ex. un lancement de fusée, une annonce d'IA), ou "negative" (drame, conflit, crise, catastrophe, polémique).
- "category" : un seul parmi ${CATEGORIES.join(', ')}. inventions = inventions et innovations qui améliorent le monde ; sante = santé et médecine ; ia = intelligence artificielle ; espace = spatial, astronomie, SpaceX/Starship ; ecologie = climat, énergie, environnement ; animaux = animaux et nature ; reportages = beaux reportages, culture, voyages ; sourires = histoires humaines touchantes ; sport = sport ; culture = cinéma, musique, arts, livres, gastronomie ; tech = technologie hors IA ; economie = économie, entreprises, finance ; monde = politique et géopolitique internationale ; aviation = aviation et transport aérien ; autre = le reste.
- "fiable" : false si l'article ne vient pas d'une rédaction sérieuse (blog, site partisan ou complotiste, presse à scandale, contenu sponsorisé, simple communiqué de presse, agrégateur douteux), sinon true. Le nom du média est indiqué dans "source" ou à la fin du titre.
- "fait_divers" : true pour les faits divers (crime local, petit accident, people et ragots, faits isolés sans portée générale), sinon false. Le sport n'est pas un fait divers.
- "places" : liste des pays, régions ou villes principalement concernés, en français (ex. ["Bali", "Indonésie"]). Liste vide si aucun.
- "tags" : 4 à 8 mots-clés en minuscules qui décrivent précisément le sujet (personnes, entreprises, activités, objets, lieux), en français et, pour les termes courants, aussi en anglais (ex. ["surf", "océan", "portugal", "nazaré", "big wave"]).
- "title_fr" : titre clair et factuel en français, sans sensationnalisme, 90 caractères max.
- "summary_fr" : résumé en français en une ou deux phrases (220 caractères max), qui dit pourquoi c'est intéressant ou important. N'invente aucun fait absent de l'article.
- "lang" : la langue de l'article d'origine, code ISO à deux lettres (ex. "fr", "en", "es", "de", "id").
- "title_en" et "summary_en" : les mêmes titre et résumé, en anglais naturel.
- "radio_fr" : la même info racontée à l'oral par un présentateur de radio chaleureux et posé, en 2 ou 3 phrases (350 caractères max), avec une courte accroche qui situe le sujet (ex. « Direction le Pacifique, avec une très bonne nouvelle pour les océans. »). Phrases simples, faciles à suivre à l'oreille : pas de parenthèses, d'abréviations, de liens ni de listes ; écris les sigles comme ils se prononcent si besoin. N'invente aucun fait.
- "radio_en" : le même texte radio, en anglais naturel.
Réponds uniquement en JSON : {"items": [ ... ]}.`;

// Modèles de secours, du préféré au moins préféré : si l'un est surchargé, on passe au suivant.
let MODELS = [];
const BUDGET_MS = Number(process.env.AI_BUDGET_MIN || 40) * 60e3; // au-delà, on publie ce qu'on a
const T0 = Date.now();
const overBudget = () => Date.now() - T0 > BUDGET_MS;

// Choisit automatiquement les meilleurs modèles gratuits disponibles (Flash-Lite, puis Flash, puis les versions d'avant).
async function pickModel() {
  if (MODEL || process.env.MOCK_AI) return;
  const res = await fetch(`${GEMINI}/models?pageSize=200`, { headers: { 'x-goog-api-key': TOKEN } });
  if (!res.ok) throw new Error(`Clé Gemini refusée (HTTP ${res.status}) : ${(await res.text()).slice(0, 200)}`);
  const names = ((await res.json()).models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => m.name.replace('models/', ''))
    .filter((n) => /^gemini-[\d.]+-flash(-lite)?$/.test(n));
  const ver = (n) => parseFloat(n.split('-')[1]);
  const lite = names.filter((n) => n.endsWith('-lite')).sort((a, b) => ver(b) - ver(a));
  const flash = names.filter((n) => !n.endsWith('-lite')).sort((a, b) => ver(b) - ver(a));
  MODELS = [lite[0], flash[0], lite[1], flash[1]].filter(Boolean);
  MODEL = MODELS[0];
  if (!MODEL) throw new Error('Aucun modèle Gemini Flash disponible pour cette clé.');
}

// Note un lot en essayant les modèles l'un après l'autre. Le premier qui répond devient le préféré.
async function scoreBatch(batch) {
  if (process.env.MOCK_AI) return mockScore(batch);
  const order = MODELS.length ? MODELS : [MODEL];
  let last;
  for (const model of order) {
    try {
      const res = await callModel(batch, model);
      if (model !== MODELS[0] && MODELS.length) {
        console.log(`  → ${model} prend le relais`);
        MODELS = [model, ...MODELS.filter((m) => m !== model)];
      }
      used.add(model);
      return res;
    } catch (e) { last = e; }
  }
  throw last || new Error('IA indisponible');
}
const used = new Set();

async function callModel(batch, model = MODEL) {
  if (process.env.MOCK_AI) return mockScore(batch);
  const body = {
    model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: JSON.stringify(batch.map((b) => ({ id: b.id, source: b.source, title: b.title, desc: b.desc }))) },
    ],
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(90000),
    });
    if (res.status === 429 || res.status >= 500) {
      if (attempt === 3) break; // ce modèle est saturé : on essaiera le suivant
      const wait = Math.min(60, Number(res.headers.get('retry-after')) || 10 * attempt);
      console.log(`  ${model} occupé (${res.status}), nouvel essai dans ${wait}s`);
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new Error(`IA HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const raw = await res.text();
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error(`Réponse IA illisible : ${raw.slice(0, 200)}`); }
    const content = data.choices?.[0]?.message?.content || '{}';
    const json = JSON.parse(content.replace(/^```(json)?|```$/g, '').trim());
    return arr(json.items);
  }
  throw new Error(`${model} indisponible`);
}

// Notation factice, uniquement pour tester l'app sans IA (MOCK_AI=1).
function mockScore(batch) {
  return batch.map((b, i) => ({
    id: b.id,
    importance: (b.id * 7) % 11,
    tone: ['positive', 'positive', 'neutral', 'negative'][b.id % 4],
    category: CATEGORIES[b.id % CATEGORIES.length],
    fait_divers: b.id % 9 === 0,
    places: b.id % 5 === 0 ? ['Bali', 'Indonésie'] : [],
    tags: b.id % 3 === 0 ? ['surf', 'océan'] : ['guitare', 'musique'],
    title_fr: b.title,
    summary_fr: b.desc.slice(0, 200),
    radio_fr: `À la une. ${b.title}. ${b.desc.slice(0, 120)}`,
    radio_en: `Top story. ${b.title}.`,
    title_en: `EN ${b.title}`,
    summary_en: `EN ${b.desc.slice(0, 180)}`,
  }));
}

// Résumé d'origine : vide s'il ne fait que répéter le titre (cas de Google News),
// sinon coupé proprement en fin de phrase ou de mot.
function cleanSummary(title, desc) {
  const n = (x) => x.toLowerCase().replace(/[^a-z0-9à-ÿ]+/g, ' ').trim();
  if (!desc || n(desc).startsWith(n(title).slice(0, 40))) return '';
  if (desc.length <= 280) return desc;
  const cut = desc.slice(0, 280);
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > 120 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
}

function clean(r, src) {
  const imp = Math.max(0, Math.min(10, Math.round(Number(r.importance) || 0)));
  const tone = ['positive', 'neutral', 'negative'].includes(r.tone) ? r.tone : 'neutral';
  const category = CATEGORIES.includes(r.category) ? r.category : 'autre';
  return {
    id: src.id,
    title: String(r.title_fr || src.title).slice(0, 140),
    summary: String(r.summary_fr || src.desc).slice(0, 300),
    title_en: r.title_en ? String(r.title_en).slice(0, 140) : undefined,
    orig_title: src.title.slice(0, 160),
    orig_summary: cleanSummary(src.title, src.desc),
    summary_en: r.summary_en ? String(r.summary_en).slice(0, 300) : undefined,
    radio: r.radio_fr ? String(r.radio_fr).slice(0, 450) : undefined,
    radio_en: r.radio_en ? String(r.radio_en).slice(0, 450) : undefined,
    url: src.url,
    search: src.search || undefined,
    local: src.local || undefined,
    image: src.image,
    source: src.source,
    published: src.published,
    importance: imp,
    tone,
    category,
    fait_divers: Boolean(r.fait_divers),
    fiable: r.fiable !== false,
    orig_lang: /^[a-z]{2}$/.test(String(r.lang || '')) ? String(r.lang) : undefined,
    places: arr(r.places).map(String).slice(0, 6),
    tags: arr(r.tags).map((t) => String(t).toLowerCase()).slice(0, 10),
  };
}

async function collect() {
  // Sujets ajoutés à la main par les utilisateurs : une recherche d'actualités chacun.
  const extra = [];
  const local = [];
  try {
    const res = await fetch('https://clair-profil.alexis-lecussan.workers.dev/topics', { signal: AbortSignal.timeout(10000) });
    const { topics = [], cities = [] } = await res.json();
    for (const q of topics.slice(0, 40)) {
      extra.push({ name: `Recherche – ${q}`, url: `https://news.google.com/rss/search?q=${encodeURIComponent(q)}+when:3d&hl=en-US&gl=US&ceid=US:en` });
    }
    // Villes où se trouvent des lecteurs en voyage (déclarées par l'app, gardées 3 jours) : actus locales.
    for (const c of cities.slice(0, 12)) {
      if (c?.key && /^https:\/\/news\.google\.com\//.test(c.url || '')) local.push({ name: `Local – ${c.label}`, url: c.url, local: c.key });
    }
    console.log(`${extra.length} sujets suivis et ${local.length} ville(s) ajoutés aux sources`);
  } catch (e) { console.log(`Sujets suivis indisponibles : ${e.message}`); }
  // Les articles des recherches personnelles sont marqués « search » : l'app ne les montre
  // qu'aux personnes qui suivent ce sujet, jamais à tout le monde. Ceux des villes sont marqués « local ».
  const lists = await Promise.all([
    ...SOURCES.map(fetchSource),
    ...extra.map((e) => fetchSource(e).then((l) => l.map((x) => ({ ...x, search: true })))),
    ...local.map((c) => fetchSource(c).then((l) => l.map((x) => ({ ...x, local: c.local })))),
  ]);
  // On alterne les sources pour qu'aucune ne monopolise le plafond.
  const merged = [];
  for (let i = 0; i < PER_SOURCE; i++) for (const l of lists) if (l[i]) merged.push(l[i]);
  return merged;
}
const titleKey = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 50);

// Note une liste d'articles par lots, avec reprise des lots ratés. Renvoie [articles notés, lots en échec].
async function scoreAll(items) {
  const byId = new Map(items.map((i) => [i.id, i]));
  const scored = [];
  const batches = [];
  for (let i = 0; i < items.length; i += BATCH) batches.push({ n: i / BATCH + 1, items: items.slice(i, i + BATCH) });
  // Deux passages : les lots ratés au premier (IA surchargée) sont repris à la fin, après une pause.
  let todo = batches;
  for (let pass = 1; pass <= 2 && todo.length; pass++) {
    if (pass === 2) { console.log(`\nReprise de ${todo.length} lot(s) en échec dans 60 s…`); await sleep(60000); }
    const failed = [];
    for (const b of todo) {
      if (overBudget()) { failed.push(b); continue; }
      try {
        const results = await scoreBatch(b.items);
        for (const r of results) {
          const src = byId.get(Number(r.id));
          if (src) scored.push(clean(r, src));
        }
        console.log(`  lot ${b.n}: ${results.length} notés`);
      } catch (e) {
        failed.push(b);
        console.log(`  lot ${b.n} ${pass === 1 ? 'reporté' : 'ignoré'} : ${e.message}`);
      }
      if (!process.env.MOCK_AI) await sleep(PAUSE_MS);
    }
    todo = failed;
    if (overBudget() && todo.length) { console.log(`Temps maximum atteint : ${todo.length} lot(s) laissés de côté.`); break; }
  }
  return [scored, todo.length];
}

async function main() {
  if (!TOKEN && !process.env.MOCK_AI) throw new Error('Secret GEMINI_API_KEY manquant : ajoute ta clé Gemini dans Settings › Secrets and variables › Actions.');
  await pickModel();
  if (process.env.FLASH) return flash();
  const merged = await collect();

  // 3 éditions par jour (Asie, Europe, Amérique) : on reprend les notes de l'édition précédente
  // pour les articles déjà vus, et l'IA ne note que les nouveaux.
  let prev = null;
  try { prev = JSON.parse(await fs.readFile(new URL('docs/edition.json', ROOT), 'utf8')); } catch { /* première édition */ }
  const prevByUrl = new Map((prev?.items || []).map((i) => [i.url, i]));
  const prevOut = new Set(prev?.scored_out || []); // notés mais écartés (note 0 ou source douteuse)

  const byKey = new Map();
  const items = [];
  for (const it of merged) {
    const key = titleKey(it.title);
    const dup = byKey.get(key) || byKey.get(it.url);
    if (dup) {
      // Article aussi publié par une source habituelle : il reste dans l'édition commune (pas « local »).
      if (dup.local && !it.local) delete dup.local;
      continue;
    }
    if (items.length >= MAX_ITEMS) continue;
    const x = { ...it, id: items.length + 1 };
    byKey.set(key, x); byKey.set(it.url, x);
    items.push(x);
  }
  if (!items.length) throw new Error('Aucun article récupéré.');
  const reused = [];
  const toScore = [];
  for (const it of items) {
    const old = prevByUrl.get(it.url);
    if (old) reused.push({ ...old, id: it.id, search: it.search || undefined, local: it.local || undefined, image: it.image || old.image, published: it.published || old.published });
    else if (!prevOut.has(it.url)) toScore.push(it);
  }
  console.log(`\n${items.length} articles : ${reused.length} déjà notés, ${toScore.length} à noter avec ${MODEL}`);

  const [scored, failures] = toScore.length ? await scoreAll(toScore) : [[], 0];
  const all = [...reused, ...scored];
  if (!all.length) throw new Error(`Aucun article noté (${failures} lots en échec).`);

  const kept = all.filter((s) => s.importance > 0 && s.fiable !== false).sort((a, b) => b.importance - a.importance);
  const live = new Set(items.map((i) => i.url));
  const out = [...new Set([...scored.filter((s) => !(s.importance > 0 && s.fiable !== false)).map((s) => s.url), ...[...prevOut].filter((u) => live.has(u))])].slice(-800);
  const edition = { generated_at: new Date().toISOString(), model: [...used].join(', ') || MODEL, count: kept.length, items: kept, scored_out: out };
  await fs.mkdir(new URL('docs/', ROOT), { recursive: true });
  await fs.writeFile(new URL('docs/edition.json', ROOT), JSON.stringify(edition));
  await fs.rm(new URL('docs/flash.json', ROOT), { force: true }); // les flashs repartent de cette édition
  console.log(`\nÉdition écrite : ${kept.length} articles (${scored.length} nouveaux, ${failures} lots en échec).`);
}

// ---------- Flashs : les infos importantes parues depuis l'édition du matin ----------
// Lit docs/edition.json et docs/flash.json (ceux en ligne), note seulement les articles nouveaux,
// et garde ceux qui comptent vraiment : l'app montre les 9+ à tout le monde, et les 7+ des sujets ★ de chacun.
const FLASH_MIN = 7;
const FLASH_MAX_NEW = 90;
async function flash() {
  const read = async (f) => { try { return JSON.parse(await fs.readFile(new URL(`docs/${f}`, ROOT), 'utf8')); } catch { return null; } };
  const edition = await read('edition.json');
  if (!edition?.generated_at) { console.log("Pas d'édition en ligne : pas de flash."); return output(false); }
  const since = edition.generated_at;
  const prev = await read('flash.json');
  const same = prev?.since === since;
  const checked = new Set(same ? prev.checked || [] : []);
  const kept = same ? prev.items || [] : [];
  const known = new Set();
  for (const i of edition.items || []) { known.add(i.url); known.add(titleKey(i.orig_title || i.title)); known.add(titleKey(i.title_en)); }
  const { sameStory, dedupe } = await import(new URL('docs/select.js', ROOT));
  const cutoff = Date.parse(since) - 3600e3; // une heure de marge : certains flux datent leurs articles en avance

  const merged = await collect();
  const items = [];
  const seen = new Set();
  for (const it of merged) {
    const key = titleKey(it.title);
    if (!it.published || Date.parse(it.published) < cutoff) continue;
    if (known.has(it.url) || known.has(key) || checked.has(it.url) || seen.has(key) || seen.has(it.url)) continue;
    seen.add(key); seen.add(it.url);
    items.push({ ...it, id: items.length + 1 });
    if (items.length >= FLASH_MAX_NEW) break;
  }
  console.log(`\n${items.length} article(s) nouveau(x) depuis l'édition du ${since}`);
  if (!items.length) return output(false);

  const [scored] = await scoreAll(items);
  for (const it of items) checked.add(it.url);
  const fresh = dedupe(scored
    .filter((x) => x.importance >= FLASH_MIN && x.fiable !== false && !x.fait_divers))
    .filter((x) => !(edition.items || []).some((e) => sameStory(e, x)))
    .filter((x) => !kept.some((k) => sameStory(k, x)))
    .map((x) => ({ ...x, flash_at: new Date().toISOString() }));
  for (const x of fresh) console.log(`  ⚡ ${x.importance}/10 ${x.title}`);
  const all = [...kept, ...fresh].sort((a, b) => b.importance - a.importance).slice(0, 30);
  const out = { since, generated_at: new Date().toISOString(), count: all.length, checked: [...checked].slice(-600), items: all };
  await fs.writeFile(new URL('docs/flash.json', ROOT), JSON.stringify(out));
  console.log(`Flash écrit : ${fresh.length} nouveau(x), ${all.length} au total.`);
  return output(true);
}
// Indique au workflow s'il faut republier le site.
async function output(changed) {
  if (process.env.GITHUB_OUTPUT) await fs.appendFile(process.env.GITHUB_OUTPUT, `changed=${changed}\n`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
