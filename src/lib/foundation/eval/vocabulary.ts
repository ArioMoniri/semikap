/**
 * Object vocabularies for hallucination metrics (CHAIR, POPE).
 *
 * A vocabulary lists canonical objects, each with synonyms. Every surface form also
 * matches its plural (regular, irregular and Latin forms of the last word), so
 * "pleural effusions" counts as "pleural effusion" and "men" as "person". Text is
 * matched token by token, longest phrase first, so "hot dog" is one object and not a
 * "dog".
 *
 * Two vocabularies ship with the app:
 *  - COCO: the 80 MS-COCO categories with synonyms in the spirit of the list used by
 *    Rohrbach et al. (2018) for CHAIR;
 *  - medical: radiology findings and devices and common histopathology objects, with
 *    negation handling ("no pneumothorax" is not a mention), because reports state
 *    absent findings far more often than captions of everyday photos do.
 *
 * A custom vocabulary is a JSON file: `{ "name", "negation"?, "objects": [ "name" |
 * { "name", "synonyms"?: [] } ] }`.
 */

export interface VocabularyObject {
  /** Canonical name (lowercase). */
  name: string;
  synonyms: string[];
}

export interface ObjectVocabulary {
  name: string;
  /** Skip negated mentions ("no effusion") by default. */
  negation: boolean;
  objects: VocabularyObject[];
}

// --- tokens and plurals ------------------------------------------------------

/** Lowercase word tokens: possessive "'s" dropped, everything but letters and digits splits. */
function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['’]s\b/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((t) => t.length > 0);
}

const IRREGULAR: Record<string, string> = {
  person: 'people',
  man: 'men',
  woman: 'women',
  child: 'children',
  gentleman: 'gentlemen',
  policeman: 'policemen',
  fireman: 'firemen',
  businessman: 'businessmen',
  tooth: 'teeth',
  foot: 'feet',
  mouse: 'mice',
  goose: 'geese',
  ox: 'oxen',
  knife: 'knives',
  leaf: 'leaves',
  wolf: 'wolves',
  calf: 'calves',
  half: 'halves',
  shelf: 'shelves',
  loaf: 'loaves',
  scarf: 'scarves',
  life: 'lives',
  wife: 'wives',
  thief: 'thieves',
  cactus: 'cacti',
};

const INVARIANT = new Set(['sheep', 'fish', 'deer', 'moose', 'bison', 'aircraft', 'series', 'species', 'scissors', 'skis', 'glasses']);

function pluralsOfWord(w: string): string[] {
  const out = new Set<string>();
  if (IRREGULAR[w]) out.add(IRREGULAR[w]!);
  if (INVARIANT.has(w)) {
    out.add(w);
    return [...out];
  }
  if (/(is)$/.test(w)) out.add(w.replace(/is$/, 'es')); // diagnosis, metastasis
  if (/us$/.test(w) && w.length > 4) out.add(w.replace(/us$/, 'i')); // thrombus, bronchus, embolus (not bus)
  if (/ax$/.test(w)) out.add(w.replace(/ax$/, 'aces')); // thorax
  if (/[ei]x$/.test(w)) out.add(w.replace(/[ei]x$/, 'ices')); // cortex, appendix, apex
  if (/um$/.test(w)) out.add(w.replace(/um$/, 'a')); // atrium, septum
  if (/oma$/.test(w)) out.add(`${w}ta`); // carcinomata
  if (/a$/.test(w)) out.add(`${w}e`); // vertebrae
  if (/o$/.test(w)) out.add(`${w}es`); // potatoes
  if (/(s|x|z|ch|sh)$/.test(w)) out.add(`${w}es`);
  else if (/[^aeiou]y$/.test(w)) out.add(w.replace(/y$/, 'ies'));
  else out.add(`${w}s`);
  return [...out];
}

/** Plural forms of a word or phrase (the last word is inflected). */
export function pluralForms(phrase: string): string[] {
  const toks = tokenize(phrase);
  if (toks.length === 0) return [];
  const head = toks.slice(0, -1);
  return pluralsOfWord(toks.at(-1)!).map((p) => [...head, p].join(' '));
}

// --- parsing -----------------------------------------------------------------

function canonicalName(s: string): string {
  return tokenize(s).join(' ');
}

/** Validate a vocabulary from JSON (custom vocabularies). */
export function parseVocabulary(raw: unknown): ObjectVocabulary {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('A vocabulary is a JSON object with "name" and "objects".');
  const o = raw as Record<string, unknown>;
  const name = typeof o.name === 'string' && o.name.trim() ? o.name.trim() : 'custom';
  if (o.negation !== undefined && typeof o.negation !== 'boolean') throw new Error('"negation" must be true or false.');
  if (!Array.isArray(o.objects) || o.objects.length === 0) throw new Error('The vocabulary needs at least one object.');
  const objects: VocabularyObject[] = o.objects.map((x, i) => {
    if (typeof x === 'string') return { name: canonicalName(x), synonyms: [] };
    if (typeof x !== 'object' || x === null) throw new Error(`objects[${i}] must be a name or { "name", "synonyms" }.`);
    const e = x as Record<string, unknown>;
    if (typeof e.name !== 'string' || !canonicalName(e.name)) throw new Error(`objects[${i}] has no name.`);
    if (e.synonyms !== undefined && (!Array.isArray(e.synonyms) || e.synonyms.some((s) => typeof s !== 'string'))) {
      throw new Error(`objects[${i}].synonyms must be a list of strings.`);
    }
    return { name: canonicalName(e.name), synonyms: ((e.synonyms as string[] | undefined) ?? []).map(canonicalName).filter((s) => s) };
  });
  const v: ObjectVocabulary = { name, negation: o.negation === true, objects };
  objectMatcher(v); // reject duplicate surface forms now
  return v;
}

// --- matching ------------------------------------------------------------------

export interface ObjectMention {
  /** Canonical object. */
  object: string;
  /** The words as written (normalised tokens). */
  text: string;
  /** Token index of the first word. */
  index: number;
  /** A negation cue applies ("no effusion", "fracture is absent"). */
  negated: boolean;
}

export interface ObjectMatcher {
  vocabulary: ObjectVocabulary;
  /** Canonical object names, in vocabulary order. */
  objects: string[];
  /** Object mentions in reading order. */
  mentions(text: string): ObjectMention[];
  /** The canonical object a name (or plural, or synonym) denotes, or null. */
  canonical(name: string): string | null;
}

const PRE_NEGATION = [['no'], ['not'], ['without'], ['negative', 'for'], ['free', 'of'], ['absence', 'of'], ['no', 'evidence', 'of'], ['rule', 'out'], ['ruled', 'out']];
const POST_NEGATION = [['absent'], ['excluded'], ['ruled', 'out'], ['not', 'seen'], ['not', 'present'], ['not', 'identified'], ['not', 'visible']];
/** Words that end a negation's scope inside a sentence. */
const SCOPE_BREAK = new Set(['but', 'however', 'although', 'though', 'except', 'yet', 'whereas', 'with']);
/** Words a list of findings may hold besides the findings ("effusion, or a pneumothorax"). */
const LIST_FILLER = new Set(['and', 'or', 'nor', 'a', 'an', 'any', 'the']);
const NEG_WINDOW = 6;

interface Phrase {
  tokens: string[];
  object: string;
}

/** A sentence's tokens, with the comma-separated part each token is in. */
interface Sentence {
  toks: string[];
  part: number[];
}

function sentences(text: string): Sentence[] {
  return text
    .split(/[.;:!?\n]+/)
    .map((s) => {
      const toks: string[] = [];
      const part: number[] = [];
      s.split(',').forEach((p, k) => {
        for (const t of tokenize(p)) {
          toks.push(t);
          part.push(k);
        }
      });
      return { toks, part };
    })
    .filter((s) => s.toks.length > 0);
}

function startsWith(toks: readonly string[], at: number, cue: readonly string[]): boolean {
  return cue.every((c, k) => toks[at + k] === c);
}

/** Build a matcher; throws when two objects share a written form. */
export function objectMatcher(vocabulary: ObjectVocabulary): ObjectMatcher {
  const owner = new Map<string, string>();
  const plural = new Map<string, string>();
  for (const o of vocabulary.objects) {
    for (const form of [o.name, ...o.synonyms]) {
      const f = canonicalName(form);
      const prev = owner.get(f);
      if (prev !== undefined && prev !== o.name) throw new Error(`"${f}" is listed for both "${prev}" and "${o.name}".`);
      owner.set(f, o.name);
    }
  }
  // Generated plurals never override a written form of another object.
  for (const o of vocabulary.objects) {
    for (const form of [o.name, ...o.synonyms]) {
      for (const p of pluralForms(form)) if (!owner.has(p) && !plural.has(p)) plural.set(p, o.name);
    }
  }
  const byFirst = new Map<string, Phrase[]>();
  for (const [form, object] of [...owner, ...plural]) {
    const tokens = form.split(' ');
    const list = byFirst.get(tokens[0]!) ?? [];
    list.push({ tokens, object });
    byFirst.set(tokens[0]!, list);
  }
  for (const list of byFirst.values()) list.sort((a, b) => b.tokens.length - a.tokens.length);

  /** Object phrases in reading order, longest first at each position. */
  function phrases(toks: readonly string[]): { at: number; end: number; object: string; text: string }[] {
    const out: { at: number; end: number; object: string; text: string }[] = [];
    let i = 0;
    while (i < toks.length) {
      const hit = (byFirst.get(toks[i]!) ?? []).find((p) => startsWith(toks, i, p.tokens));
      if (!hit) {
        i++;
        continue;
      }
      out.push({ at: i, end: i + hit.tokens.length, object: hit.object, text: hit.tokens.join(' ') });
      i += hit.tokens.length;
    }
    return out;
  }

  /**
   * Whether a negation cue applies to the phrase toks[start, end). A cue reaches across
   * words within its clause: it stops at a contrast word ("but", "however", ...), at a
   * sentence or semicolon break (sentences() splits there), and at a comma that starts a
   * new clause. A comma-separated part made only of findings and list words ("effusion",
   * "or pneumothorax") continues the list, so "No fracture, effusion or pneumothorax"
   * negates all three, while "No fracture, large right pneumothorax" negates only the
   * fracture.
   */
  function negatedAt(s: Sentence, listPart: readonly boolean[], start: number, end: number): boolean {
    const { toks, part } = s;
    let budget = NEG_WINDOW;
    for (let i = start - 1; i >= 0 && budget > 0; i--) {
      if (part[i] !== part[i + 1] && !listPart[part[i + 1]!]) break;
      if (SCOPE_BREAK.has(toks[i]!)) break;
      if (PRE_NEGATION.some((c) => startsWith(toks, i, c) && i + c.length <= start)) return true;
      // Words of an earlier part of the list do not use up the window.
      if (part[i] === part[start] || !listPart[part[i]!]) budget--;
    }
    for (let i = end; i < Math.min(toks.length, end + 3); i++) {
      if (part[i] !== part[i - 1] && !listPart[part[i - 1]!]) break;
      if (SCOPE_BREAK.has(toks[i]!)) break;
      if (POST_NEGATION.some((c) => startsWith(toks, i, c))) return true;
    }
    return false;
  }

  function mentions(text: string): ObjectMention[] {
    const out: ObjectMention[] = [];
    let offset = 0;
    for (const s of sentences(text)) {
      const found = phrases(s.toks);
      // A part is a list item when every word is a finding or a list word.
      const covered = new Array<boolean>(s.toks.length).fill(false);
      for (const f of found) for (let k = f.at; k < f.end; k++) covered[k] = true;
      const listPart: boolean[] = [];
      s.toks.forEach((t, k) => {
        const p = s.part[k]!;
        listPart[p] = (listPart[p] ?? true) && (covered[k]! || LIST_FILLER.has(t));
      });
      for (const f of found) {
        out.push({ object: f.object, text: f.text, index: offset + f.at, negated: negatedAt(s, listPart, f.at, f.end) });
      }
      offset += s.toks.length;
    }
    return out;
  }

  return {
    vocabulary,
    objects: vocabulary.objects.map((o) => o.name),
    mentions,
    canonical(name) {
      const f = canonicalName(name);
      return owner.get(f) ?? plural.get(f) ?? null;
    },
  };
}

// --- shipped vocabularies -------------------------------------------------------

type Entry = string | [string, ...string[]];

function build(name: string, negation: boolean, entries: readonly Entry[]): ObjectVocabulary {
  return {
    name,
    negation,
    objects: entries.map((e) => (typeof e === 'string' ? { name: e, synonyms: [] } : { name: e[0], synonyms: e.slice(1) })),
  };
}

/** The 80 MS-COCO categories with common synonyms (CHAIR, Rohrbach et al. 2018). */
export const COCO_VOCABULARY: ObjectVocabulary = build('COCO (80 categories)', false, [
  ['person', 'girl', 'boy', 'man', 'woman', 'kid', 'child', 'chef', 'baker', 'adult', 'rider', 'baby', 'worker', 'passenger',
    'biker', 'policeman', 'cop', 'officer', 'lady', 'cowboy', 'bride', 'groom', 'male', 'female', 'guy', 'traveler', 'mother',
    'father', 'gentleman', 'player', 'skier', 'snowboarder', 'skater', 'skateboarder', 'surfer', 'pedestrian', 'student',
    'teenager', 'toddler', 'doctor', 'soldier', 'driver', 'shopper', 'catcher', 'batter', 'umpire', 'pitcher', 'tourist'],
  ['bicycle', 'bike', 'unicycle', 'minibike', 'trike'],
  ['car', 'automobile', 'van', 'minivan', 'sedan', 'suv', 'hatchback', 'cab', 'jeep', 'coupe', 'taxicab', 'limo', 'taxi'],
  ['motorcycle', 'scooter', 'motor bike', 'motor cycle', 'motorbike', 'moped'],
  ['airplane', 'jetliner', 'plane', 'air plane', 'monoplane', 'aircraft', 'jet', 'airbus', 'biplane', 'seaplane', 'aeroplane'],
  ['bus', 'minibus', 'trolley'],
  ['train', 'locomotive', 'tramway', 'caboose'],
  ['truck', 'pickup', 'lorry', 'hauler', 'firetruck'],
  ['boat', 'ship', 'liner', 'sailboat', 'motorboat', 'dinghy', 'powerboat', 'speedboat', 'canoe', 'skiff', 'yacht', 'kayak',
    'catamaran', 'houseboat', 'vessel', 'rowboat', 'trawler', 'ferryboat', 'tugboat', 'barge', 'ferry', 'lifeboat'],
  ['traffic light', 'street light', 'traffic signal', 'stop light', 'streetlight', 'stoplight'],
  ['fire hydrant', 'hydrant'],
  'stop sign',
  ['parking meter', 'meter'],
  ['bench', 'pew'],
  ['bird', 'ostrich', 'owl', 'seagull', 'goose', 'duck', 'parakeet', 'falcon', 'robin', 'pelican', 'heron', 'hummingbird',
    'pigeon', 'sparrow', 'seabird', 'gull', 'swan', 'flamingo', 'parrot', 'rooster', 'crow', 'raven', 'turkey', 'peacock'],
  ['cat', 'kitten', 'feline', 'tabby'],
  ['dog', 'puppy', 'beagle', 'pup', 'chihuahua', 'schnauzer', 'dachshund', 'rottweiler', 'canine', 'pitbull', 'collie', 'pug',
    'terrier', 'poodle', 'labrador', 'doggie', 'doberman', 'mutt', 'doggy', 'spaniel', 'bulldog', 'sheepdog', 'corgi',
    'greyhound', 'retriever', 'hound', 'husky'],
  ['horse', 'colt', 'pony', 'racehorse', 'stallion', 'equine', 'mare', 'foal', 'mustang'],
  ['sheep', 'lamb', 'ram', 'goat', 'ewe'],
  ['cow', 'cattle', 'ox', 'calf', 'holstein', 'heifer', 'buffalo', 'bull'],
  'elephant',
  ['bear', 'grizzly', 'cub'],
  'zebra',
  'giraffe',
  ['backpack', 'knapsack'],
  'umbrella',
  ['handbag', 'wallet', 'purse', 'briefcase'],
  ['tie', 'necktie', 'bow tie'],
  ['suitcase', 'suit case', 'luggage'],
  'frisbee',
  ['skis', 'ski'],
  'snowboard',
  ['sports ball', 'ball', 'soccer ball', 'baseball', 'basketball', 'football', 'tennis ball', 'volleyball', 'softball'],
  'kite',
  ['baseball bat', 'bat'],
  ['baseball glove', 'glove', 'mitt'],
  'skateboard',
  ['surfboard', 'longboard', 'skimboard', 'shortboard', 'wakeboard'],
  ['tennis racket', 'racket', 'racquet'],
  'bottle',
  'wine glass',
  ['cup', 'mug'],
  'fork',
  ['knife', 'pocketknife'],
  'spoon',
  'bowl',
  'banana',
  'apple',
  ['sandwich', 'burger', 'cheeseburger', 'hamburger'],
  'orange',
  'broccoli',
  'carrot',
  'hot dog',
  'pizza',
  ['donut', 'doughnut', 'bagel'],
  ['cake', 'cheesecake', 'cupcake', 'shortcake', 'coffeecake', 'pancake'],
  ['chair', 'stool'],
  ['couch', 'sofa', 'recliner', 'futon', 'loveseat', 'settee'],
  ['potted plant', 'houseplant'],
  'bed',
  ['dining table', 'table', 'desk'],
  ['toilet', 'urinal', 'commode', 'lavatory', 'potty'],
  ['tv', 'television'],
  ['laptop', 'computer', 'notebook', 'netbook', 'macbook', 'laptop computer'],
  'mouse',
  'remote',
  'keyboard',
  ['cell phone', 'mobile phone', 'phone', 'cellphone', 'telephone', 'smartphone', 'iphone'],
  ['microwave', 'microwave oven'],
  ['oven', 'stovetop', 'stove', 'stove top oven'],
  'toaster',
  'sink',
  ['refrigerator', 'fridge', 'freezer'],
  ['book', 'novel', 'textbook'],
  'clock',
  'vase',
  'scissors',
  ['teddy bear', 'teddybear'],
  ['hair drier', 'hairdryer', 'hair dryer', 'blow dryer', 'blowdryer', 'blow drier'],
  'toothbrush',
]);

/**
 * Radiology findings and devices and common histopathology objects. Negated mentions
 * ("no pleural effusion", "pneumothorax is absent") are skipped by default.
 */
export const MEDICAL_VOCABULARY: ObjectVocabulary = build('Medical (radiology and pathology)', true, [
  // radiology findings
  ['nodule', 'pulmonary nodule', 'lung nodule'],
  ['mass', 'tumor', 'tumour', 'neoplasm'],
  'lesion',
  'cyst',
  ['pleural effusion', 'effusion', 'hydrothorax'],
  'pericardial effusion',
  'pneumothorax',
  ['consolidation', 'airspace consolidation', 'airspace disease'],
  'pneumonia',
  ['atelectasis', 'atelectatic change'],
  ['cardiomegaly', 'enlarged heart', 'cardiac enlargement', 'enlarged cardiac silhouette'],
  ['edema', 'oedema', 'pulmonary edema', 'pulmonary oedema', 'interstitial edema'],
  'emphysema',
  ['fibrosis', 'pulmonary fibrosis'],
  ['ground-glass opacity', 'ground glass opacity', 'ground-glass', 'ground glass', 'ggo'],
  ['opacity', 'opacification'],
  'infiltrate',
  'calcification',
  'granuloma',
  'fracture',
  'dislocation',
  ['hernia', 'hiatal hernia', 'hiatus hernia'],
  ['pneumoperitoneum', 'free air', 'free gas'],
  ['hemorrhage', 'haemorrhage', 'bleed'],
  ['hematoma', 'haematoma'],
  ['infarct', 'infarction'],
  'aneurysm',
  'stenosis',
  ['thrombus', 'clot', 'thrombosis'],
  ['embolism', 'embolus', 'pulmonary embolism'],
  'abscess',
  ['lymphadenopathy', 'adenopathy', 'enlarged lymph node'],
  'metastasis',
  'osteophyte',
  'scoliosis',
  'bronchiectasis',
  ['cavity', 'cavitation'],
  'hydronephrosis',
  'ascites',
  'splenomegaly',
  'hepatomegaly',
  ['calculus', 'stone', 'kidney stone', 'renal calculus', 'gallstone'],
  'polyp',
  // devices
  ['pacemaker', 'cardiac pacemaker', 'defibrillator'],
  ['chest tube', 'thoracostomy tube', 'pleural drain'],
  ['endotracheal tube', 'et tube', 'ett', 'breathing tube'],
  ['nasogastric tube', 'ng tube', 'feeding tube'],
  ['central venous catheter', 'central line', 'cvc', 'picc line', 'picc', 'catheter'],
  ['sternotomy wire', 'sternal wire'],
  ['surgical clip', 'clip'],
  'stent',
  ['prosthesis', 'implant'],
  'screw',
  // histopathology
  ['mitosis', 'mitotic figure'],
  'necrosis',
  'gland',
  'lymphocyte',
  'neutrophil',
  'eosinophil',
  'macrophage',
  'plasma cell',
  'giant cell',
  ['blood vessel', 'vessel', 'capillary'],
  ['adipose tissue', 'fat', 'adipocyte'],
  'stroma',
  'keratin pearl',
  'inflammation',
  'hemosiderin',
  'mucin',
  'nerve',
  'epithelium',
]);

/** Vocabularies the benchmark offers, by id. */
export const BUILTIN_VOCABULARIES = { medical: MEDICAL_VOCABULARY, coco: COCO_VOCABULARY } as const;
