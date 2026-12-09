import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

const AEMPS_URL = 'https://listadomedicamentos.aemps.gob.es/prescripcion.zip'
const OPENFDA_URL = 'https://download.open.fda.gov/drug/ndc/drug-ndc-0001-of-0001.json.zip'
const RXCLASS_BASE = 'https://rxnav.nlm.nih.gov/REST/rxclass'
const ATC5_RE = /^[A-Z]\d{2}[A-Z]{2}\d{2}$/
const ATC4_RE = /^[A-Z]\d{2}[A-Z]{2}$/

const STOP_WORDS = new Set([
  'forte', 'plus', 'care', 'kids', 'daily', 'extra', 'ultra', 'max', 'oral', 'efg',
  'rapid', 'fast', 'relief', 'pain', 'cold', 'flu', 'allergy', 'sinus', 'sleep',
  'night', 'daytime', 'original', 'regular', 'strength', 'adults', 'adultos',
  'children', 'childrens', 'infantil', 'pediatrico', 'pediatrica', 'junior',
  'retard', 'depot', 'unidosis', 'generic', 'generico', 'solution', 'solucion',
  'injection', 'inyectable', 'tablet', 'tablets', 'comprimido', 'comprimidos',
  'capsule', 'capsules', 'capsula', 'capsulas', 'cream', 'crema', 'ointment',
  'pomada', 'unguento', 'drops', 'gotas', 'spray', 'espray', 'syrup', 'jarabe',
  'powder', 'polvo', 'liquid', 'liquido', 'wash', 'lotion', 'locion', 'shampoo',
  'soap', 'paste', 'pasta', 'balm', 'sunscreen', 'topical', 'topico', 'topica',
  'sterile', 'esteril', 'water', 'agua', 'saline', 'salina', 'duo', 'mono',
  'mini', 'mega', 'super', 'pro', 'advanced', 'classic', 'basic', 'prime',
  'comfort', 'gentle', 'mild', 'clear', 'pure', 'fresh', 'cool', 'natural',
  'complete', 'total', 'multi', 'active', 'activa', 'activo', 'health', 'salud',
  'pharma', 'farma', 'med', 'medical', 'clinical', 'clinic', 'labs', 'laboratorio',
  'sodium', 'sodio', 'potassium', 'potasio', 'calcium', 'calcio', 'magnesium',
  'magnesio', 'chloride', 'cloruro', 'sulfate', 'sulfato', 'acetate', 'acetato',
  'phosphate', 'fosfato', 'citrate', 'citrato', 'hydrochloride', 'clorhidrato',
  'hcl', 'usp', 'nf', 'bp', 'ph', 'eur', 'gel', 'suspension', 'emulsion', 'compound',
  'nasal', 'ophthalmic', 'otic', 'rectal', 'vaginal', 'intravenous', 'subcutaneous',
  'inhalation', 'extended', 'release', 'delayed', 'coated', 'chewable', 'buffered',
  'enteric', 'dispersible', 'soluble', 'concentrate', 'concentrado', 'extract',
  'acid', 'acido', 'base', 'free', 'sugar', 'alcohol', 'mens', 'womens', 'baby',
  'laxative', 'softener', 'stool', 'toothache', 'anticavity', 'antifungal',
  'antibacterial', 'antiseptic', 'antacid', 'antiitch', 'hemorrhoid', 'hemorrhoidal',
  'dandruff', 'wart', 'acne', 'eczema', 'rash', 'diaper', 'sunburn', 'heartburn',
  'cough', 'mucus', 'decongestant', 'expectorant', 'gas', 'diarrhea', 'handwash',
  'wipe', 'wipes', 'cleanser', 'moisturizer', 'hydrator', 'whitening', 'pronamel',
  'sensodyne', 'colgate', 'crest', 'listerine', 'degree', 'lume', 'mando', 'secret',
  'dove', 'aveeno', 'neutrogena', 'cerave', 'cetaphil', 'vaseline', 'chapstick',
  'nivea', 'eucerin', 'purell', 'dial', 'soothing', 'turmeric', 'face', 'body',
  'milk', 'palm', 'rinse', 'cavity', 'enamel', 'freshness', 'scented', 'unscented',
  'fragrance', 'mineral', 'botanical', 'herbal', 'vitamin', 'skin', 'hair', 'nail',
  'foot', 'athletes', 'itch', 'bite', 'sting', 'burn', 'wound', 'scar', 'wrinkle',
  'aging', 'spf', 'sun', 'tan', 'lip', 'eye', 'ear', 'fiber', 'equalactin',
  'sanitizing', 'sanitizer', 'lubricating', 'prolong', 'mint', 'bubblegum',
  'strawberry', 'watermelon', 'spearmint', 'peppermint', 'wintergreen', 'cherry',
  'berry', 'grape', 'orange', 'lemon', 'lime', 'vanilla', 'cinnamon', 'autobrush',
  'brush', 'awake', 'sleep-aid', 'chewables', 'anti', 'diarrheal', 'antidiarrheal',
  'pinworm', 'treatment', 'antispetic', 'antiseptic', 'parodontax', 'periodontal',
  'gum', 'unspecified', 'infant', 'infants',
])

const STORE_BRAND_WORDS = new Set([
  'careall', 'equate', 'cvs', 'walgreens', 'kirkland', 'goodsense', 'topcare',
  'sunmark', 'major', 'rugby', 'leader', 'rite', 'target', 'perrigo', 'meijer',
  'publix', 'kroger', 'safeway', 'albertsons', 'walmart', 'costco', 'amazon',
  'basic', 'healthmart', 'quality', 'choice', 'family', 'wellness', 'value',
  'premier', 'signature', 'rexall', 'foster', 'harris', 'wegmans', 'heb', 'winco',
  'foods',
])

const INORGANIC_OR_RADICAL_WORDS = new Set([
  'benzyl', 'bencilo', 'methyl', 'metilo', 'ethyl', 'etilo', 'propyl', 'propilo',
  'isopropyl', 'isopropilo', 'butyl', 'butilo', 'dibutyl', 'dibutilo', 'amyl', 'amilo',
  'isoamyl', 'isoamilo', 'cetyl', 'cetilo', 'stearyl', 'estearilo', 'phenyl', 'fenilo',
  'nitric', 'nitrico', 'nitrous', 'nitroso', 'polystyrene', 'poliestireno',
  'ammonium', 'amonio', 'aluminum', 'aluminium', 'aluminio', 'alumino',
  'copper', 'cobre', 'silver', 'plata', 'gold', 'oro', 'zinc', 'iron', 'hierro',
  'ferroso', 'ferrico', 'ferric', 'ferrous', 'calcium', 'calcio', 'magnesium',
  'magnesio', 'sodium', 'sodio', 'potassium', 'potasio', 'barium', 'bario',
  'bismuth', 'bismuto', 'strontium', 'estroncio', 'arsenic', 'arsenico',
  'selenium', 'selenio', 'cadmium', 'cadmio', 'mercury', 'mercurio', 'sulfur',
  'azufre', 'hydrogen', 'hidrogeno', 'oxygen', 'oxigeno', 'carbon', 'carbono',
  'nitrogen', 'nitrogeno', 'chlorine', 'cloro', 'bromine', 'bromo', 'iodine',
  'iodo', 'yodo', 'fluorine', 'fluor', 'tin', 'estano', 'stannous', 'stannic',
  'lead', 'plomo', 'cobalt', 'cobalto', 'manganese', 'manganeso', 'chromium',
  'cromo', 'nickel', 'niquel', 'antimony', 'antimonio', 'antimoniato', 'antimoniate',
  'antimonate', 'meglumina', 'meglumine', 'cloruro', 'bromuro', 'ioduro', 'yoduro',
  'fosfato', 'sulfato', 'acetato', 'citrato', 'gluconato', 'lactato', 'nitrato',
  'maleato', 'tartrato', 'fumarato', 'succinato', 'carbonato', 'oxido', 'hidroxido',
  'benzoato', 'salicilato', 'acetonido', 'chloride', 'bromide', 'iodide',
  'phosphate', 'sulfate', 'acetate', 'citrate', 'gluconate', 'lactate', 'nitrate',
  'maleate', 'tartrate', 'fumarate', 'succinate', 'carbonate', 'oxide', 'hydroxide',
  'benzoate', 'salicylate', 'acetonide',
  'lithium', 'litio', 'acetic', 'acetico', 'boric', 'borico', 'citric', 'citrico',
  'benzoic', 'benzoico', 'salicylic', 'salicilico', 'colina', 'choline',
  'trisodium', 'dimetil', 'dimethyl', 'monometilo', 'monomethyl', 'monometil',
  'lanthanum', 'lantano', 'zirconium', 'circonio',
])

const SALT_SUFFIXES_EN = [
  'hydrochloride', 'dihydrochloride', 'hcl', 'sodium', 'disodium', 'potassium',
  'calcium', 'magnesium', 'maleate', 'tartrate', 'bitartrate', 'fumarate',
  'mesylate', 'mesilate', 'besylate', 'besilate', 'tosylate', 'tosilate',
  'succinate', 'phosphate', 'disodium phosphate', 'sodium phosphate', 'sulfate',
  'sulphate', 'acetate', 'citrate', 'gluconate', 'lactate', 'nitrate',
  'bromide', 'chloride', 'iodide', 'oxide', 'hydroxide', 'carbonate',
  'bicarbonate', 'etexilate', 'medoxomil', 'cilexetil', 'axetil', 'proxetil',
  'mofetil', 'furoate', 'propionate', 'dipropionate', 'valerate', 'butyrate',
  'aceponate', 'acetonide', 'pivalate', 'palmitate', 'stearate', 'benzoate',
  'tromethamine', 'trometamol', 'diethylamine', 'olamine', 'meglumine',
  'monohydrate', 'dihydrate', 'trihydrate', 'anhydrous', 'hemifumarate',
  'hemisuccinate', 'hemitartrate', 'pamoate', 'embonate', 'isethionate',
  'xinafoate', 'napadisilate', 'esylate', 'hyclate',
]
const SALT_SUFFIX_EN_RE = new RegExp(`\\s+(?:${SALT_SUFFIXES_EN.join('|')})$`, 'i')

const SALT_SUFFIXES_ES = [
  'clorhidrato', 'diclorhidrato', 'hidrocloruro', 'sodico', 'sodica', 'disodico',
  'potasico', 'potasica', 'calcico', 'calcica', 'magnesico', 'maleato',
  'tartrato', 'bitartrato', 'fumarato', 'mesilato', 'besilato', 'tosilato',
  'succinato', 'fosfato', 'sulfato', 'acetato', 'citrato', 'gluconato',
  'lactato', 'nitrato', 'bromuro', 'cloruro', 'ioduro', 'yoduro', 'oxido',
  'hidroxido', 'carbonato', 'etexilato', 'medoxomilo', 'cilexetilo', 'axetilo',
  'proxetilo', 'mofetilo', 'furoato', 'propionato', 'dipropionato', 'valerato',
  'butirato', 'aceponato', 'acetonido', 'pivalato', 'palmitato', 'estearato',
  'benzoato', 'trometamol', 'monohidrato', 'dihidrato', 'trihidrato',
  'anhidro', 'anhidra', 'embonato', 'isetionato', 'xinafoato', 'esitalo', 'esilato',
]
const SALT_SUFFIX_ES_RE = new RegExp(`\\s+(?:de\\s+)?(?:${SALT_SUFFIXES_ES.join('|')})$`, 'i')
const UNINVERT_DISPLAY_RE = /^([^,]+),\s*(cloruro|bromuro|ioduro|yoduro|fosfato|sulfato|acetato|nitrato|maleato|tartrato|mesilato|metilsulfato|fumarato|succinato|gluconato|citrato|glutamato|oxoglurato|oxido|cipionato|valerato|propionato|pivalato|furoato|palmitato|estolato|lactato|benzoato|diclorhidrato|clorhidrato|hidrocloruro|bromhidrato|tosilato|acetonido|oleato|metilbromuro|butirato|buteprato|aceponato|besilato|alfoscerato|antimoniato|isetionato|isetionanto|hidroxinaftoato|miristilato|sulfonato)\s*(?:de|del)?$/i
const LEADING_SALT_RE = /^(?:cloruro|bromuro|ioduro|yoduro|fosfato|sulfato|acetato|nitrato|maleato|tartrato|mesilato|metilsulfato|fumarato|succinato|gluconato|citrato|glutamato|oxoglurato|oxido|cipionato|valerato|propionato|pivalato|furoato|palmitato|estolato|lactato|benzoato|diclorhidrato|clorhidrato|hidrocloruro|bromhidrato|tosilato|acetonido|oleato|metilbromuro|butirato|buteprato|aceponato|besilato|alfoscerato|isetionato|isetionanto|hidroxinaftoato|miristilato|sulfonato)\s+de(?:l)?\s+/i

const SALT_ANIONS = [
  'cloruro', 'citrato', 'sulfato', 'carbonato', 'oxido', 'peroxido', 'fosfato',
  'acetato', 'bromuro', 'ioduro', 'yoduro', 'nitrato', 'lactato', 'gluconato',
  'maleato', 'tartrato', 'fumarato', 'succinato', 'acetonido', 'antimoniato',
]

const CONSOLIDATION_SALT_OR_ACID_WORDS = new Set([
  ...SALT_ANIONS,
  'acido', 'hidroxido', 'clorhidrato', 'hidrocloruro', 'sodico', 'sodica',
  'potasico', 'magnesio', 'sodio', 'calcio', 'potasio', 'glicopirronio',
  'fluocinolona', 'cromoglicico', 'etacridina', 'metiltioninio', 'decualinio',
  'aluminio', 'ferrico', 'ferroso',
])

const ES_EN_BRIDGE = {
  paracetamol: ['Acetaminophen'],
  epinefrina: ['Epinephrine', 'Adrenalina', 'Adrenaline'],
  salbutamol: ['Albuterol'],
  norepinefrina: ['Norepinephrine', 'Noradrenalina', 'Noradrenaline'],
  'acido acetilsalicilico': ['Aspirin', 'Aspirina'],
  litio: ['Lithium'],
  'bromuro de glicopirronio': ['Glycopyrronium bromide', 'Glycopyrrolate'],
  siliconas: ['Simeticona', 'Simethicone'],
}

const ALIAS_TO_EXISTING = {
  acetilcisteina: 'n-acetil-cisteina',
  'amfotericina b': 'anfotericina-b',
  'dinitrato de isosorbida': 'isosorbida-dinitrato',
  'pantotenato de calcio': 'acido-pantotonico',
  'insulina humana': 'insulina-cristalina',
  'fluticasone furoate': 'fluticasona',
  'fluticasona furoato': 'fluticasona',
}

function norm(raw) {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9/+.\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function slugify(raw) {
  return norm(raw)
    .replace(/[/+.]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
}

function formatDisplay(raw) {
  const cleaned = raw.trim().replace(/\s+/g, ' ')
  if (!cleaned) return ''
  // Convert ALL-CAPS strings into readable Title Case, keep intentional mixed-case brands
  if (cleaned === cleaned.toUpperCase() && /[A-Z]/.test(cleaned)) {
    return cleaned
      .toLowerCase()
      .split(' ')
      .map((word) => {
        if (['de', 'del', 'y', 'e', 'la', 'las', 'el', 'los', 'con', 'en', 'of', 'and'].includes(word)) {
          return word
        }
        return word.replace(/(^|[-/])([a-z\u00e0-\u00ff])/g, (_, sep, ch) => sep + ch.toUpperCase())
      })
      .join(' ')
      .replace(/^([a-z\u00e0-\u00ff])/, (ch) => ch.toUpperCase())
  }
  return cleaned.replace(/^([a-z\u00e0-\u00ff])/, (ch) => ch.toUpperCase())
}

function stripEnSalts(name) {
  let prev = ''
  let cur = norm(name)
  do {
    prev = cur
    cur = cur.replace(SALT_SUFFIX_EN_RE, '').trim()
  } while (cur !== prev && cur.length >= 4)
  return cur
}

function stripEsSalts(name) {
  let prev = ''
  let cur = norm(name).replace(LEADING_SALT_RE, '')
  do {
    prev = cur
    cur = cur.replace(SALT_SUFFIX_ES_RE, '').trim()
  } while (cur !== prev && cur.length >= 4)
  return cur
}

function enToEsHeuristic(en) {
  const exact = {
    acetaminophen: 'paracetamol',
    epinephrine: 'epinefrina',
    albuterol: 'salbutamol',
    norepinephrine: 'norepinefrina',
    aspirin: 'acido acetilsalicilico',
    'acetylsalicylic acid': 'acido acetilsalicilico',
    lithium: 'litio',
    caffeine: 'cafeina',
    'folic acid': 'acido folico',
    'pantothenic acid': 'acido pantotonico',
    'calcium pantothenate': 'acido pantotonico',
    riboflavin: 'riboflavina',
    'hydrogen peroxide': 'peroxido de hidrogeno',
    'isosorbide dinitrate': 'isosorbida dinitrato',
    acetylcysteine: 'acetilcisteina',
    'amphotericin b': 'amfotericina b',
    'ferric citrate': 'ferrico citrato',
    glycopyrrolate: 'bromuro de glicopirronio',
    'glycopyrronium bromide': 'bromuro de glicopirronio',
    simethicone: 'siliconas',
  }
  const rawNorm = norm(en)
  if (exact[rawNorm]) return exact[rawNorm]
  let s = stripEnSalts(en)
  if (!s) return ''
  if (exact[s]) return exact[s]

  s = s
    .replace(/prazole$/, 'prazol')
    .replace(/azole$/, 'azol')
    .replace(/caine$/, 'caina')
    .replace(/mycin$/, 'micina')
    .replace(/cycline$/, 'ciclina')
    .replace(/floxacin$/, 'floxacino')
    .replace(/statin$/, 'statina')
    .replace(/dipine$/, 'dipino')
    .replace(/tidine$/, 'tidina')
    .replace(/gliptin$/, 'gliptina')
    .replace(/gliflozin$/, 'gliflozina')
    .replace(/glutide$/, 'glutida')
    .replace(/oxetine$/, 'oxetina')
    .replace(/phylline$/, 'filina')
    .replace(/thiazide$/, 'tiazida')
    .replace(/olone$/, 'olona')
    .replace(/isone$/, 'isona')
    .replace(/sone$/, 'sona')
    .replace(/mine$/, 'mina')
    .replace(/dine$/, 'dina')
    .replace(/line$/, 'lina')
    .replace(/zine$/, 'zina')
    .replace(/sine$/, 'sina')
    .replace(/pine$/, 'pina')
    .replace(/rine$/, 'rina')
    .replace(/tine$/, 'tina')
    .replace(/cine$/, 'cina')
    .replace(/oin$/, 'oina')
    .replace(/fen$/, 'feno')
    .replace(/xone$/, 'xona')
  return s
}

function stripParenVit(raw) {
  return raw.replace(/\s*\(vit\s+[a-z0-9]+\)/gi, '').trim()
}

function isSafeSoftStem(stem) {
  const k = norm(stem)
  if (!k || k.length < 5) return false
  if (STOP_WORDS.has(k) || INORGANIC_OR_RADICAL_WORDS.has(k)) return false
  const tokens = k.split(/\s+/)
  if (tokens.length === 1 && /(?:ic|ous|ico|oso)$/.test(k)) return false
  if (tokens.every((t) => STOP_WORDS.has(t) || INORGANIC_OR_RADICAL_WORDS.has(t))) return false
  return true
}

function canonicalTokenKey(name) {
  const tokens = norm(stripParenVit(name))
    .split(/[\s-]+/)
    .filter((t) => t && !['de', 'del', 'y', 'e', 'la', 'el'].includes(t))
  if (tokens.length < 2 || !tokens.some((t) => CONSOLIDATION_SALT_OR_ACID_WORDS.has(t))) {
    return ''
  }
  return [...tokens].sort().join('|')
}

function extractSaltAnion(name) {
  const tokens = norm(name).split(/[\s-]+/)
  for (const anion of SALT_ANIONS) {
    if (tokens.includes(anion)) return anion
  }
  return ''
}

function uninvertSpanishSalt(raw) {
  const s = raw.trim()
  const match = s.match(UNINVERT_DISPLAY_RE)
  if (!match) return s
  const salt = match[2].charAt(0).toUpperCase() + match[2].slice(1).toLowerCase()
  return `${salt} de ${match[1].trim()}`
}

function isFilteredSpanishAtc(code, name) {
  if (code === 'C09DX04') return false
  if (/^[A-Z]\d{2}[A-Z]{2}9\d$/.test(code)) return true
  if (/^(?:J06|J07|V09|V10|V07|V01|D09)/.test(code)) return true
  if (
    /\bcombinaci|\bcombinad|\bcomb\.|\botros\b|\botras\b|\bvarios\b|\bdivers|\bno asignad|\bsin clasificar|\bpreparados\b|\bsin especificar|\bmezclas?\b|\bextractos?\b|\basociad|\bexcluyendo\b|\bsustitutos\b|\bdisolvente|\bemulsiones|\bcremas\b|\bvacuna|\bantitoxina|\binmunoglobulina|\bfactor\s+[ivx0-9]|\bcoagulacion\b|\bfarmacos que|\borganismo|\bvendajes|\bcompuestos|\bcomplejos?\b|\bagentes\b|\bhidrolizados|\balcaloides|\bcelulas|\braiz\b|\bhojas\b|\benvases\b|\binhibidores de|\bsin suplementos|\bsuero\b|\blagrimas artificiales/i.test(
      name,
    )
  ) {
    return true
  }
  if (/\s+(?:y|e|and)\s+|\s+con\s+|\s+en\s+|\//i.test(name)) return true
  if (/,/.test(name)) return true
  if (name.length > 50) return true
  return false
}

async function fetchWithRetry(url, init = {}, attempts = 3) {
  let lastErr
  for (let i = 0; i < attempts; i++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: init.signal ?? AbortSignal.timeout(120_000),
      })
      if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
      return res
    } catch (err) {
      lastErr = err
      if (i < attempts - 1) {
        await new Promise((r) => setTimeout(r, 400 * (i + 1)))
      }
    }
  }
  throw lastErr
}

function extractZip(zipPath, outDir) {
  fs.mkdirSync(outDir, { recursive: true })
  execFileSync('tar', ['-xf', zipPath, '-C', outDir], { stdio: 'ignore' })
}

async function downloadAemps(workDir, useCache) {
  const aempsDir = path.join(workDir, 'aemps')
  const sentinel = path.join(aempsDir, 'Prescripcion.xml')
  if (useCache && fs.existsSync(sentinel)) {
    return aempsDir
  }
  const zipPath = path.join(workDir, 'prescripcion.zip')
  const res = await fetchWithRetry(AEMPS_URL, {
    headers: { 'User-Agent': 'Mozilla/5.0' },
    signal: AbortSignal.timeout(120_000),
  })
  fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()))
  extractZip(zipPath, aempsDir)
  return aempsDir
}

async function downloadOpenFda(workDir, useCache) {
  const fdaDir = path.join(workDir, 'openfda')
  const jsonPath = path.join(fdaDir, 'drug-ndc-0001-of-0001.json')
  if (useCache && fs.existsSync(jsonPath)) {
    return jsonPath
  }
  const zipPath = path.join(workDir, 'drug-ndc-0001-of-0001.json.zip')
  const res = await fetchWithRetry(OPENFDA_URL, {
    signal: AbortSignal.timeout(180_000),
  })
  fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()))
  extractZip(zipPath, fdaDir)
  return jsonPath
}

async function fetchRxClassMap(workDir, useCache) {
  const cachePath = path.join(workDir, 'rxclass-members.json')
  if (useCache && fs.existsSync(cachePath)) {
    return JSON.parse(fs.readFileSync(cachePath, 'utf8'))
  }

  const allRes = await fetchWithRetry(`${RXCLASS_BASE}/allClasses.json?classTypes=ATC1-4`, {
    signal: AbortSignal.timeout(30_000),
  })
  const allJson = await allRes.json()
  const atc4List = (allJson?.rxclassMinConceptList?.rxclassMinConcept ?? [])
    .map((c) => c.classId)
    .filter((id) => ATC4_RE.test(id))

  const atc5Map = {}
  let cursor = 0
  let failedCalls = 0

  async function worker() {
    while (cursor < atc4List.length) {
      const idx = cursor++
      const atc4 = atc4List[idx]
      try {
        const res = await fetchWithRetry(
          `${RXCLASS_BASE}/classMembers.json?classId=${atc4}&relaSource=ATC`,
          { signal: AbortSignal.timeout(20_000) },
          3,
        )
        const data = await res.json()
        const members = data?.drugMemberGroup?.drugMember ?? []
        for (const member of members) {
          const name = member?.minConcept?.name
          const tty = member?.minConcept?.tty
          const attrs = member?.nodeAttr ?? []
          const sourceId = attrs.find((a) => a.attrName === 'SourceId')?.attrValue
          const sourceName = attrs.find((a) => a.attrName === 'SourceName')?.attrValue
          if (!sourceId || !ATC5_RE.test(sourceId)) continue

          if (!atc5Map[sourceId]) {
            atc5Map[sourceId] = { whoEn: new Set(), rxIn: new Set(), rxMin: new Set() }
          }
          if (sourceName) atc5Map[sourceId].whoEn.add(sourceName)
          if (name && tty === 'IN') atc5Map[sourceId].rxIn.add(name)
          if (name && tty === 'MIN') atc5Map[sourceId].rxMin.add(name)
        }
      } catch {
        failedCalls++
      }
    }
  }

  await Promise.all(Array.from({ length: 8 }, () => worker()))
  if (failedCalls > 0) {
    console.warn(`[build-extended-pharma] RxClass warnings: ${failedCalls} ATC4 calls fell back gracefully.`)
  }

  const serializable = {}
  for (const [code, entry] of Object.entries(atc5Map)) {
    serializable[code] = {
      whoEn: [...entry.whoEn],
      rxIn: [...entry.rxIn],
      rxMin: [...entry.rxMin],
    }
  }
  if (useCache) {
    fs.writeFileSync(cachePath, JSON.stringify(serializable))
  }
  return serializable
}

function loadExistingCatalog(packsDir) {
  const existingDrugs = new Map()
  const reservedComboNames = new Set()

  for (const file of ['acuteInternal.ts', 'chronicMental.ts', 'hivInfectious.ts', 'psychiatryGeriatrics.ts']) {
    const txt = fs.readFileSync(path.join(packsDir, file), 'utf8')
    const [drugsPart, combosPart = ''] = txt.split(/export const [A-Z0-9_]+COMBINATIONS/)
    for (const block of drugsPart.split(/\n\s*\{\s*\n\s*id:/).slice(1)) {
      const id = block.match(/^\s*'([^']+)'/)?.[1]
      const inn = block.match(/inn:\s*'([^']+)'/)?.[1]
      const atcCodes = [...(block.match(/atcCodes:\s*\[([^\]]*)\]/)?.[1] || '').matchAll(/'([^']+)'/g)].map(
        (m) => m[1],
      )
      const synonyms = [...(block.match(/synonyms:\s*\[([^\]]*)\]/s)?.[1] || '').matchAll(/'([^']+)'/g)].map(
        (m) => m[1],
      )
      if (id && inn) {
        existingDrugs.set(id, { id, inn, atcCodes, synonyms, isCore: true })
      }
    }
    for (const block of combosPart.split(/\n\s*\{\s*\n\s*id:/).slice(1)) {
      const id = block.match(/^\s*'([^']+)'/)?.[1]
      const displayName = block.match(/displayName:\s*'([^']+)'/)?.[1]
      for (const m of (block.match(/synonyms:\s*\[([^\]]*)\]/s)?.[1] || '').matchAll(/'([^']+)'/g)) {
        reservedComboNames.add(norm(m[1]))
      }
      if (id) reservedComboNames.add(norm(id))
      if (displayName) reservedComboNames.add(norm(displayName))
    }
  }

  const ispTxt = fs.readFileSync(path.join(packsDir, 'ispCatalog.ts'), 'utf8')
  const ispDrugs = JSON.parse(ispTxt.match(/const ISP_DRUG_ROWS:[^=]*=\s*(\[[\s\S]*?\n\])/)[1])
  for (const [id, inn, synonyms, atcCodes] of ispDrugs) {
    if (!existingDrugs.has(id)) {
      existingDrugs.set(id, { id, inn, atcCodes, synonyms, isCore: false })
    } else {
      const existing = existingDrugs.get(id)
      existing.atcCodes = [...new Set([...existing.atcCodes, ...atcCodes])]
      existing.synonyms = [...new Set([...existing.synonyms, ...synonyms])]
    }
  }

  const ispCombos = JSON.parse(ispTxt.match(/const ISP_COMBO_ROWS:[^=]*=\s*(\[[\s\S]*?\n\])/)[1])
  for (const [id, displayName, , synonyms] of ispCombos) {
    for (const name of [id, displayName, ...synonyms]) {
      if (name) reservedComboNames.add(norm(name))
    }
  }

  return { existingDrugs, reservedComboNames }
}

function loadAempsLabs(aempsDir) {
  const labXml = fs.readFileSync(path.join(aempsDir, 'DICCIONARIO_LABORATORIOS.xml'), 'utf8')
  const labWords = new Set([
    'ratiopharm', 'cinfa', 'normon', 'stada', 'kern', 'mylan', 'viatris', 'sandoz',
    'teva', 'alter', 'pensa', 'apotex', 'bexal', 'tarbis', 'combix', 'aristo',
    'krka', 'aurovitas', 'accord', 'almus', 'qualigen', 'edigen', 'davur',
    'tecnigen', 'urquima', 'vir', 'sala', 'altan', 'fresenius', 'braun', 'grifols', 'baxter',
  ])
  const ignored = new Set([
    'laboratorios', 'laboratorio', 'pharma', 'farma', 'farmaceutica', 'farmaceuticos',
    'espana', 'iberica', 'industria', 'quimico', 'grupo', 'international', 'europe', 'healthcare',
  ])
  for (const m of labXml.matchAll(/<laboratorio>(.*?)<\/laboratorio>/g)) {
    const words = norm(m[1]).split(/\s+/).filter((w) => w.length >= 4 && !ignored.has(w))
    if (words[0]) labWords.add(words[0])
  }
  return labWords
}

function editDistanceWithin2(a, b) {
  if (Math.abs(a.length - b.length) > 2) return false
  const m = a.length
  const n = b.length
  let prev = Array.from({ length: n + 1 }, (_, j) => j)
  for (let i = 1; i <= m; i++) {
    const curr = [i]
    let rowMin = i
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost)
      curr.push(val)
      if (val < rowMin) rowMin = val
    }
    if (rowMin > 2) return false
    prev = curr
  }
  return prev[n] <= 2
}

function cleanBrandCandidate(raw, drugRoots, labWords, reservedComboNames, isAemps) {
  if (!raw) return null
  let s = raw.trim()
  if (isAemps) {
    s = s
      .replace(
        /\s+\d+(?:[.,]\d+)?\s*(?:%|mg|mcg|ug|µg|g|kg|ml|l|ui|iu|meq|mmol|m\b|x\s*\d+|\/\s*\d+|\s*\/\s*(?:ml|g|mg|dosis|puff|h|24h)).*$/i,
        '',
      )
      .trim()
    s = s
      .replace(
        /\s+\b(?:comprimidos?|capsulas?|solucion|suspension|polvo|concentrado|gel|crema|pomada|unguento|colirio|gotas|jarabe|inyectable|emulsion|espray|spray|aerosol|parche|supositorios?|ovulos?|sobres?|granulado|dispersable|efervescente|gastrorresistente|liberacion|recubiertos?|bucodispersables?|unidosis|efg|en\s+pluma|en\s+jeringa|para\s+perfusion|administracion|oral|topica|cutanea|rectal|vaginal|intravenosa|subcutanea|oftalmica|nasal|otica)\b.*$/i,
        '',
      )
      .trim()
    s = s.replace(/\s+\befg$/i, '').trim()
  } else {
    s = s
      .replace(/\s+\b(?:extra\s+strength|regular\s+strength|maximum\s+strength|childrens|children's)\b/gi, '')
      .trim()
    s = s.replace(/^(?:childrens|children's|adults|adult's)\s+/gi, '').trim()
  }

  const k = norm(s)
  if (!k || k.length < 4 || k.length > 36) return null
  if (/\d/.test(k) || /[./,+*()]/.test(s)) return null
  if (/[a-z][A-Z].*[a-z][A-Z]/.test(s)) return null
  if (/(?:cream|lotion|wash|wipe|soap|balm|scrub|face|body|milk|soothing|cavity|tooth|brush|sleep-aid)/i.test(k)) {
    return null
  }

  const tokens = k.split(/\s+/)
  const checkTokens = k.split(/[\s-]+/)
  if (tokens.length > 2) return null
  if (checkTokens.some((t) => STOP_WORDS.has(t)) || tokens.some((t) => STORE_BRAND_WORDS.has(t) || labWords.has(t))) {
    return null
  }
  if (reservedComboNames.has(k)) return null

  for (const root of drugRoots) {
    if (root.length >= 4) {
      if (k === root || k.startsWith(`${root} `) || root.startsWith(`${k} `) || tokens.includes(root)) {
        return null
      }
      if (k.length >= 6 && root.length >= 6 && editDistanceWithin2(k, root)) {
        return null
      }
    }
  }

  return formatDisplay(s)
}

function addBrandScore(map, display, weight) {
  const k = norm(display)
  if (!k) return
  const singleWordBonus = !k.includes(' ') && !k.includes('-') ? 5 : 0
  const prev = map.get(k)
  if (!prev) {
    map.set(k, { display, weight: weight + singleWordBonus, count: 1 })
  } else {
    prev.weight = Math.max(prev.weight, weight + singleWordBonus)
    prev.count = Math.min(prev.count + 1, 5)
    if (display !== display.toUpperCase() && prev.display === prev.display.toUpperCase()) {
      prev.display = display
    }
  }
}

export async function buildExtendedPharma({ useCache = false } = {}) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url))
  const appRoot = path.resolve(scriptDir, '..')
  const packsDir = path.join(appRoot, 'src', 'domain', 'pharma', 'packs')
  const outputPath = path.join(packsDir, 'extendedCatalog.ts')

  const workDir = useCache
    ? path.join(os.tmpdir(), 'sindecon-pharma-cache')
    : fs.mkdtempSync(path.join(os.tmpdir(), 'sindecon-pharma-'))
  fs.mkdirSync(workDir, { recursive: true })

  try {
    const [{ existingDrugs, reservedComboNames }, aempsDir, fdaJsonPath, rxMap] = await Promise.all([
      Promise.resolve(loadExistingCatalog(packsDir)),
      downloadAemps(workDir, useCache),
      downloadOpenFda(workDir, useCache),
      fetchRxClassMap(workDir, useCache),
    ])

    const existingAtcToId = new Map()
    const existingNameWithAtcToId = new Map()
    const existingAllNameToId = new Map()
    for (const d of existingDrugs.values()) {
      const hasValidAtc = d.atcCodes.some((code) => ATC5_RE.test(code))
      for (const code of d.atcCodes) {
        if (ATC5_RE.test(code)) existingAtcToId.set(code, d.id)
      }
      for (const name of [d.id, d.inn, ...d.synonyms]) {
        const key = norm(name)
        if (!key) continue
        existingAllNameToId.set(key, d.id)
        if (hasValidAtc) existingNameWithAtcToId.set(key, d.id)
      }
    }
    for (const [alias, id] of Object.entries(ALIAS_TO_EXISTING)) {
      if (existingDrugs.has(id)) {
        existingNameWithAtcToId.set(alias, id)
        existingAllNameToId.set(alias, id)
      }
    }

    const atcXml = fs.readFileSync(path.join(aempsDir, 'DICCIONARIO_ATC.xml'), 'utf8')
    const allAempsParsed = [
      ...atcXml.matchAll(
        /<atc>\s*<nroatc>.*?<\/nroatc>\s*<codigoatc>(.*?)<\/codigoatc>\s*<descatc>(.*?)<\/descatc>\s*<\/atc>/gs,
      ),
    ]
      .map((m) => ({
        code: m[1].trim(),
        rawName: m[2].trim().replace(/^[A-Z]\d{2}[A-Z]{2}\d{2}\s*-\s*/, '').trim(),
      }))
      .filter((e) => ATC5_RE.test(e.code))

    const aempsRaw = allAempsParsed
      .map((e) => ({
        code: e.code,
        cleanName:
          e.code === 'C09DX04' ? 'Sacubitrilo / Valsartán' : uninvertSpanishSalt(e.rawName),
      }))
      .filter((e) => !isFilteredSpanishAtc(e.code, e.cleanName))
      .sort((a, b) => {
        const score = (e) => {
          let pts = 0
          if (!/\(vit\s+/i.test(e.cleanName)) pts += 10
          if (/\s+de\s+/i.test(e.cleanName) || /^acido\s+/i.test(norm(e.cleanName))) pts += 5
          return pts
        }
        return score(b) - score(a) || a.code.localeCompare(b.code)
      })
    const aempsCodeSet = new Set(aempsRaw.map((e) => e.code))

    const aempsNameToExistingId = new Map()
    for (const entry of aempsRaw) {
      const existingId = existingAtcToId.get(entry.code)
      if (existingId) {
        aempsNameToExistingId.set(norm(entry.cleanName), existingId)
        aempsNameToExistingId.set(norm(stripParenVit(entry.cleanName)), existingId)
      }
    }

    const drugsMap = new Map()
    const getOrCreateDrug = (id, inn, isExisting, isCore) => {
      if (!drugsMap.has(id)) {
        drugsMap.set(id, {
          id,
          inn,
          atcCodes: new Set(),
          exactSyns: new Set(),
          softSyns: new Set(),
          roots: new Set(),
          aempsBrands: new Map(),
          fdaBrands: new Map(),
          isExisting,
          isCore,
        })
      }
      return drugsMap.get(id)
    }

    for (const d of existingDrugs.values()) {
      const validAtcs = d.atcCodes.filter((c) => ATC5_RE.test(c))
      if (validAtcs.length === 0) continue
      const entry = getOrCreateDrug(d.id, d.inn, true, d.isCore)
      for (const c of validAtcs) entry.atcCodes.add(c)
      entry.roots.add(norm(d.inn))
      const innRoot = stripEsSalts(d.inn)
      if (isSafeSoftStem(innRoot)) entry.roots.add(innRoot)
      for (const s of d.synonyms) entry.roots.add(norm(s))
    }

    const atcToDrugId = new Map()
    const spanishNameToDrugId = new Map()
    const tokenKeyToDrugId = new Map()
    const whoEnToDrugId = new Map()
    const primaryOwned = new Map()

    const claimPrimary = (rawName, drugId) => {
      const key = norm(rawName)
      if (!key) return
      if (!primaryOwned.has(key)) primaryOwned.set(key, new Set())
      primaryOwned.get(key).add(drugId)
    }

    for (const d of existingDrugs.values()) {
      claimPrimary(d.id, d.id)
      claimPrimary(d.inn, d.id)
    }

    const filterCleanRxNames = (rx, nClean = '', nBaseClean = '', esRoot = '') => {
      if (!rx) return []
      const whoEn = (rx.whoEn || []).filter(
        (w) => w && !/[/,]|\band\b|\bwith\b|\bcombinations?\b|\bother\b|\bvarious\b|\bincl\./i.test(w),
      )
      const whoEnNormSet = new Set(
        whoEn.flatMap((w) => [norm(w), norm(stripParenVit(w)), stripEnSalts(w)]),
      )
      const accepted = [...whoEn]
      const rxInList = rx.rxIn || []
      const rxMinList = rx.rxMin || []
      const isSingleCleanIn = rxInList.length === 1 && rxMinList.length === 0
      for (const rn of rxInList) {
        if (!rn || /[/,]|\band\b|\bwith\b|\bcombinations?\b/i.test(rn)) continue
        const nRn = norm(rn)
        const rnRoot = stripEnSalts(rn)
        const matchesWho = whoEnNormSet.has(nRn) || (rnRoot && whoEnNormSet.has(rnRoot))
        const esHeuristic = enToEsHeuristic(rn)
        const matchesEs =
          Boolean(nClean) &&
          (nRn === nClean ||
            nRn === nBaseClean ||
            esHeuristic === nBaseClean ||
            (isSafeSoftStem(esRoot) && esHeuristic === esRoot))
        if (matchesWho || matchesEs || isSingleCleanIn) {
          accepted.push(rn)
        }
      }
      return accepted
    }

    for (const e of aempsRaw) {
      const baseCleanName = stripParenVit(e.cleanName)
      const nClean = norm(e.cleanName)
      const nBaseClean = norm(baseCleanName)
      const esRoot = stripEsSalts(baseCleanName)
      const tokKey = canonicalTokenKey(baseCleanName)
      const rx = rxMap[e.code]
      const acceptedRxNames = filterCleanRxNames(rx, nClean, nBaseClean, esRoot)
      const saltAnion = extractSaltAnion(baseCleanName)
      const isSpeciesSpecific = /(bovin|porcin|salmon|humana|horse|rabbit|racemic|levogir)/i.test(
        baseCleanName,
      )

      let targetId =
        existingAtcToId.get(e.code) ||
        existingAllNameToId.get(nClean) ||
        existingAllNameToId.get(nBaseClean) ||
        aempsNameToExistingId.get(nClean) ||
        aempsNameToExistingId.get(nBaseClean) ||
        (isSafeSoftStem(esRoot) ? existingNameWithAtcToId.get(esRoot) : undefined)

      if (!targetId && e.code === 'C09DX04') targetId = 'sacubitrilo-valsartan'

      if (!targetId && acceptedRxNames.length > 0) {
        for (const rn of acceptedRxNames) {
          const nRn = norm(rn)
          const rnBase = stripEnSalts(rn)
          targetId =
            existingAllNameToId.get(nRn) ||
            (isSafeSoftStem(rnBase) ? existingNameWithAtcToId.get(rnBase) : undefined)
          if (targetId) break
        }
      }
      if (!targetId) {
        targetId = spanishNameToDrugId.get(nClean) || spanishNameToDrugId.get(nBaseClean)
      }
      if (!targetId && tokKey) {
        targetId = tokenKeyToDrugId.get(tokKey)
      }
      if (!targetId && !isSpeciesSpecific && rx?.whoEn?.length === 1) {
        const whoNorm = norm(stripParenVit(rx.whoEn[0]))
        if (whoNorm && !/[/,]|\band\b|\bwith\b/i.test(whoNorm)) {
          targetId = whoEnToDrugId.get(`${whoNorm}::${saltAnion}`)
        }
      }

      let entry
      if (targetId && drugsMap.has(targetId)) {
        entry = drugsMap.get(targetId)
      } else {
        const canonicalNameForId =
          baseCleanName.length >= 3 && !isSpeciesSpecific ? baseCleanName : e.cleanName
        const newId = targetId || slugify(canonicalNameForId)
        if (!newId || newId.length < 3) continue
        const existingObj = existingDrugs.get(newId)
        entry = getOrCreateDrug(
          newId,
          existingObj ? existingObj.inn : formatDisplay(canonicalNameForId),
          Boolean(existingObj),
          existingObj?.isCore || false,
        )
      }

      if (!entry.isCore) entry.atcCodes.add(e.code)
      atcToDrugId.set(e.code, entry.id)
      spanishNameToDrugId.set(nClean, entry.id)
      spanishNameToDrugId.set(nBaseClean, entry.id)
      if (tokKey && !tokenKeyToDrugId.has(tokKey)) tokenKeyToDrugId.set(tokKey, entry.id)
      if (!isSpeciesSpecific && rx?.whoEn?.length === 1) {
        const whoNorm = norm(stripParenVit(rx.whoEn[0]))
        if (whoNorm && !/[/,]|\band\b|\bwith\b/i.test(whoNorm) && !whoEnToDrugId.has(`${whoNorm}::${saltAnion}`)) {
          whoEnToDrugId.set(`${whoNorm}::${saltAnion}`, entry.id)
        }
      }
      claimPrimary(entry.id, entry.id)
      claimPrimary(entry.inn, entry.id)

      if (e.code === 'C09DX04') {
        for (const s of ['Sacubitrilo', 'Sacubitril', 'Valsartán y sacubitrilo', 'Sacubitril / Valsartan']) {
          entry.exactSyns.add(s)
        }
      } else {
        entry.exactSyns.add(formatDisplay(e.cleanName))
        if (nBaseClean !== nClean && baseCleanName.length >= 4) {
          entry.exactSyns.add(formatDisplay(baseCleanName))
        }
        if (esRoot !== nBaseClean && isSafeSoftStem(esRoot)) {
          entry.softSyns.add(formatDisplay(esRoot))
        }
        entry.roots.add(nClean)
        entry.roots.add(nBaseClean)
        if (isSafeSoftStem(esRoot)) entry.roots.add(esRoot)
      }

      for (const rn of acceptedRxNames) {
        const rnClean = stripParenVit(rn)
        entry.exactSyns.add(formatDisplay(rnClean))
        const enRoot = stripEnSalts(rnClean)
        if (enRoot !== norm(rnClean) && isSafeSoftStem(enRoot)) {
          entry.softSyns.add(formatDisplay(enRoot))
        }
        entry.roots.add(norm(rnClean))
        if (isSafeSoftStem(enRoot)) entry.roots.add(enRoot)
        // Authoritative 1-word exact RxNorm IN (e.g. "lithium" on N05AN01) belongs primarily to single-word INN
        if (norm(entry.inn).split(' ').length === 1 && norm(rnClean) === enRoot) {
          claimPrimary(rnClean, entry.id)
        }
      }

      const bridge = ES_EN_BRIDGE[norm(entry.inn)] || ES_EN_BRIDGE[slugify(entry.inn).replace(/-/g, ' ')]
      if (bridge) {
        for (const b of bridge) {
          entry.exactSyns.add(b)
          entry.roots.add(norm(b))
          claimPrimary(b, entry.id)
        }
      }
    }

    const knownToDrugId = new Map(existingAllNameToId)
    for (const d of drugsMap.values()) {
      for (const n of [d.id, d.inn, ...d.exactSyns, ...d.roots]) {
        const k = norm(n)
        if (k && !knownToDrugId.has(k)) knownToDrugId.set(k, d.id)
      }
    }

    const RX_FALLBACK_EXCLUDE_RE =
      /[/,]|\band\b|\bwith\b|\bcombinations?\b|\bother\b|\bvarious\b|\bincl\.|\bantitoxin\b|\bimmune\s+globulin\b|\bimmunoglobulin\b|\bfactor\s+[ivx0-9]+\b|\bcoagulation\b|\bvenom\b|\ballergen\b|\bvaccine\b|\btoxoid\b/i

    for (const [code, rx] of Object.entries(rxMap)) {
      if (aempsCodeSet.has(code)) continue
      if (/^[A-Z]\d{2}[A-Z]{2}9\d$/.test(code) || /^(?:J06|J07|V09|V10|V07|V01|D09)/.test(code)) {
        continue
      }
      if ((rx.whoEn || []).some((w) => RX_FALLBACK_EXCLUDE_RE.test(w))) continue
      const cleanRx = filterCleanRxNames(rx)
      const singleCleanIn = rx.rxIn?.length === 1 && rx.rxMin?.length === 0 ? rx.rxIn[0] : ''
      const enName = singleCleanIn || rx.whoEn?.[0] || ''
      if (!enName || RX_FALLBACK_EXCLUDE_RE.test(enName)) continue
      if (rx.rxMin?.length > 0 && rx.rxIn?.length === 0) continue
      if (enName.length > 45) continue

      const enRoot = stripEnSalts(enName)
      const esHeuristic = enToEsHeuristic(enName)
      const heuristicTokKey = canonicalTokenKey(esHeuristic)
      const targetId =
        existingAtcToId.get(code) ||
        knownToDrugId.get(norm(enName)) ||
        (isSafeSoftStem(enRoot) ? knownToDrugId.get(enRoot) : undefined) ||
        knownToDrugId.get(esHeuristic) ||
        knownToDrugId.get(esHeuristic.replace(/\s+/g, '-')) ||
        (heuristicTokKey ? tokenKeyToDrugId.get(heuristicTokKey) : undefined)

      let entry
      if (targetId && drugsMap.has(targetId)) {
        entry = drugsMap.get(targetId)
      } else {
        const newId = slugify(enName)
        if (!newId || newId.length < 3 || knownToDrugId.has(norm(newId))) continue
        entry = getOrCreateDrug(newId, formatDisplay(enName), false, false)
        claimPrimary(entry.id, entry.id)
        claimPrimary(entry.inn, entry.id)
      }

      if (!entry.isCore) entry.atcCodes.add(code)
      atcToDrugId.set(code, entry.id)
      for (const rn of new Set([enName, ...cleanRx])) {
        if (!rn || RX_FALLBACK_EXCLUDE_RE.test(rn)) continue
        entry.exactSyns.add(formatDisplay(rn))
        entry.roots.add(norm(rn))
        const rnRoot = stripEnSalts(rn)
        if (isSafeSoftStem(rnRoot)) {
          entry.softSyns.add(formatDisplay(rnRoot))
          entry.roots.add(rnRoot)
        }
      }
    }

    const rootToDrugIds = new Map()
    for (const d of drugsMap.values()) {
      for (const r of [...d.roots, ...[...d.roots].map(enToEsHeuristic)]) {
        if (!r || r.length < 4) continue
        if (INORGANIC_OR_RADICAL_WORDS.has(r) && !d.roots.has(r)) continue
        const pOwners = primaryOwned.get(r)
        if (pOwners && !pOwners.has(d.id)) continue
        if (!rootToDrugIds.has(r)) rootToDrugIds.set(r, new Set())
        rootToDrugIds.get(r).add(d.id)
      }
    }

    const labWords = loadAempsLabs(aempsDir)
    const rl = readline.createInterface({
      input: fs.createReadStream(path.join(aempsDir, 'Prescripcion.xml'), 'utf8'),
      crlfDelay: Infinity,
    })
    let inPresc = false
    let cur = {}
    for await (const line of rl) {
      const t = line.trim()
      if (t === '<prescription>') {
        inPresc = true
        cur = {}
        continue
      }
      if (!inPresc) continue
      if (t === '</prescription>') {
        inPresc = false
        if (
          cur.sitreg === '1' &&
          cur.generico === '0' &&
          cur.atc &&
          (cur.nroPactiv === '1' || cur.atc === 'C09DX04')
        ) {
          const drugId = atcToDrugId.get(cur.atc)
          const entry = drugId ? drugsMap.get(drugId) : null
          if (entry) {
            const brand = cleanBrandCandidate(cur.nomco, entry.roots, labWords, reservedComboNames, true)
            if (brand) addBrandScore(entry.aempsBrands, brand, cur.comer === '1' ? 50 : 20)
          }
        }
        continue
      }
      if (t.startsWith('<des_nomco>')) cur.nomco = t.slice(11, -12)
      else if (t.startsWith('<cod_sitreg>')) cur.sitreg = t.slice(12, -13)
      else if (t.startsWith('<sw_generico>')) cur.generico = t.slice(13, -14)
      else if (t.startsWith('<sw_comercializado>')) cur.comer = t.slice(19, -20)
      else if (t.startsWith('<nro_pactiv>')) cur.nroPactiv = t.slice(12, -13)
      else if (t.startsWith('<cod_atc>')) cur.atc = t.slice(9, -10)
    }

    const fda = JSON.parse(fs.readFileSync(fdaJsonPath, 'utf8'))
    const allowedCategories = new Set([
      'NDA',
      'ANDA',
      'BLA',
      'NDA AUTHORIZED GENERIC',
      'OTC MONOGRAPH DRUG',
      'OTC MONOGRAPH FINAL',
    ])
    for (const r of fda.results ?? []) {
      if (r.finished !== true) continue
      if (r.product_type !== 'HUMAN PRESCRIPTION DRUG' && r.product_type !== 'HUMAN OTC DRUG') continue
      if (!allowedCategories.has(r.marketing_category)) continue

      const dosageForm = String(r.dosage_form || '')
      const routes = Array.isArray(r.route) ? r.route.join(' ') : String(r.route || '')
      const isOtcMonograph = String(r.marketing_category).startsWith('OTC MONOGRAPH')
      if (/\b(?:DENTIFRICE|MOUTHWASH|RINSE|SOAP|SHAMPOO|STICK|WIPE|CLOTH|SWAB|CLEANSER|SCRUB|WASH|BAR)\b/i.test(dosageForm)) {
        continue
      }
      if (
        isOtcMonograph &&
        (/\b(?:PASTE|LOTION|CREAM|OINTMENT|GEL|SPRAY|FOIL|PATCH|SPONGE)\b/i.test(dosageForm) ||
          /\b(?:TOPICAL|CUTANEOUS|DENTAL|TRANSDERMAL)\b/i.test(routes))
      ) {
        continue
      }

      let entry = null
      if (Array.isArray(r.active_ingredients) && r.active_ingredients.length === 2) {
        const names = r.active_ingredients.map((a) => stripEnSalts(a.name || '')).sort()
        if (names[0] === 'sacubitril' && names[1] === 'valsartan') {
          entry = drugsMap.get('sacubitrilo-valsartan')
        }
      } else if (Array.isArray(r.active_ingredients) && r.active_ingredients.length === 1) {
        const ingRaw = r.active_ingredients[0]?.name || r.generic_name || ''
        const genRaw = r.generic_name || ''
        const candidates = [
          norm(ingRaw),
          stripEnSalts(ingRaw),
          enToEsHeuristic(ingRaw),
          norm(genRaw),
          stripEnSalts(genRaw),
          enToEsHeuristic(genRaw),
        ].filter((c) => c && c.length >= 4)

        const matchedIds = new Set()
        for (const candidate of candidates) {
          const ids = rootToDrugIds.get(candidate)
          if (ids) {
            for (const id of ids) matchedIds.add(id)
          }
        }
        if (matchedIds.size === 1) {
          entry = drugsMap.get([...matchedIds][0])
        }
      }

      if (!entry) continue
      const rawBrand = r.brand_name_base || r.brand_name || ''
      if (entry.id === 'dimeticona') {
        const isAntiGasOral =
          /\bORAL\b/i.test(routes) ||
          /simethicone|anti[\s-]?gas|gas[\s-]?x|phazyme/i.test(`${rawBrand} ${r.generic_name || ''}`)
        if (isAntiGasOral) {
          entry = drugsMap.get('siliconas')
          if (!entry) continue
        }
      }
      if (
        /sunscreen|toothpaste|dentifrice|shampoo|lip\s*balm|deodorant|antiperspirant|hand\s*sanitizer|body\s*wash|handwash|wet\s*wipes|anticavity|toothache|stool\s*softener|anti-?gas|anti-?diarrheal|pinworm|antispetic|parodontax/i.test(
          `${rawBrand} ${dosageForm}`,
        )
      ) {
        continue
      }

      if (Array.isArray(r.active_ingredients) && r.active_ingredients.length === 1) {
        const gClean = stripEnSalts(r.active_ingredients[0]?.name || '')
        if (
          isSafeSoftStem(gClean) &&
          !/\bunspecified\b/.test(gClean) &&
          !(entry.id === 'siliconas' && gClean === 'dimethicone') &&
          !/[/,]/.test(gClean) &&
          gClean.split(/\s+/).length <= 3
        ) {
          const pOwners = primaryOwned.get(gClean)
          if (!pOwners || pOwners.has(entry.id)) {
            entry.softSyns.add(formatDisplay(gClean))
          }
        }
      }

      const brand = cleanBrandCandidate(rawBrand, entry.roots, labWords, reservedComboNames, false)
      if (brand) {
        const isOriginator = r.marketing_category === 'NDA' || r.marketing_category === 'BLA'
        const startYear = Number.parseInt(String(r.marketing_start_date || '').slice(0, 4), 10)
        let legacyBonus = 0
        if (Number.isFinite(startYear) && startYear > 1950) {
          if (startYear <= 2005) legacyBonus = 25
          else if (startYear <= 2018) legacyBonus = 12
        }
        addBrandScore(entry.fdaBrands, brand, (isOriginator ? 60 : 15) + legacyBonus)
      }
    }

    const globalOwnerCounts = new Map()
    const registerOwner = (rawName, drugId) => {
      const k = norm(rawName)
      if (!k) return
      if (!globalOwnerCounts.has(k)) globalOwnerCounts.set(k, new Set())
      globalOwnerCounts.get(k).add(drugId)
    }

    for (const d of existingDrugs.values()) {
      for (const name of [d.id, d.inn, ...d.synonyms]) {
        registerOwner(name, d.id)
      }
    }

    const perDrugCandidates = new Map()
    for (const entry of drugsMap.values()) {
      const cands = new Map()
      const addCand = (str, skipPrimaryCollisionCheck = false) => {
        const k = norm(str)
        if (!k || k.length < 4) return
        if (reservedComboNames.has(k) || STOP_WORDS.has(k)) return
        if (!skipPrimaryCollisionCheck) {
          const pOwners = primaryOwned.get(k)
          if (pOwners && !pOwners.has(entry.id)) return
        }
        if (!cands.has(k)) cands.set(k, str)
      }

      if (!entry.isExisting) {
        addCand(entry.id, true)
        addCand(entry.inn, true)
      }
      for (const s of entry.exactSyns) addCand(s)
      for (const s of entry.softSyns) addCand(s)

      const sortBrands = (m) =>
        [...m.entries()].sort(
          (a, b) =>
            b[1].weight + b[1].count * 10 - (a[1].weight + a[1].count * 10) ||
            a[1].display.localeCompare(b[1].display),
        )
      const aList = sortBrands(entry.aempsBrands)
      const fList = sortBrands(entry.fdaBrands)
      const picked = []
      const seenBrandKeys = new Set()
      for (const b of aList.slice(0, 2)) {
        if (!seenBrandKeys.has(b[0])) {
          seenBrandKeys.add(b[0])
          picked.push(b[1].display)
        }
      }
      for (const b of fList.slice(0, 2)) {
        if (!seenBrandKeys.has(b[0])) {
          seenBrandKeys.add(b[0])
          picked.push(b[1].display)
        }
      }
      for (const b of [...aList.slice(2), ...fList.slice(2)]) {
        if (picked.length >= 4) break
        if (!seenBrandKeys.has(b[0])) {
          seenBrandKeys.add(b[0])
          picked.push(b[1].display)
        }
      }
      for (const brand of picked) addCand(brand)

      perDrugCandidates.set(entry.id, cands)
      for (const k of cands.keys()) registerOwner(k, entry.id)
    }

    const finalRows = []
    for (const entry of [...drugsMap.values()].sort((a, b) => a.id.localeCompare(b.id))) {
      if (entry.atcCodes.size === 0) continue
      const cands = perDrugCandidates.get(entry.id)
      const existingSet = new Set()
      if (entry.isExisting) {
        const ex = existingDrugs.get(entry.id)
        for (const n of [ex.id, ex.inn, ...ex.synonyms]) existingSet.add(norm(n))
      }

      const innKey = norm(entry.inn)
      const idKey = norm(entry.id)
      if (!entry.isExisting) {
        const innOwners = globalOwnerCounts.get(innKey)
        if (innOwners && innOwners.size > 1) {
          continue
        }
      }

      const synonyms = []
      for (const [k, disp] of cands.entries()) {
        if (k === innKey || k === idKey || existingSet.has(k)) continue
        const owners = globalOwnerCounts.get(k)
        if (owners && owners.size === 1 && owners.has(entry.id)) {
          synonyms.push(disp)
        }
      }

      if (entry.isExisting && synonyms.length === 0) {
        const exAtcs = new Set(existingDrugs.get(entry.id).atcCodes)
        if (![...entry.atcCodes].some((c) => !exAtcs.has(c))) continue
      }

      finalRows.push([entry.id, entry.inn, synonyms, [...entry.atcCodes].sort()])
    }

    const output = [
      `import type { DrugEntry } from '../types'`,
      '',
      '// Generado automáticamente desde fuentes públicas abiertas (AEMPS Nomenclátor, openFDA NDC, NLM RxNav/RxClass).',
      '// Ejecutar `node scripts/build-extended-pharma.mjs` desde app/ para regenerar de forma reproducible.',
      '',
      'type ExtendedDrugRow = readonly [',
      '  id: string,',
      '  inn: string,',
      '  synonyms: readonly string[],',
      '  atcCodes: readonly string[],',
      ']',
      '',
      'const EXTENDED_DRUG_ROWS: readonly ExtendedDrugRow[] = [',
      ...finalRows.map((row) => `  ${JSON.stringify(row)},`),
      ']',
      '',
      'export const EXTENDED_PHARMA_DRUGS: readonly DrugEntry[] = EXTENDED_DRUG_ROWS.map(',
      '  ([id, inn, synonyms, atcCodes]) => ({',
      '    id,',
      '    inn,',
      '    atcCodes: [...atcCodes],',
      '    synonyms: [...synonyms],',
      '    cypRoles: [],',
      '    acbScore: 0,',
      '    indications: [],',
      '    coverage: {',
      '      hasStructuredIndications: false,',
      '      hasCypProfile: false,',
      '    },',
      '    provenance: {',
      "      source: 'external_pack',",
      '    },',
      '  }),',
      ')',
      '',
    ].join('\n')

    fs.writeFileSync(outputPath, output, 'utf8')
    const bytes = Buffer.byteLength(output, 'utf8')
    console.log(
      `[build-extended-pharma] Generated ${finalRows.length} drugs (${bytes} bytes) -> ${path.relative(appRoot, outputPath)}`,
    )
    return { count: finalRows.length, bytes, outputPath }
  } finally {
    if (!useCache && fs.existsSync(workDir)) {
      fs.rmSync(workDir, { recursive: true, force: true })
    }
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const useCache = process.argv.includes('--cache')
  buildExtendedPharma({ useCache }).catch((err) => {
    console.error('[build-extended-pharma] Error:', err)
    process.exit(1)
  })
}
