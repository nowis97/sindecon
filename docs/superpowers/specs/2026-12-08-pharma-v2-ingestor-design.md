# Ampliación del Catálogo Farmacoterapéutico (Core Pack v2), Caché Dexie, Proxy CIMA e Ingestión Online

**Fecha:** 2026-12-08  
**Base:** `master` (`v1.10.0` / `f187130`)  
**Enfoque:** Core Pack v2 modular en `app/src/domain/pharma/packs/` + seguridad clínica tri-estado + persistencia local derivada en `KbDatabase` `version(7)` + proxy CORS autenticado `/api/pharma/cima/[[path]]` + ingestión online explícita e importador CSV ISP Chile en `PharmaCheckModal`.

---

## 1. Objetivos y Principios

1. **Ampliación clínica real del catálogo offline (`Core Pack v2`):** cubrir los fármacos, combinaciones a dosis fijas, interacciones DDI/CYP/PGP/QTc, carga anticolinérgica (ACB), criterios STOPP/START v3 / Beers 2023 y reglas por condición más frecuentes en **Urgencia/UCI/Medicina Interna**, **APS/Crónicos/Salud Mental** e **Infectología/Antimicrobianos** en Chile, manteniendo **0 restricciones `NC`** (solo fuentes abiertas y dominio público).
2. **Extensibilidad local e ingestión bajo demanda (`Subproyecto 2`):** conectar `OnlineIngestor` y `parseIspChileCsv` a IndexedDB (`Dexie v7`) manteniendo prioridad absoluta del Core Pack curado (`mergeCatalogWithIngested`), con disparos de red estrictamente **manuales por acción explícita del clínico** (nunca en `onChange` mientras teclea).
3. **Seguridad clínica y transparencia:**
   - Eliminar el falso negativo de cobertura en `Embarazo` y `Lactancia` convirtiéndolos en controles tri-estado (`No evaluado / Sí / No`).
   - Asistir la corrección de errores tipográficos sin adivinar (`"¿Quisiste decir…?"` clickeable, nunca auto-resuelto).
   - Mostrar la monografía clínica (`indications`, `posology`, `contraindications`, `interactions`, `referenceUrl`) cuando exista en Core Pack o fuentes ingeridas.
   - Mantener cero PII en sesiones y cero contaminación de respaldos personales (`.zip` / `syncEngine`).

---

## 2. Core Pack v2 Modular (`app/src/domain/pharma/packs/`)

### 2.1 Estructura de módulos

Para evitar que [corePack.ts](../../../app/src/domain/pharma/corePack.ts) supere las ~2.000 líneas en un único archivo, los datos curados se reorganizan en submódulos bajo `app/src/domain/pharma/packs/`, preservando íntegramente el contrato público existente (`CORE_PHARMA_CATALOG` y `createCoreCatalogIndex`):

- `packs/hivInfectious.ts`: núcleo VIH/TARV + TBC (del v1) + ampliación Infectología/Antimicrobianos (`amoxicilina-clavulanico`, `ciprofloxacino`, `levofloxacino`, `azitromicina`, `trimetoprim-sulfametoxazol`, `itraconazol`, `metronidazol`, `nitrofurantoina`) + combinaciones (`Evotaz` = `atazanavir` + `cobicistat`, `amoxicilina-clavulanico`, `cotrimoxazol`) y reglas (`pk-boost-atv-cobi`, prolongación QTc macrólidos/fluoroquinolonas, inducción/inhibición de azoles, contraindicación `nitrofurantoina` con `eGFR < 30`, inhibición CYP2C9 cotrimoxazol + warfarina).
- `packs/acuteInternal.ts`: Urgencias, Cardiología y Medicina Interna (`warfarina`, `acido-acetilsalicilico`, `ketorolaco`, `dexametasona`, `prednisona`, `fenitoina`, `amiodarona`, `espironolactona`, `furosemida`, `digoxina`, `cationes-polivalentes` [hierro/calcio/antiácidos Al-Mg], `acetaminofen` [paracetamol], `pantoprazol`, `apixaban`).
- `packs/chronicMental.ts`: APS, Crónicos y Salud Mental en Chile (`glibenclamida`, `insulina-nph`, `insulina-cristalina`, `levotiroxina`, `sertralina`, `fluoxetina`, `quetiapina`, `haloperidol`, `tramadol`, `valproato`, `lorazepam`).
- `packs/rules.ts`: `pairRules`, `conditionRules`, `startRules`, `duplicationGroups` (`ISRS` `N06AB`, `IBP` `A02BC`, `estatinas` `C10AA`, `AINEs` `M01A`, `IECA/ARA-II` `C09`, `sulfonilureas` `A10BB`, `corticoides sistémicos` `H02AB`) y `duplicationExceptions`.
- `corePack.ts`: ensambla `CORE_PHARMA_CATALOG` (`version: '2.0.0-core'`, ampliando de 36 a ~70+ fármacos curados y 10+ combinaciones) a partir de los submódulos y expone `createCoreCatalogIndex()`.

### 2.2 Condiciones clínicas (`conditions.ts`)

Ampliar `PHARMA_CONDITION_OPTIONS` en [conditions.ts](../../../app/src/domain/pharma/conditions.ts) manteniendo estricto acoplamiento al catálogo (el test existente verifica que todo código esté respaldado por indicaciones o reglas del Core Pack), agregando códigos clínicos cubiertos por v2 como:
- `atrial_fibrillation` (`Fibrilación auricular / anticoagulación`)
- `hypothyroidism` (`Hipotiroidismo`)
- `psychosis` (`Psicosis / agitación`)
- `uti` (`Infección urinaria`)

### 2.3 Aislamiento del dominio

Todo bajo `app/src/domain/pharma/` permanece 100% puro, síncrono en resolución/evaluación y libre de importaciones de `react`, `dexie`, `db/`, `components/`, `hooks/` o APIs del DOM.

---

## 3. Seguridad Clínica, Sugerencias Difusas y Monografías

### 3.1 `Embarazo` y `Lactancia` en 3 estados

- **Dominio (`input.ts`):** cambiar `PatientContextParts.pregnant` y `PatientContextParts.breastfeeding` de `boolean` a `PharmaTriState = '' | 'yes' | 'no'`:
  - `''` → `undefined` en `clinicalFlags` (no evaluado; `describeUncoveredRules` reporta reglas como `Sin embarazo:` o `Sin lactancia:`).
  - `'yes'` → `true`.
  - `'no'` → `false` (explícitamente descartado; no genera falso pendiente en `describeUncoveredRules`).
- **UI (`PharmaCheckModal.tsx`):** reemplazar los checkboxes por dos `<select>` compactos (`No evaluado`, `Sí`, `No`) con `data-testid="pharma-pregnant-select"` y `data-testid="pharma-breastfeeding-select"`. Inicializan en `''` (`No evaluado`).

### 3.2 Sugerencias difusas offline (`"¿Quisiste decir…?"`)

- **Dominio (`input.ts`):** agregar `suggestClosestMedications(query: string, catalogIndex: CatalogIndex, limit?: number): PharmaSuggestion[]` usando distancia de Damerau-Levenshtein / Levenshtein acotada sobre textos normalizados (`>= 3` caracteres, tolerando 1–2 ediciones según largo), deduplicada por fármaco/combinación y sin mutar la resolución.
- **UI (`PharmaMedicationPicker.tsx`):** bajo cada entrada en `pharma-unresolved-list`, calcular candidatos cercanos y mostrarlos como botones clickeables (`Quizás quisiste decir: [Metformina]`) que llaman directamente a `onEditUnresolved(originalQuery, candidate.label)`. **Nunca** se auto-seleccionan.
- **Navegación con teclado y accesibilidad:**
  - En el buscador `pharma-medication-input`, `ArrowDown` / `ArrowUp` mueven un índice activo dentro de `pharma-suggestions`; `Enter` con sugerencia activa selecciona esa sugerencia, y sin sugerencia activa agrega el texto escrito.
  - Pasar `titleId="pharma-check-modal-title"` a `BaseModal` en `PharmaCheckModal.tsx` para anunciar correctamente `aria-labelledby`.
  - Botón secundario `"Copiar resumen"` en el footer de `PharmaCheckModal.tsx` que genera texto plano anónimo (esquema resuelto, alertas críticas/altas, coberturas pendientes) vía `navigator.clipboard.writeText` con confirmación visual efímera.

### 3.3 Visor de monografía clínica

- Tanto en fármacos del Core Pack (si tienen `monographText`) como en fármacos ingeridos desde CIMA AEMPS o openFDA (`provenance.source`, `provenance.referenceUrl`, `monographText`), permitir inspeccionar su ficha sin salir del modal:
  - Cada chip resuelto en `PharmaMedicationPicker` que tenga `monographText` o `referenceUrl` (o cada fármaco ingerido) muestra un botón accesible de detalle (`Ver ficha`) que abre un panel colapsable/tarjeta dentro de `PharmaCheckModal` mostrando: DCI, códigos ATC, fuente (`CIMA AEMPS`, `openFDA`, `RxClass`, `ISP Chile`, `Core`), secciones disponibles (`indicaciones`, `posología`, `contraindicaciones`, `interacciones`) y enlace externo seguro (`target="_blank" rel="noopener noreferrer"`).

---

## 4. Caché Local en Dexie `version(7)` (`app/src/db/pharmaCatalog.ts`)

### 4.1 Esquema `KbDatabase` (`app/src/db/db.ts`)

Agregar `version(7)` conservando intactas versiones 1–6:

```ts
pharma_drugs: 'id, inn, *atcCodes',
pharma_combinations: 'id, displayName',
```

- `pharma_drugs` almacena `DrugEntry` ingeridos/importados.
- `pharma_combinations` almacena `CombinationProduct` importados (p. ej. desde CSV del ISP Chile).

### 4.2 Política de sincronización y backups

Igual que `search_chunks`:
- **Excluidas** de `exportImport.ts` (respaldos `.zip`) y `syncEngine.ts` (Google Drive), porque son datos públicos de referencia derivables/importables localmente y no apuntes del usuario.

### 4.3 Servicio `app/src/db/pharmaCatalog.ts`

- Implementa `createDexiePharmaCatalogStore(): CatalogStore & { loadCombinations: () => Promise<CombinationProduct[]>; saveIngestedBatch: (batch: { drugs: DrugEntry[]; combinations: CombinationProduct[] }) => Promise<void>; clearCache: () => Promise<void>; countCached: () => Promise<{ drugs: number; combinations: number }> }`.
- Cuando `saveIngestedBatch` guarda una `CombinationProduct` cuyos `componentDrugIds` aún no existan ni en `CORE_PHARMA_CATALOG` ni en `pharma_drugs`, genera entradas mínimas (`provenance: { source: 'isp_cens' }`, `coverage: { hasStructuredIndications: false, hasCypProfile: false }`) para que `expandCombination` nunca descarte componentes importados.
- Función `loadMergedCatalogIndex()` que lee `pharma_drugs` y `pharma_combinations`, construye un catálogo ingerido y ejecuta `mergeCatalogWithIngested(CORE_PHARMA_CATALOG, ingested)` garantizando que los campos curados de Core Pack (`cypRoles`, `acbScore`, `indications`, `qtRisk`, reglas) **nunca** sean sobrescritos.

---

## 5. Proxy CORS `/api/pharma/cima/[[path]]` e Ingestión Explícita

### 5.1 Cloudflare Pages Function (`app/functions/api/pharma/cima/[[path]].ts`)

Conecta `OnlineIngestor({ cimaProxyBaseUrl: '/api/pharma/cima' })` sin modificar el contrato de `ingestor.ts`:
- `ingestor.ts` llama a `${cimaBase}/medicamentos?nombre=...` y `${cimaBase}/medicamento?nregistro=...`.
- La Pages Function captura la subruta (`params.path`):
  1. **Autenticación:** exige sesión Google verificada mediante `readAuthSessionCookie` (idéntico a [decks.ts](../../../app/functions/api/decks.ts)); si no hay cookie válida o falta `OAUTH_COOKIE_SECRET`, responde `401`.
  2. **Rate limiting opcional:** cuando `DECKS_DB` (D1) está enlazado, reutiliza un límite por minuto/hora para evitar abuso del upstream AEMPS.
  3. **Allowlist estricta anti-SSRF:** solo permite exactamente dos subrutas:
     - `medicamentos`: exige query `nombre` no vacía (`<= 120` chars) y reenvía únicamente `https://cima.aemps.es/cima/rest/medicamentos?nombre=...`.
     - `medicamento`: exige query `nregistro` alfanumérica (`^[A-Za-z0-9_-]{1,32}$`) y reenvía únicamente `https://cima.aemps.es/cima/rest/medicamento?nregistro=...`.
     - Cualquier otra ruta o parámetro sospechoso devuelve `400`.
  4. **Timeout y propagación de error:** timeout `8000 ms`, cabecera `Accept: application/json`, cache corta segura o `no-store`, devolviendo `502` si AEMPS falla.
- **Desarrollo local:** `vite.config.ts` no expone proxy abierto sin autenticación; el proxy real se valida mediante tests unitarios del handler (`functions/api/pharma/cima.test.ts`), `wrangler pages dev` y mocks `page.route` en Playwright E2E. En ejecución sin sesión Google (`401` o `404` de dev), el cliente degrada de forma segura consultando RxNorm/openFDA y mostrando un aviso explícito.

### 5.2 Flujo en UI (`PharmaCheckModal` y `PharmaMedicationPicker`)

1. **Carga inicial al abrir modal:** carga `CORE_PHARMA_CATALOG` síncrono de inmediato (cero bloqueo de UI) y en paralelo hidrata `pharma_drugs` + `pharma_combinations` desde Dexie en memoria para fusionarlos con `mergeCatalogWithIngested`.
2. **Búsqueda online explícita por entrada no reconocida:**
   - En `pharma-unresolved-list`, junto a `"Corregir"`, mostrar un botón `"Buscar online"` (deshabilitado mientras esté en curso o si `navigator.onLine === false`).
   - Al pulsarlo, invoca `onlineIngestor.ingestDrug(originalQuery, store)`:
     - Si `status === 'ok' | 'partial'` y devuelve `drugEntry`: recarga el índice fusionado desde Dexie; el término pasa automáticamente de `unresolved` a `resolved` (con `coverageWarnings` si no tiene perfil CYP/indicaciones estructuradas, nunca silenciando riesgos desconocidos).
     - Si CIMA devolvió HTTP `401` (usuario usando PIN local sin cuenta Google): muestra aviso clínico claro *"CIMA AEMPS requiere iniciar sesión con Google; se consultaron RxNorm y openFDA"* (si alguno aportó datos, el fármaco igual se guarda como `'rxclass'` / `'openfda'`).
     - Si `not_found` o error de red: muestra mensaje contextual sin alterar el resto de la sesión.
3. **Importador CSV ISP Chile + estado del caché:**
   - Botón discreto en la barra superior de medicación (`Importar CSV ISP`) conectado a `<input type="file" accept=".csv,text/csv">`. Lee el archivo localmente con `File.text()`, ejecuta `parseIspChileCsv`, guarda fármacos y combinaciones válidas en Dexie, refresca el catálogo fusionado y reporta `"X fármacos y Y combinaciones importadas (Z filas omitidas)"`.
   - Indicador compacto `"Caché local: N fármacos · M combos"` con botón `"Limpiar caché"` cuando `N + M > 0`.

---

## 6. Verificación y Criterios de Éxito

1. **Dominio puro (`vitest`):**
   - `corePack.test.ts` ampliado verificando integridad referencial de todos los ~70+ fármacos, 10+ combinaciones, códigos de `PHARMA_CONDITION_OPTIONS`, reglas `pairRules`/`conditionRules`/`startRules` (warfarina + amiodarona/cotrimoxazol/AINE, atazanavir + cobicistat PK boost vs simvastatina, fluoroquinolona + amiodarona QTc, nitrofurantoína con eGFR < 30, hierro + levotiroxina/dolutegravir, etc.).
   - `input.test.ts` ampliado para `PharmaTriState` (`''` → `undefined`, `'yes'` → `true`, `'no'` → `false`) y `suggestClosestMedications` (typos, límite, cero auto-resolución).
   - `coverage.test.ts` verificando que embarazo/lactancia en `''` sí emiten alerta `Sin embarazo:` / `Sin lactancia:`.
2. **DB Dexie (`fake-indexeddb`):**
   - `pharmaCatalog.test.ts` probando `version(7)`, `CatalogStore.load`/`saveDrugEntry`, `saveIngestedBatch`, prioridad del Core Pack sobre entradas cacheadas, `clearCache` y exclusión explícita de `exportImport.test.ts` (`.zip`).
3. **Cloudflare Pages Function (`vitest`):**
   - `functions/api/pharma/cima.test.ts` probando `401` sin cookie Google, `400` en rutas/parámetros fuera de allowlist, `502` ante fallo upstream, rate-limit y reenvío válido de `/medicamentos` y `/medicamento`.
4. **UI y E2E (`PharmaCheckModal.test.ts` + `e2e/pharma-check.spec.ts`):**
   - Contratos `renderToStaticMarkup` para selectores tri-estado, sugerencias difusas, visor de monografía, botón `"Buscar online"` e importador CSV.
   - Playwright E2E con `page.route` simulando respuestas CIMA/RxNorm/openFDA + importación real de archivo CSV ISP + estado tri-estado de embarazo.
5. **Checks globales:** `npm test`, `npm run lint` (`0` errores) y `npm run build` (`tsc -b && vite build` exit `0`).
