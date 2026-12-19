# Diseño: Subproyecto 1 + 2 — Separación Estudio / Laboral y Plantillas de Atención Clínica

**Fecha:** 2026-12-18  
**Alcance:** División de SINDECON en dos modos (`Estudio` y `Laboral`), gestión de plantillas de atención clínica por usuario (con 3 maestras base: *Agudo*, *Crónico*, *Embarazo*), flujo de *Nueva atención* con borrador autoguardado y sincronización con Google Drive / ZIP.  
**Fuera de alcance (siguientes subproyectos):**
- **Subproyecto 3:** Reordenamiento de anamnesis desordenada con IA/ML (`anamnesis_raw_text` → `anamnesis_sections_data`).
- **Subproyecto 4:** Búsqueda/codificación de hipótesis diagnósticas con **CIE-11** y sugerencia dinámica de exámenes pertinentes.

---

## 1. Decisiones de Diseño Aprobadas

| Eje | Decisión |
| :--- | :--- |
| **Navegación Estudio vs. Laboral** | Selector segmentado persistente `Estudio \| Laboral` en la cabecera compartida (`ClinicalStationHeader`), recordando el último modo en `localStorage`. |
| **Persistencia y alcance por usuario** | *Local-first* en IndexedDB (`Dexie` v8) con campo `owner_id` para aislar usuarios en el mismo navegador, y sincronización completa vía el ZIP existente de Google Drive Sync. |
| **Estructura de plantilla** | Esquema estructurado tipado (anamnesis ordenada, signos vitales, examen físico segmentario con texto normal prellenable, exámenes pertinentes base) que genera nota clínica en texto plano/Markdown. |
| **Plantillas base y edición** | 3 plantillas maestras inmutables (`Agudo`, `Crónico`, `Embarazo`) siempre clonables + CRUD completo de plantillas propias etiquetadas por grupo etario y motivo de consulta. |
| **Atenciones / pacientes** | Borrador local autoguardado sin exigir datos identificables obligatorios + historial opcional con alias/etiqueta. **Sincroniza con Google Drive** junto a las plantillas, con aviso discreto de privacidad en UI. |

---

## 2. Arquitectura y Separación de Módulos

### 2.1 Enfoque A (elegido)
Se mantiene `App.tsx` sin introducir un router nuevo. Un hook dedicado (`useAppMode`) gobierna qué estación se renderiza en la raíz:

- `mode === 'study'` (por defecto): renderiza sin cambios el flujo actual (`Dashboard`, `FolderExplorerView`, `ArticleWorkspaceView`, `Mazos`, Flashcards, carpeta `Plantillas` de estudio).
- `mode === 'work'`: renderiza `ClinicalWorkstation` (y cuando hay una atención abierta, `ClinicalEncounterView`).

Cambiar entre `Estudio` y `Laboral` no pierde trabajo en curso: cualquier atención abierta se autoguarda en IndexedDB y aparece al volver a `Laboral` como borrador activo para retomar.

### 2.2 Distribución de controles en `ClinicalStationHeader`
- **Compartidos en ambos modos:** selector `Estudio | Laboral`, `Fármacos` (`PharmaCheckModal`), `Drive Sync`, `Agenda`, `Instalar App`, `Tema`, `Seguridad`, `Bloquear`.
- **Solo en `Estudio`:** `Mazos` (EUNACOM) y controles de estudio del `Dashboard`.
- **Solo en `Laboral`:** acciones rápidas dentro de `ClinicalWorkstation` (`Nueva atención`, `+ Nueva plantilla`), sin duplicar el botón `Fármacos` que ya vive en la cabecera.

### 2.3 Unidades y límites (responsabilidad única)
- `app/src/hooks/useAppMode.ts` — estado `'study' | 'work'` persistido en `localStorage` (`sindecon_app_mode`) con validación segura.
- `app/src/domain/clinical/types.ts` — tipos puros, `resolveClinicalOwnerId`, etiquetas de grupos etarios y tipos de atención.
- `app/src/domain/clinical/presets.ts` — definiciones puras de las 3 plantillas maestras (`Agudo`, `Crónico`, `Embarazo`).
- `app/src/domain/clinical/validation.ts` — validación de plantillas (nombre no vacío, al menos 1 sección de anamnesis, limpieza de tags/ítems) y sanitización de JSON importado.
- `app/src/domain/clinical/formatNote.ts` — `formatEncounterNote(encounter)` puro que genera texto limpio/Markdown listo para copiar a ficha clínica externa.
- `app/src/domain/clinical/merge.ts` — `mergeClinicalByIdLww(local, incoming, options)` puro (LWW por `updated_at`, tombstones `deleted_at`, protección de `is_system`).
- `app/src/db/clinical.ts` — seeding idempotente (`seedClinicalTemplatesIfNeeded`), CRUD de `clinical_templates` y `clinical_encounters`, listado filtrado por `owner_id`, clonación de plantilla, creación de atención con snapshot y migración explícita de registros `'local'` a un email Google.
- `app/src/components/clinical/`:
  - `ModeSwitcher.tsx` — selector segmentado accesible (`role="tablist"`, teclas de flecha).
  - `ClinicalWorkstation.tsx` — portada de Laboral (borradores recientes, plantillas filtrables, accesos rápidos, aviso de registros `'local'` sin reclamar si aplica).
  - `ClinicalTemplateEditorModal.tsx` — modal para crear/duplicar/editar plantillas (metadatos, reordenamiento `↑`/`↓` de anamnesis, signos vitales, segmentos físicos con texto normal, exámenes base).
  - `ClinicalEncounterView.tsx` — estación de atención activa (alias, anamnesis estructurada + caja de notas desordenadas reservada para Subproyecto 3, signos vitales, examen físico segmentario con `"Rellenar normal"`, hipótesis compatibles con CIE-11, checklist de exámenes pertinentes, plan, copiar nota clínica, finalizar/descartar).
  - `ClinicalNoteCopyModal.tsx` — respaldo manual de texto seleccionable cuando falla `navigator.clipboard.writeText`.

---

## 3. Modelo de Datos (Dexie v8)

### 3.1 Nuevas tablas en `app/src/db/db.ts`
Se agrega la versión `8` conservando sin tocar las versiones `1..7`:

```ts
this.version(8).stores({
  clinical_templates: 'id, owner_id, encounter_type, updated_at',
  clinical_encounters: 'id, owner_id, template_id, status, updated_at',
})
```

Las tablas viven separadas de `nodes`, `articles`, `flashcards` y `search_chunks`: no contaminan el árbol de estudio, favoritos ni el buscador híbrido.

### 3.2 Resolución de `owner_id`
`resolveClinicalOwnerId(user: AuthUser | null, securityProfile: DeviceSecurityProfile | null): string`:
1. Si `user?.email` tiene valor no vacío → `user.email.trim().toLowerCase()`.
2. Si no, si `securityProfile?.ownerEmail` tiene valor no vacío → `securityProfile.ownerEmail.trim().toLowerCase()`.
3. En cualquier otro caso (modo offline o PIN sin cuenta Google vinculada) → `'local'`.

Las 3 plantillas maestras usan `owner_id: 'system'` y `is_system: true`.  
Un usuario con `currentOwnerId` ve:
- Plantillas: `deleted_at === null && (owner_id === 'system' || owner_id === currentOwnerId)`.
- Atenciones: `deleted_at === null && owner_id === currentOwnerId`.

Si `currentOwnerId !== 'local'` y existen registros activos con `owner_id === 'local'`, `ClinicalWorkstation` muestra un banner discreto no bloqueante: *"Hay plantillas o atenciones creadas en modo local en este equipo"* con acción explícita de 1 clic **"Importar a mi cuenta"** (actualiza `owner_id` y `updated_at`, evitando mezclar datos automáticamente en un PC compartido).

### 3.3 Tipos principales (`app/src/domain/clinical/types.ts`)

```ts
export type EncounterType = 'acute' | 'chronic' | 'pregnancy'

export type AgeGroup =
  | 'any'
  | 'neonate_infant'
  | 'pediatric'
  | 'adolescent'
  | 'adult'
  | 'older_adult'
  | 'pregnant'

export interface AnamnesisSectionDef {
  id: string
  key: string
  label: string
  hint?: string
  required?: boolean
}

export interface VitalSignDef {
  id: string
  key: string
  label: string
  unit?: string
  enabled: boolean
  normal_hint?: string
}

export interface PhysicalExamSegmentDef {
  id: string
  key: string
  label: string
  enabled: boolean
  normal_text?: string
}

export interface ClinicalTemplateRow {
  id: string
  owner_id: string // 'system' | email normalizado | 'local'
  is_system: boolean
  title: string
  description: string
  encounter_type: EncounterType
  age_group: AgeGroup
  reason_tags: string[]
  anamnesis_sections: AnamnesisSectionDef[]
  vital_signs: VitalSignDef[]
  physical_exam_segments: PhysicalExamSegmentDef[]
  default_exam_suggestions: string[]
  default_notes?: string
  created_at: number
  updated_at: number
  deleted_at: number | null
}

export interface EncounterDiagnosisItem {
  id: string
  code?: string
  system?: 'icd11'
  label: string
}

export interface EncounterExamItem {
  id: string
  name: string
  selected: boolean
  notes?: string
}

export interface EncounterTemplateSnapshot {
  title: string
  encounter_type: EncounterType
  age_group: AgeGroup
  anamnesis_sections: AnamnesisSectionDef[]
  vital_signs: VitalSignDef[]
  physical_exam_segments: PhysicalExamSegmentDef[]
}

export interface ClinicalEncounterRow {
  id: string
  owner_id: string // email normalizado | 'local'
  template_id: string
  template_title_snapshot: string
  encounter_type: EncounterType
  status: 'draft' | 'completed'
  alias: string // opcional, sin exigir PII
  sections_snapshot: EncounterTemplateSnapshot
  anamnesis_raw_text: string // reservado para reordenamiento IA/ML (Subproyecto 3)
  anamnesis_sections_data: Record<string, string> // key -> texto
  vital_signs_data: Record<string, string> // key -> valor
  physical_exam_data: Record<string, string> // key -> texto
  diagnoses: EncounterDiagnosisItem[] // listo para CIE-11 (Subproyecto 4)
  pertinent_exams: EncounterExamItem[]
  plan_notes: string
  created_at: number
  updated_at: number
  deleted_at: number | null
}
```

### 3.4 Snapshot inmutable en atenciones
Al crear una atención desde una plantilla, se copia `sections_snapshot` con el orden y campos vigentes en ese momento. Editar o eliminar la plantilla posteriormente no altera ni rompe ningún borrador ni atención finalizada.

---

## 4. Las 3 Plantillas Maestras Base (`presets.ts`)

Se siembran con `seedClinicalTemplatesIfNeeded()` usando IDs deterministas e inserción idempotente bajo `SEED_KEY = 'seeded_clinical_templates_v1'` en `db.meta` (inserta solo si el ID no existe, nunca pisa registros con `is_system: false`):

1. **Atención Aguda** (`id: 'sys-clin-tpl-acute'`, `encounter_type: 'acute'`, `age_group: 'any'`):
   - **Anamnesis:** Motivo de consulta → Anamnesis próxima (ALICIA / evolución / banderas rojas) → Antecedentes mórbidos y quirúrgicos relevantes → Fármacos habituales y alergias → Contexto / exposiciones recientes → Revisión por sistemas dirigida.
   - **Signos vitales:** PA (mmHg), FC (lpm), FR (rpm), Temperatura (°C), SatO₂ (%), HGT/Glicemia (mg/dL, opcional), EVA dolor (0–10).
   - **Segmentario:** Aspecto general, Piel y fanéreos, Cabeza y cuello, ORL, Cardiopulmonar, Abdomen, Extremidades, Neurológico, Osteomuscular (habilitables por defecto los principales; textos normales breves prellenables).
   - **Exámenes sugeridos base:** Hemograma, PCR, Perfil bioquímico / ELP, Orina completa / urocultivo, Rx tórax, ECG.
2. **Control Crónico** (`id: 'sys-clin-tpl-chronic'`, `encounter_type: 'chronic'`, `age_group: 'adult'`):
   - **Anamnesis:** Motivo de control → Evolución desde último control y síntomas actuales → Adherencia farmacológica, RAM y automonitoreo → Antecedentes crónicos, complicaciones y hospitalizaciones → Fármacos actuales y alergias → Hábitos y factores de riesgo cardiovascular → Tamizajes, vacunas y controles pendientes.
   - **Signos vitales:** PA (mmHg), FC (lpm), Peso (kg), Talla (cm), IMC (kg/m²), Circunferencia abdominal (cm), SatO₂ (%), HGT/Glicemia (mg/dL).
   - **Segmentario:** Aspecto general, Piel y fanéreos, Cabeza y cuello, Cardiopulmonar, Abdomen, Extremidades / pulsos / pies, Neurológico básico.
   - **Exámenes sugeridos base:** Perfil lipídico, HbA1c, Glicemia en ayunas, Creatinina / VFG / RAC, ELP, TSH, ECG.
3. **Consulta / Control de Embarazo** (`id: 'sys-clin-tpl-pregnancy'`, `encounter_type: 'pregnancy'`, `age_group: 'pregnant'`):
   - **Anamnesis:** Motivo de consulta y edad gestacional (FUR / eco precoz) → Síntomas obstétricos y signos de alarma → Fórmula obstétrica e historia previa → Evolución y exámenes del embarazo actual → Antecedentes mórbidos, quirúrgicos y familiares → Fármacos, suplementos y alergias → Revisión por sistemas dirigida.
   - **Signos vitales y antropometría:** PA (mmHg), FC (lpm), FR (rpm), Temperatura (°C), SatO₂ (%), Peso (kg), Talla (cm), IMC (kg/m²), Altura uterina (cm), LCF (lpm).
   - **Segmentario y obstétrico:** Aspecto general, Piel y mucosas, Cabeza y cuello, Cardiopulmonar, Abdomen / útero y maniobras de Leopold, Gineco-obstétrico (según indicación), Extremidades / edema / reflejos, Neurológico básico.
   - **Exámenes sugeridos base:** Hemograma, Grupo y Rh / Coombs indirecto, Glicemia / PTOG 75g, Orina completa / urocultivo, VDRL/RPR, VIH, AgsHB, Chagas (según contexto), Ecografía obstétrica.

---

## 5. Flujos de UI

### 5.1 Estación Laboral (`ClinicalWorkstation.tsx`)
- Encabezado `ClinicalStationHeader` con selector `Estudio | Laboral` en el slot izquierdo.
- Barra de acciones: **Nueva atención** (primario) y **+ Nueva plantilla** (secundario). (`Fármacos` queda accesible en la cabecera compartida.)
- Banner opcional de importación de registros `'local'` si el usuario tiene email Google activo y existen filas `'local'`.
- **Borradores y atenciones recientes:** muestra primero `status === 'draft'` (con etiqueta `"Borrador"`, alias o título de plantilla, última modificación, botón **Continuar** y menú **Copiar / Eliminar**), luego `status === 'completed'` recientes con filtro `Todas | Borradores | Finalizadas`.
- **Plantillas de atención:** filtros por `encounter_type` (`Todas | Agudo | Crónico | Embarazo`), `age_group`, y buscador de texto (coincide contra título, descripción y `reason_tags`).
  - Plantilla maestra (`is_system`): botón **Usar en nueva atención** y **Duplicar y personalizar**.
  - Plantilla propia: **Usar en nueva atención**, **Editar**, **Duplicar** y **Eliminar** (con `ConfirmDialog`).

### 5.2 Editor de Plantillas (`ClinicalTemplateEditorModal.tsx`)
- Usa `BaseModal` (consistente con el resto de modales de SINDECON).
- Secciones editables dentro del modal:
  1. **Datos básicos:** nombre (obligatorio), tipo de anamnesis, grupo etario, descripción, motivos de consulta (input para agregar/quitar chips).
  2. **Orden de anamnesis:** lista editable donde cada bloque tiene `label`, `hint` opcional, `required` opcional, botones `↑` / `↓` y eliminar, más `+ Agregar sección`. (Sin librería externa de drag-and-drop.)
  3. **Signos vitales:** toggle `enabled`, unidad editable, `normal_hint`, y `+ Agregar signo vital`.
  4. **Examen físico segmentario:** toggle `enabled`, `normal_text` prellenable por segmento, y `+ Agregar segmento`.
  5. **Exámenes pertinentes base e indicaciones:** lista editable de exámenes sugeridos precargados al usar la plantilla y campo opcional `default_notes` (se copia como texto inicial de `plan_notes` al crear la atención).
- **Validación al guardar:** nombre obligatorio (trim no vacío), mínimo 1 sección de anamnesis con `label` no vacío, sin claves (`key`) duplicadas (si el usuario crea dos bloques con igual nombre, se genera `key` única derivada del `id`).
- **Protección de maestras:** si alguien abre una plantilla con `is_system: true` para personalizarla, el modal siempre abre en modo clonación (`owner_id: currentOwnerId`, `is_system: false`, nuevo UUID).

### 5.3 Vista de Atención (`ClinicalEncounterView.tsx`)
- Barra superior: volver a `Laboral`, estado de autoguardado (`Guardado` / `Guardando…` / `Error al guardar`), **Copiar nota clínica**, **Finalizar atención**, **Descartar / Eliminar**.
- Aviso discreto de privacidad: *"Evita ingresar nombre completo, RUT u otros identificadores del paciente si usas sincronización con Google Drive."*
- Campo **Alias / etiqueta opcional** (ej. `"Control HTA 64a"`).
- **Bloque Anamnesis:**
  - Área de **Notas libres / paciente desordenado** (`anamnesis_raw_text`) con aviso sutil de que el ordenamiento automático con IA/ML llegará en el siguiente módulo.
  - Campos estructurados en el orden exacto de `sections_snapshot.anamnesis_sections`.
- **Bloque Examen físico:**
  - Cuadrícula de **signos vitales** habilitados (con unidad y sugerencia de referencia).
  - **Examen segmentario** con botón **"Rellenar normal"** por segmento y **"Rellenar vacíos con normal"** a nivel de bloque (solo rellena campos vacíos para no pisar hallazgos ya escritos).
- **Bloque Hipótesis diagnósticas y exámenes:**
  - Lista dinámica de hipótesis en texto libre (`+ Agregar hipótesis`; el modelo ya admite `code` y `system: 'icd11'` para Subproyecto 4).
  - Checklist de **exámenes pertinentes** (precargados de la plantilla, más `+ Agregar examen`).
  - Campo de **Plan / indicaciones** (inicializado con `template.default_notes` si la plantilla lo define).
- **Autoguardado:** debounce de `400 ms` tras cambios; además se ejecuta guardado inmediato antes de cambiar de modo, copiar o finalizar (y `flush` al desmontar si hay cambios pendientes).

---

## 6. Generador de Nota Clínica (`formatEncounterNote`)

Función pura en `app/src/domain/clinical/formatNote.ts`:
- Omite secciones, signos vitales, segmentos y exámenes vacíos/no seleccionados para producir una nota lista para pegar en un registro clínico.
- Incluye encabezado con alias (si existe), título de plantilla/tipo, bloques `Anamnesis` en el orden del snapshot, `Signos vitales` en línea compacta (`PA: 120/80 mmHg · FC: 72 lpm`), `Examen físico segmentario`, `Hipótesis diagnósticas` (mostrando `[CIE-11: código]` cuando exista en el futuro), `Exámenes pertinentes` seleccionados y `Plan / indicaciones`.
- Si falla `navigator.clipboard.writeText`, `ClinicalEncounterView` abre `ClinicalNoteCopyModal` con un `<textarea>` preseleccionado para copia manual.

---

## 7. Sincronización con Google Drive y Backup ZIP

### 7.1 Archivos opcionales dentro del ZIP (`app/src/db/exportImport.ts`)
Se mantiene `EXPORT_FORMAT_VERSION = 1` para retrocompatibilidad bidireccional (exactamente igual que `_flashcards.json` y `_clinical_marks.json`):
- `buildExportZip(options?: { clinicalOwnerId?: string })`:
  - Exporta `db.clinical_templates.filter(t => !t.is_system)` en `_clinical_templates.json` (incluye tombstones `deleted_at !== null` para propagar borrados; las 3 maestras se resiembran localmente y nunca se suben).
  - Exporta `db.clinical_encounters` (incluye tombstones) en `_clinical_encounters.json`.
  - Cuando Drive Sync invoca el export, pasa `clinicalOwnerId` igual al `owner_id` activo para que en un navegador compartido nunca se suban plantillas ni atenciones de otra cuenta al Drive equivocado; el backup ZIP manual local omite el filtro para respaldar todo el equipo.
  - Si una tabla no tiene filas exportables, omite el archivo JSON para no inflar backups de usuarios que no usan `Laboral`.
- `importFromZip()`:
  - Pasos 8 y 9 opcionales (si faltan los archivos, se omiten sin error).
  - Valida y sanitiza cada fila entrante con `sanitizeClinicalTemplate` / `sanitizeClinicalEncounter` (`validation.ts`); entradas corruptas se descartan con `console.warn` sin abortar el import ni el sync.
  - Fusiona con `mergeClinicalByIdLww` (regla: gana el mayor `updated_at`; si empata, prevalece el registro con `deleted_at !== null` para evitar resurrección accidental; jamás sobrescribe una fila local con `is_system: true`).
  - Aplica `bulkPut` en transacción Dexie sobre `db.clinical_templates` y `db.clinical_encounters`.

### 7.2 Detección de cambios locales (`app/src/pwa/syncEngine.ts`)
`getLocalMaxTimestamp(options?: { clinicalOwnerId?: string })` consulta también `db.clinical_templates` (excluyendo `is_system: true`) y `db.clinical_encounters`, aplicando el filtro `owner_id === clinicalOwnerId` cuando se provee para evitar disparar sincronizaciones falsas por registros de otra cuenta o por el sembrado de fábrica.

---

## 8. Casos Borde y Manejo de Errores

- **Error al guardar en IndexedDB:** se captura en `ClinicalEncounterView` y muestra indicador `"Error al guardar"` con botón **Reintentar**, manteniendo el texto en memoria para que el médico pueda copiarlo o reintentar.
- **Límite de `MedicalErrorBoundary`:** `ClinicalWorkstation` y `ClinicalEncounterView` quedan envueltos por `MedicalErrorBoundary` dentro de `App.tsx`.
- **Cambio de plantilla mientras existe un borrador:** el borrador conserva su `sections_snapshot`; no pierde datos ni se reordena inesperadamente.
- **Borrado de plantilla con atenciones previas:** soft-delete (`deleted_at = Date.now()`, `updated_at = Date.now()`); las atenciones previas siguen mostrando `template_title_snapshot` y funcionando.
- **Plantillas en equipos multi-usuario:** los datos visibles en UI siempre se filtran por `owner_id`. Las plantillas y atenciones sincronizadas desde Drive conservan el `owner_id` de su dueño.

---

## 9. Estrategia de Pruebas

### 9.1 Unitarias e integración (Vitest)
- `app/src/hooks/useAppMode.test.ts`: valor por defecto `'study'`, persistencia en `localStorage`, fallback ante valores inválidos o storage bloqueado.
- `app/src/domain/clinical/presets.test.ts`: integridad de las 3 plantillas maestras (IDs únicos, claves únicas, secciones válidas, `is_system: true`).
- `app/src/domain/clinical/validation.test.ts`: validación de editor, claves únicas, sanitización de JSON corrupto en import.
- `app/src/domain/clinical/formatNote.test.ts`: omisión de vacíos, orden fiel al snapshot, formato de signos vitales, hipótesis (con y sin código `icd11`) y exámenes seleccionados.
- `app/src/domain/clinical/merge.test.ts`: merge LWW, empate favorece tombstone, protección de `is_system: true`.
- `app/src/db/clinical.test.ts`: seeding idempotente, aislamiento por `owner_id`, clonación de maestra, soft-delete, snapshot aislado tras editar/borrar plantilla, migración de `'local'` a email.
- `app/src/db/exportImport.test.ts`: ida y vuelta ZIP con `_clinical_templates.json` y `_clinical_encounters.json`, exclusión de `is_system: true`, propagación de tombstones, compatibilidad con ZIP antiguos sin esos archivos, descarte seguro de filas inválidas.
- `app/src/pwa/syncEngine.test.ts`: `getLocalMaxTimestamp()` incluye plantillas propias y atenciones, y excluye `is_system: true`.
- Tests de componentes (renderizado / lógica de interacción según patrón existente del repo): `ModeSwitcher`, `ClinicalWorkstation`, `ClinicalTemplateEditorModal`, `ClinicalEncounterView`.

### 9.2 End-to-End (Playwright)
Un flujo completo en navegador real:
1. Abrir en `Estudio` → cambiar a `Laboral` desde la cabecera.
2. Verificar presencia de `Agudo`, `Crónico` y `Embarazo`.
3. Duplicar `Agudo` → renombrar, añadir motivo de consulta, reordenar una sección con `↑` y editar texto normal de un segmento → guardar.
4. Recargar página → verificar que abre en `Laboral` y la plantilla personalizada sigue ahí.
5. Crear *Nueva atención* desde esa plantilla → escribir alias, anamnesis, signos vitales → usar *"Rellenar vacíos con normal"* → marcar un examen pertinente.
6. Recargar página → retomar el borrador y confirmar persistencia de todos los campos.
7. Copiar nota clínica y verificar salida / fallback, finalizar atención y volver a `Estudio` sin errores de consola.

---

## 10. Puntos de Extensión Verificados (Sin Sobreingeniería)
- **Subproyecto 3 (IA/ML para ordenar anamnesis):** lee `encounter.anamnesis_raw_text` y `encounter.sections_snapshot.anamnesis_sections`, y devuelve un mapa `Record<string, string>` que el médico revisa y aplica sobre `encounter.anamnesis_sections_data`. No requiere migración de esquema.
- **Subproyecto 4 (CIE-11 + exámenes pertinentes):** reemplaza/amplía el input libre de `diagnoses` para poblar `{ code, system: 'icd11', label }` y añadir sugerencias en `pertinent_exams`. No requiere migración de esquema.
