# Catálogo Farmacoterapéutico Extendido Masivo (RxClass WHO ATC + AEMPS CIMA + openFDA NDC) con Carga Lazy

**Fecha:** 2026-12-08  
**Base:** `master` (`v1.12.0` / `cf687d9`)  
**Enfoque:** Generador reproducible offline/build-time (`app/scripts/build-extended-pharma.mjs`) alimentado por `RxNav/RxClass` (WHO ATC), `AEMPS CIMA Nomenclátor` (`prescripcion.zip`) y `openFDA NDC` (`drug-ndc-0001-of-0001.json.zip`, CC0), emitiendo un pack tabular (`app/src/domain/pharma/packs/extendedCatalog.ts`) cargado de forma diferida vía `import()` dinámico en `PharmaCheckModal`, sin engordar `index.js` ni mezclar datos estáticos con la caché Dexie v7.

---

## 1. Objetivos y Alcance

1. **Escala clínica masiva offline (~2.500–3.800 principios activos):** ampliar el universo resoluble en SINDECON desde los `278` fármacos actuales hasta cubrir prácticamente todo el vademécum humano internacional vigente (biológicos, iSGLT2, ARNI, GLP-1, DOACs, oncológicos, inmunomoduladores, dermatológicos, oftalmológicos, vacunas/antivirales, etc.) con código **WHO ATC** y sinónimos bilingües (español + inglés + marcas representativas).
2. **Cero impacto en arranque (`index.js`) y funcionamiento 100% offline:** usar `import()` dinámico para emitir un chunk JS separado precacheado automáticamente por Workbox/PWA, cargado en segundo plano al abrir `PharmaCheckModal` sin requerir botones manuales de descarga ni conexión en guardia.
3. **Prioridad clínica preservada e higiene estricta:**
   - Jerarquía de fusión invariable: **`Core Pack v3` (`source: 'core'`) > `ISP Chile` (`source: 'isp_cens'`) > `Pack Extendido` (`source: 'external_pack'`)**, con las consultas manuales en CIMA/RxNorm/FDA (`Dexie v7`) enriqueciendo encima (`monographText` / `referenceUrl`).
   - Sin nuevas dependencias npm, **0 restricciones `NC`** y cero falsas ambigüedades por marcas comerciales genéricas o cortas.

---

## 2. Pipeline Multi-Fuente y Calidad (`app/scripts/build-extended-pharma.mjs`)

### 2.1 Fuentes abiertas y extracción sin dependencias externas

El script Node ESM (`node app/scripts/build-extended-pharma.mjs`) usa `fetch` nativo y módulos estándar de Node (`node:zlib` + lector ZIP por cabeceras locales o `tar`/`unzip`) para combinar tres fuentes públicas:

1. **Columna vertebral WHO ATC (`RxNav / RxClass`):**
   - Descarga `https://rxnav.nlm.nih.gov/REST/rxclass/allClasses.json?classTypes=ATC1-4`.
   - Consulta por lotes (`concurrency <= 8` con reintento/timeout) los miembros de cada clase nivel 4 (`https://rxnav.nlm.nih.gov/REST/rxclass/classMembers.json?classId=<ATC4>&relaSource=ATC`), obteniendo conceptos `IN`/`PIN` y su código WHO ATC de nivel 4/5.
2. **DCI en español y marcas UE (`AEMPS CIMA Nomenclátor`):**
   - Descarga `https://listadomedicamentos.aemps.gob.es/prescripcion.zip` y extrae los diccionarios de principios activos (`DICCIONARIO_PRINCIPIOS_ACTIVOS.xml` / `Prescripcion.xml`).
   - Mapea denominaciones oficiales en español y nombres comerciales vigentes de prescripción al principio activo correspondiente (por código ATC o DCI normalizado).
3. **Nomenclatura EE.UU. y marcas internacionales (`openFDA NDC`, CC0):**
   - Descarga `https://download.open.fda.gov/drug/ndc/drug-ndc-0001-of-0001.json.zip` (`application/zip`).
   - Filtra estrictamente fármacos humanos vigentes (`finished: true`, `marketing_category` Rx/OTC autorizada; excluye `HOMEOPATHIC`, cosméticos, protectores solares básicos, diluyentes inertes y extractos alergénicos no farmacológicos).
   - Añade hasta un máximo acotado de **3–5 marcas comerciales distintas** por principio activo para mantener compacto el paquete.

### 2.2 Higiene de sinónimos, unificación ES/EN y detección de colisiones

1. **Unificación DCI bilingüe:** normalizar variantes ortográficas y sales frecuentes (`acetaminophen` ↔ `paracetamol`, `epinephrine` ↔ `adrenalina`/`epinefrina`, `albuterol` ↔ `salbutamol`, `-ole` ↔ `-ol`, `-prazole` ↔ `-prazol`, sales `-hydrochloride`/`clorhidrato`, `-sodium`/`sodico`) para consolidar sinónimos bajo un único `drugId`.
2. **Higiene de sinónimos comerciales:**
   - Exigir longitud normalizada `>= 4` caracteres.
   - Excluir tokens genéricos (`forte`, `plus`, `care`, `kids`, `daily`, `extra`, `ultra`, `max`, `infantil`, `adulto`, formas farmacéuticas y dosis).
   - **Cero colisiones inter-fármaco:** cualquier sinónimo candidato que aparezca bajo **2 o más `drugId` distintos** (o ya exista en `CORE_PHARMA_CATALOG` bajo otro principio activo) se descarta automáticamente antes de escribir el archivo, evitando inflar `ambiguous` en `resolveMedications`.
3. **Salida compacta (`app/src/domain/pharma/packs/extendedCatalog.ts`):**
   - Emite `EXTENDED_PHARMA_DRUGS` en formato tabular `[id, inn, synonyms, atcCodes]` (con `provenance: { source: 'external_pack' }`, `coverage: { hasStructuredIndications: false, hasCypProfile: false }`).
   - Excluye combinaciones multipartes (>1 ingrediente activo) que no correspondan a un principio activo único, delegando combinaciones comerciales complejas al catálogo curado/ISP para no crear falsos componentes.
   - Se commitea en el repositorio para garantizar builds determinísticos y 100% offline en Vite y Cloudflare Pages.

---

## 3. Carga *Lazy*, Rendimiento a Escala y Cambios de UI

### 3.1 Carga diferida sin contaminación de Dexie (`packs/extendedCatalog.ts` + `extendedLoader.ts` + `pharmaCatalog.ts`)

1. **Módulo puente `app/src/domain/pharma/extendedLoader.ts`:**
   - Exporta `loadExtendedPharmaDrugs(): Promise<readonly DrugEntry[]>` que realiza `await import('./packs/extendedCatalog')` una sola vez y cachea la promesa resuelta en memoria.
   - Permite a Vite emitir `extendedCatalog` en un chunk independiente precacheado por `vite-plugin-pwa`, dejando `0` bytes nuevos en el bundle inicial `index.js`.
2. **Fusión ordenada en [pharmaCatalog.ts](../../../app/src/db/pharmaCatalog.ts):**
   - `loadMergedCatalogIndex(store)` carga en paralelo `[loadExtendedPharmaDrugs(), store.load(), store.loadCombinations()]`.
   - Fusiona primero `mergeCatalogWithIngested(CORE_PHARMA_CATALOG, extendedDrugs)` (`Core v3` + `ISP Chile` ganan siempre sobre reglas, CYP/ACB/QT y `provenance`), y luego aplica encima `cachedDrugs` de Dexie `v7` (monografías CIMA/openFDA descargadas por el usuario).
3. **Preservación al limpiar caché online ([PharmaCheckModal.tsx](../../../app/src/components/pharma/PharmaCheckModal.tsx)):**
   - Al ejecutar `handleClearCache()`, tras vaciar Dexie `v7` se recarga el catálogo base + extendido (`loadMergedCatalogIndex(emptyOrClearedStore)`), sin perder los ~2.500–3.800 fármacos extendidos ni requerir cerrar/reabrir el modal.
   - Mostrar un indicador sutil (`isLoadingExtended`) únicamente mientras se resuelve el primer `import()` dinámico si el usuario abre el modal antes de que termine el chunk.

### 3.2 Escalabilidad de búsqueda y resolución (`input.ts` y `resolver.ts`)

1. **`suggestClosestMedications` ([input.ts](../../../app/src/domain/pharma/input.ts)):**
   - Antes de invocar `damerauLevenshtein(key, indexedName, maxDist)`, aplicar poda rápida por diferencia de longitud (`Math.abs(indexedName.length - key.length) > maxDist`) y coincidencia mínima de primer/último carácter o bigrama compartido cuando el diccionario supera `1.000` entradas, manteniendo respuestas `< 5 ms`.
2. **`findPartialDrugCandidates` ([resolver.ts](../../../app/src/domain/pharma/resolver.ts)):**
   - Cuando `key.includes(indexedName)` se evalúa sobre entradas cortas (`indexedName.length < 6`), exigir coincidencia por límite de palabra (`/(^|\s|-)${escaped}(\s|$|-)/`) en vez de subcadena libre, evitando falsos positivos por marcas comerciales de 4–5 letras contenidas dentro de otro término.

### 3.3 Etiqueta de fuente honesta en UI (`PharmaMedicationPicker.tsx`)

- En [PharmaMedicationPicker.tsx](../../../app/src/components/pharma/PharmaMedicationPicker.tsx):
  - Fármacos con `classifyDrugCoverage(drug) === 'atc_only'` siguen mostrando badge `ATC` y botón *"Buscar ficha de …"*.
  - Fármacos con `classifyDrugCoverage(drug) === 'name_only'` muestran `ISP` cuando `drug?.provenance.source === 'isp_cens'` y `EXT` cuando `drug?.provenance.source === 'external_pack'` (con tooltip *"Solo catálogo extendido; usa Buscar ficha para enriquecer"* si `onLookupOnline && !hasMonograph`).

---

## 4. Verificación

1. **Unitarios (`vitest`):**
   - `extendedCatalog.test.ts`: validar `EXTENDED_PHARMA_DRUGS.length >= 2000`, unicidad de `id`, formato WHO ATC válido cuando exista código, cero colisiones destructivas sobre `CORE_PHARMA_CATALOG` al fusionar con `mergeCatalogWithIngested`, y resolución de fármacos internacionales nuevos en español/inglés (`empagliflozina`, `sacubitrilo`, `semaglutida`, `rivaroxaban`, `dabigatran`, `adalimumab`).
   - `input.test.ts` y `resolver.test.ts`: validar poda en `suggestClosestMedications` y coincidencia por límite de palabra en `findPartialDrugCandidates`.
   - `pharmaCatalog.test.ts` y `PharmaCheckModal.test.ts`: validar orden `Core > ISP > Extended > Dexie`, persistencia del catálogo extendido tras `clearCache()`, y badge `EXT` para `external_pack` sin ATC.
2. **Build PWA (`npm run build`):**
   - Comprobar generación de un chunk JS separado para `extendedCatalog` sin absorberlo en `index-*.js`, y `tsc -b` + `oxlint` con `0` errores (`0` warnings en `pharma`).
3. **E2E (`playwright`, `app/e2e/pharma-check.spec.ts`):**
   - Verificar que al abrir `PharmaCheckModal` sin red se carga el chunk extendido y resuelve fármacos internacionales fuera de Core/ISP (ej. `Rivaroxaban` / `Semaglutida`) con badge `ATC` y reglas de clase (`B01A` en FA), manteniendo el test de `"Buscar online"` sobre un fármaco sintético no catalogado (p. ej. `farmacoxtest99` si fármacos previos como `dapagliflozina` quedan cubiertos por el catálogo extendido).
