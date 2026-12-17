# Diseño: Subproyecto 2 — Entrega Protegida 1-a-1 de Mazos Especiales EUNACOM (`eunacom` → `sindecon`)

**Fecha:** 2026-12-17  
**Repos involucrados:** `c:\Users\NOWIS\Documents\eunacom` (exportador D1) y `c:\Users\NOWIS\Documents\sindecon` (D1, Worker API y UI)  
**Precondición completada:** Subproyecto 1 (`v0.2.0` en `eunacom`) produjo `data/special_mcqs.db` con `460` ítems en estado `critic_passed` (`20` × `23` subáreas en `7` áreas EUNACOM).

---

## 1. Objetivo y Principios de Seguridad

Publicar el banco reescrito de `460` casos clínicos de opción múltiple (`a`–`e`) en **SINDECON** como **Mazos Especiales por Área**, con estudio interactivo de marcaje inmediato y justificaciones, bajo un modelo de **entrega online 1-a-1 protegida (`C + A`)**:

1. **Cero almacenamiento offline de enunciados ni respuestas:** JAMÁS se guardan preguntas, opciones, claves ni explicaciones en IndexedDB (`Dexie`), `localStorage`, `sessionStorage` ni caché del Service Worker (`Cache-Control: no-store, private` en todos los endpoints).
2. **Aislamiento total de `/api/decks/*` y `deck_cards`:** Los casos especiales viven en tablas D1 dedicadas (`special_mcqs`) y endpoints dedicados (`/api/special-mcqs/*`). Jamás se mezclan con `deck_cards` ni admiten descarga por bloques.
3. **Acceso restringido por identidad y allowlist (`fail-closed`):** Solo sesiones verificadas (Google OAuth o Passkey FIDO2 vía cookie HttpOnly `sindecon_auth_session`) cuyo email normalizado pertenezca a `SPECIAL_ALLOWED_EMAILS`. Si `SPECIAL_ALLOWED_EMAILS` está vacío o no configurado, el Worker deniega acceso (`403`).
4. **Entrega estricta 1-a-1 y validación diferida en servidor:** `POST /api/special-mcqs/next` entrega únicamente **1 caso** (`vignette` + `options` sin clave ni explicaciones) junto a un `attemptToken` firmado con HMAC-SHA256. Recién al enviar `POST /api/special-mcqs/answer`, el servidor verifica la firma, registra el intento y devuelve `correctOption`, `explanationCorrect` y `optionExplanations`.
5. **Cuota diaria estricta en servidor (`20` casos nuevos/día):** Límite de `20` casos únicos nuevos por día calendario de Chile (`America/Santiago`) por usuario. Re-revisar un caso ya visto ese mismo día no descuenta cuota adicional.
6. **Trazabilidad y disuasión en UI:** Marca de agua invisible con caracteres Zero-Width (`U+200B`/`U+200C`) embebida en servidor (`email + fecha`) dentro de `vignette` y `explanationCorrect`, watermark sutil visible (`email · YYYY-MM-DD`) en el modal, bloqueo CSS/DOM (`select-none`, interceptores `copy`/`cut`/`contextmenu`) y ocultamiento en impresión (`@media print`).

---

## 2. Arquitectura por Capas

### 2.1 Enfoque de UI elegido (Enfoque A)
- Se agrega una pestaña **`Casos Especiales`** dentro de `DecksModal.tsx` (junto a **`Mazos Clásicos`**).
- Al seleccionar una subárea (`Practicar`), `App.tsx` cierra `DecksModal` y abre un modal dedicado **`SpecialStudyModal.tsx`**, dejando `StudyModal.tsx` (flashcards SM-2 offline sobre `Dexie`) completamente intacto y sin riesgo de filtración de MCQs a almacenamiento local.
- Todo el estado de sesión especial vive exclusivamente en memoria de React (`useState`) y se descarta al cerrar el modal o cambiar de pregunta.

### 2.2 Parte 1 — Exportador y Seed SQL (`eunacom`)
- **Archivos:**
  - Crear `src/eunacom_etl/cards/special_d1_seed.py`
  - Modificar `src/eunacom_etl/cli.py` (comando `eunacom-etl publish-special-mcqs`)
  - Tests: `tests/test_special_d1_seed.py`
- **Contrato:**
  - Lee únicamente filas `WHERE status = 'critic_passed'` desde `special_mcqs.db` (`config.SPECIAL_MCQS_DB_PATH` por defecto, sobreescribible con `--special-db`).
  - Valida invariantes mínimas antes de emitir SQL (`options_json` con 5 strings, `correct_option` en `a..e`, `option_explanations_json` con 5 claves `a..e`).
  - Genera un archivo SQL idempotente (p. ej. `data/decks/special_mcqs_seed.sql`):
    - Actualiza/limpia solo la tabla de contenido `special_mcqs` (`DELETE FROM special_mcqs;` + `INSERT INTO special_mcqs ...` en bloques o filas individuales escapando comillas simples), **sin borrar `special_attempts` ni `special_daily_views`** para preservar el historial y cuota de los usuarios al republicar el banco.
    - Registra metadatos en `deck_meta` (`special_source_version`, `special_generated_at`, `special_count`) usando `INSERT INTO deck_meta ... ON CONFLICT(key) DO UPDATE SET value = excluded.value`.
- **Nota de seguridad de esquema:** Para no borrar intentos de usuarios con claves foráneas en `DELETE FROM special_mcqs;`, `special_attempts` y `special_daily_views` referencian `question_id INTEGER NOT NULL` sin `ON DELETE CASCADE`, o bien usan `INSERT INTO special_mcqs (...) ON CONFLICT(id) DO UPDATE SET ...` + `DELETE FROM special_mcqs WHERE id NOT IN (...)`. Usar `UPSERT` (`ON CONFLICT(id) DO UPDATE`) + limpieza de retirados garantiza idempotencia sin romper historial.

---

### 2.3 Parte 2 — Migración D1 y Variables de Entorno (`sindecon`)

Nueva migración `app/migrations/0003_special_mcqs.sql`:

```sql
-- Banco protegido de Casos Especiales EUNACOM (solo lectura desde API 1-a-1)
CREATE TABLE IF NOT EXISTS special_mcqs (
  id INTEGER PRIMARY KEY,
  area_id INTEGER NOT NULL,
  area TEXT NOT NULL,
  sub_area_id INTEGER NOT NULL,
  sub_area TEXT NOT NULL,
  question_title TEXT NOT NULL,
  vignette TEXT NOT NULL,
  options_json TEXT NOT NULL,
  correct_option TEXT NOT NULL,
  explanation_correct TEXT NOT NULL,
  option_explanations_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_special_mcqs_subarea
  ON special_mcqs (sub_area_id, id);

-- Historial mínimo de avance por usuario (sin almacenar enunciados en el navegador)
CREATE TABLE IF NOT EXISTS special_attempts (
  user_email TEXT NOT NULL,
  question_id INTEGER NOT NULL,
  attempts_count INTEGER NOT NULL DEFAULT 1,
  last_chosen TEXT NOT NULL,
  is_correct INTEGER NOT NULL,
  first_answered_at TEXT NOT NULL,
  last_answered_at TEXT NOT NULL,
  PRIMARY KEY (user_email, question_id)
);

CREATE INDEX IF NOT EXISTS idx_special_attempts_user
  ON special_attempts (user_email, last_answered_at);

-- Registro de casos únicos entregados por día (YYYY-MM-DD America/Santiago)
-- Evita cobrar doble cuota diaria si un usuario revisa un caso ya abierto hoy.
CREATE TABLE IF NOT EXISTS special_daily_views (
  day_key TEXT NOT NULL,
  user_email TEXT NOT NULL,
  question_id INTEGER NOT NULL,
  viewed_at TEXT NOT NULL,
  PRIMARY KEY (day_key, user_email, question_id)
);
```

**Variables en `WorkerEnv` (`app/worker.ts` y `app/functions/api/special-mcqs.ts`):**
- `DECKS_DB`: binding D1 existente (`sindecon-decks`).
- `OAUTH_COOKIE_SECRET`: secreto existente para verificar `sindecon_auth_session`.
- `SPECIAL_ALLOWED_EMAILS`: lista separada por comas de emails autorizados (comparación case-insensitive con `.trim().toLowerCase()`). Obligatoria para conceder acceso (`fail-closed`).
- `SPECIAL_TOKEN_SECRET`: secreto opcional para HMAC de `attemptToken` y cookie Turnstile; si falta, deriva una clave con dominio distinto (`SHA-256("special-mcq-v1:" + OAUTH_COOKIE_SECRET)`).
- `TURNSTILE_SECRET_KEY`: secreto opcional de Cloudflare Turnstile. Si existe (no vacío), el endpoint `/next` exige pase Turnstile válido; en desarrollo local sin esa variable, se omite la validación externa manteniendo la interfaz.
- Frontend (`import.meta.env.VITE_TURNSTILE_SITE_KEY`): si está definida, `DecksModal` carga el widget Turnstile antes de abrir práctica cuando aún no hay pase activo.

---

### 2.4 Parte 3 — Worker API `/api/special-mcqs/*` (`sindecon`)

En `app/worker.ts`, agregar despacho explícito antes de `/api/*` fallback:
`if (pathname === '/api/special-mcqs' || pathname.startsWith('/api/special-mcqs/')) return await handleSpecialMcqs({ request, env })`

Todos los endpoints bajo `/api/special-mcqs/*` ejecutan esta cadena común de seguridad:
1. Método HTTP exacto (`GET` para `/catalog`, `POST` para `/next` y `/answer`; `POST` además valida `validateSameOriginPost(request)` contra CSRF).
2. `DECKS_DB` y `OAUTH_COOKIE_SECRET` configurados (`503`/`500`).
3. Sesión válida mediante `readAuthSessionCookie(request, secret)` (`401 unauthorized`).
4. Correo del usuario incluido en `SPECIAL_ALLOWED_EMAILS` (`403 special_access_denied`).
5. Rate limit estándar usando `rate_limits` (`special:m:<email>`, máx. `60/min` → `429 Retry-After`).
6. Todas las respuestas usan `jsonResponse(..., { 'Cache-Control': 'no-store, private', 'Vary': 'Cookie' })`.

#### Contratos de endpoints

1. **`GET /api/special-mcqs/catalog`**
   - Agrega métricas de `special_mcqs` agrupadas por `(area_id, area, sub_area_id, sub_area)` + joins/conteo de `special_attempts` para `user_email` + conteo de `special_daily_views` del `dayKey` actual (`America/Santiago`).
   - Respuesta `200`:
     ```json
     {
       "areas": [
         {
           "areaId": 1,
           "area": "Medicina interna",
           "subareas": [
             { "subAreaId": 1, "subArea": "Cardiología", "total": 20, "answered": 3, "correct": 2 }
           ]
         }
       ],
       "quota": {
         "limit": 20,
         "usedToday": 4,
         "remainingToday": 16,
         "dayKey": "2026-12-17",
         "timeZone": "America/Santiago"
       },
       "turnstileRequired": true,
       "hasTurnstilePass": false
     }
     ```

2. **`POST /api/special-mcqs/next`**
   - Body: `{ subAreaId: number, excludeIds?: number[], turnstileToken?: string, reviewTodayOnly?: boolean }`
   - **Check Turnstile (si `TURNSTILE_SECRET_KEY` está configurada):**
     - Revisa cookie HttpOnly `sindecon_special_ts` (scope `/api/special-mcqs`, duración `1800s`, firmada con HMAC y ligada a `user.email`).
     - Si no tiene pase válido, exige `body.turnstileToken`, verifica contra `https://challenges.cloudflare.com/turnstile/v0/siteverify` (con `secret`, `response` e IP `CF-Connecting-IP` si existe) y, si es válido, adjunta `Set-Cookie: sindecon_special_ts=...`. Si falla o falta, responde `403 { error: 'turnstile_required' }`.
   - **Selección 1-a-1 de pregunta:**
     - Calcula `dayKey` en `America/Santiago` y consulta `usedToday = COUNT(*)` en `special_daily_views` para `(dayKey, user_email)`.
     - Consulta las preguntas de `subAreaId` excluyendo `excludeIds` (máximo 50 IDs para evitar re-mostrar el recién contestado dentro de la sesión actual), junto con si existen en `special_attempts` (para el usuario) y si existen en `special_daily_views` (hoy).
     - Si `usedToday >= 20`:
       - Busca primero entre casos de esa subárea que ya estén en `special_daily_views` hoy (permitiendo repasar lo de hoy sin gastar nueva cuota); si no hay ninguno en esa subárea o no quedan sin repetir en la sesión, devuelve `429 { error: 'daily_quota_reached', quota }`.
     - Si `usedToday < 20`:
       - Orden de prioridad: (1) nunca respondidas (`attempts` NULL), (2) respondidas con último resultado incorrecto (`is_correct = 0`), (3) respondidas correctas menos recientemente (`last_answered_at ASC`), con desempate estable o pseudoaleatorio por solicitud.
       - Si la elegida aún no estaba en `special_daily_views` para hoy, la inserta en `special_daily_views` (incrementando `usedToday` de forma atómica con `INSERT OR IGNORE`).
   - **Watermark y Token:**
     - Inserta zero-width watermark (`encodeZeroWidthWatermark(email, dayKey)`) tras la primera palabra de `vignette`.
     - Genera `attemptToken` = `base64url(JSON({ sub: email, qid, iat, exp: now + 1800_000 })) + "." + hmacSha256Hex`.
   - Respuesta `200`:
     ```json
     {
       "case": {
         "id": 10145,
         "area": "Medicina interna",
         "subArea": "Cardiología",
         "title": "Compromiso hemodinámico agudo con derrame pericárdico",
         "vignette": "Un\u200b... hombre de 61 años ...",
         "options": { "a": "...", "b": "...", "c": "...", "d": "...", "e": "..." },
         "watermarkLabel": "crisviera0506@gmail.com · 2026-12-17",
         "subareaProgress": { "answered": 2, "total": 20 }
       },
       "attemptToken": "...",
       "quota": { "limit": 20, "usedToday": 5, "remainingToday": 15, "dayKey": "2026-12-17", "timeZone": "America/Santiago" }
     }
     ```
   - **Garantía:** Jamás incluye `correctOption`, `explanationCorrect` ni `optionExplanations`.

3. **`POST /api/special-mcqs/answer`**
   - Body: `{ attemptToken: string, chosenOption: 'a' | 'b' | 'c' | 'd' | 'e' }`
   - Valida formato de `chosenOption`, firma HMAC en tiempo constante (`crypto.subtle.verify`), expiración `exp > Date.now()` y `payload.sub === session.user.email` (`400`/`403` si inválido o expirado).
   - Lee `correct_option`, `explanation_correct`, `option_explanations_json` para `payload.qid`.
   - Registra/actualiza en `special_attempts` (`ON CONFLICT(user_email, question_id) DO UPDATE SET attempts_count = attempts_count + 1, last_chosen = excluded.last_chosen, is_correct = excluded.is_correct, last_answered_at = excluded.last_answered_at`).
   - Embebe watermark invisible en `explanationCorrect` y devuelve `200`:
     ```json
     {
       "questionId": 10145,
       "isCorrect": true,
       "chosenOption": "a",
       "correctOption": "a",
       "explanationCorrect": "...",
       "optionExplanations": { "a": "...", "b": "...", "c": "...", "d": "...", "e": "..." }
     }
     ```

---

### 2.5 Parte 4 — Frontend UI (`DecksModal`, `SpecialStudyModal`, `App.tsx`, CSS)

1. **Cliente API puro (`app/src/domain/specialMcqsApi.ts`):**
   - Funciones tipadas (`fetchSpecialCatalog`, `fetchNextSpecialCase`, `submitSpecialAnswer`) usando `fetch(..., { credentials: 'same-origin', cache: 'no-store' })`. Cero imports de `db.ts` / Dexie.
2. **Pestaña `Casos Especiales` en `DecksModal.tsx`:**
   - Tabs en cabecera (`Mazos Clásicos` | `Casos Especiales`).
   - En `Casos Especiales`:
     - Muestra chip superior de cuota (`X / 20 casos nuevos restantes hoy`).
     - Maneja explícitamente estados `401` (botón `Iniciar sesión con Google` / `onLogin`), `403 special_access_denied` (aviso de cuenta no habilitada para mazos especiales) y `429 daily_quota_reached`.
     - Si `catalog.turnstileRequired && !catalog.hasTurnstilePass` y `VITE_TURNSTILE_SITE_KEY` está configurada, renderiza el widget Turnstile (cargando script de Cloudflare dinámicamente solo al abrir la pestaña) antes de habilitar `Practicar`.
     - Lista en acordeón colapsable las **7 áreas**; al expandir un área muestra sus subáreas con barra/conteo (`answered/total` y aciertos) + botón **`Practicar`** que invoca `onPracticeSpecialSubarea({ subAreaId, subArea, area, initialTurnstileToken })`.
3. **Modal de Estudio Clínico `SpecialStudyModal.tsx` (UI Opción A validada):**
   - Sin animación 3D flip ni botones SM-2.
   - Contenedor raíz con clase `.special-mcq-protected`, `select-none`, handlers `onCopy`, `onCut`, `onContextMenu` con `e.preventDefault()`, más banda superior discreta con `watermarkLabel` (`email · YYYY-MM-DD`) repetido suavemente en el encabezado/pie del caso.
   - En `app/src/index.css`:
     ```css
     @media print {
       .special-mcq-protected {
         display: none !important;
       }
     }
     ```
   - **Estado 1 (Respondiendo):** muestra `area · subArea`, título clínico, viñeta clínica limpia y 5 botones grandes móviles `A`–`E` táctiles.
   - **Estado 2 (Feedback tras responder `/answer`):**
     - Bloquea las opciones; pinta en **verde** la `correctOption` y en **rojo** la `chosenOption` si erró.
     - Muestra tarjetas abiertas inmediatamente debajo: **Por qué es correcta (`correctOption`)** y, si falló, **Por qué tu opción elegida (`chosenOption`) es incorrecta**.
     - Colapsa en `<details>` el bloque **`Ver los otros distractores y síntesis clínica`** con las explicaciones restantes y `explanationCorrect`.
     - Botón principal **`Siguiente caso →`** (pide el próximo caso con `excludeIds` acumulados de esta sesión en memoria). Si llega a cuota `429 daily_quota_reached`, ofrece mensaje claro y botón para repasar solo los vistos hoy o volver al catálogo.
4. **`App.tsx`:**
   - Añade estado en memoria `specialPracticeTarget` (`{ subAreaId, subArea, area, turnstileToken? } | null`), cierra `DecksModal` al pulsar `Practicar`, abre `SpecialStudyModal` y refresca el catálogo cuando vuelve a abrirse `DecksModal`.

---

## 3. Verificación y Plan de Despliegue

1. **Tests automatizados (`eunacom`):**
   - `pytest tests/test_special_d1_seed.py tests/test_rewrite_cli.py`: valida filtro estricto `status='critic_passed'`, esquema JSON de 5 opciones, escape SQL, idempotencia `ON CONFLICT` sin borrar intentos ni vistas diarias, y suite completa `pytest tests/ -q`.
2. **Tests automatizados (`sindecon/app`):**
   - `app/functions/api/special-mcqs.test.ts` (Vitest): tests unitarios sobre mock D1 cubriendo `401` sin cookie, `403` correo fuera de allowlist o `SPECIAL_ALLOWED_EMAILS` vacío, `GET /catalog` sin filtrar preguntas/claves, `POST /next` omitiendo clave/explicaciones + watermark zero-width verificable/decodificable + cuota diaria (`20` casos nuevos, re-vista del mismo día sin doble cobro, `429` al llegar al tope), HMAC `attemptToken` inválido/expirado/de otro usuario, `POST /answer` guardando intento y devolviendo justificaciones, y flujo Turnstile (`turnstile_required` vs pase cookie).
   - `app/src/domain/specialMcqsApi.test.ts`: pruebas de contrato HTTP sin Dexie.
   - `npm run lint`, `npm run build` (`tsc -b && vite build`) y `npm test`.
3. **Despliegue (cuando implementemos y probemos):**
   - Aplicar `wrangler d1 execute sindecon-decks --remote --file=app/migrations/0003_special_mcqs.sql`.
   - Generar SQL desde `eunacom` con `eunacom-etl publish-special-mcqs` y ejecutarlo en `sindecon-decks`.
   - Configurar secreto `SPECIAL_ALLOWED_EMAILS` (y opcionales Turnstile) vía `wrangler secret put` y desplegar Worker/Assets.
