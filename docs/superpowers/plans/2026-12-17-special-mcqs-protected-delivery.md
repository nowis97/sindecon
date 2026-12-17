# Subproyecto 2: Entrega Protegida 1-a-1 de Mazos Especiales EUNACOM (`eunacom` → `sindecon`) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Publicar los `460` casos clínicos reescritos (`critic_passed`) desde `eunacom/data/special_mcqs.db` hacia Cloudflare D1 (`sindecon-decks`) y habilitar en **SINDECON** la entrega online 1-a-1 protegida (`catalog`/`next`/`answer`) con pestaña en `DecksModal` y estudio interactivo sin flip 3D en `SpecialStudyModal`.

**Architecture:** Dos repositorios coordinados: (1) `eunacom` agrega un exportador SQL idempotente (`UPSERT` sobre tabla dedicada `special_mcqs`) separado de `deck_cards`; (2) `sindecon` añade la migración D1 `0003_special_mcqs.sql`, utilidades Web Crypto puras (HMAC `attemptToken`, Turnstile opcional automático, watermark zero-width), el router `/api/special-mcqs/*` en `worker.ts`, cliente HTTP sin Dexie y la UI `Opción A` en `DecksModal` + `SpecialStudyModal`.

**Tech Stack:** Python 3.11 + SQLite + Typer (`eunacom`); TypeScript 6 + Cloudflare Workers + D1 SQLite + Web Crypto API + React 19 + Tailwind CSS + Vitest (`sindecon`).

**Spec:** [`docs/superpowers/specs/2026-12-17-special-mcqs-protected-delivery-design.md`](file:///C:/Users/NOWIS/Documents/sindecon/docs/superpowers/specs/2026-12-17-special-mcqs-protected-delivery-design.md)

## Global Constraints

- Cero almacenamiento offline en navegador: jamás guardar enunciados, opciones, claves ni explicaciones de `special_mcqs` en IndexedDB (`Dexie`), `localStorage`, `sessionStorage` o caché SW (`Cache-Control: no-store, private`).
- Aislamiento total de `deck_cards` y `/api/decks/*`: los casos especiales residen en `special_mcqs`, `special_attempts` y `special_daily_views`; `/api/decks/*` jamás expone casos especiales.
- Acceso `fail-closed`: todos los endpoints `/api/special-mcqs/*` exigen cookie HttpOnly válida (`sindecon_auth_session`) y correo normalizado incluido en `SPECIAL_ALLOWED_EMAILS` (`403 special_access_denied` si falta o está vacía).
- Entrega 1-a-1 estricta: `POST /api/special-mcqs/next` jamás retorna `correctOption`, `explanationCorrect` ni `optionExplanations`; la clave y justificaciones solo se devuelven en `POST /api/special-mcqs/answer` tras validar `attemptToken` HMAC firmado ligado al `email` de sesión y vigencia (`30` min).
- Cuota diaria: máximo `20` casos únicos nuevos por día calendario (`America/Santiago`), permitiendo re-revisar casos ya abiertos el mismo día sin cobrar doble.
- Turnstile automático: si `TURNSTILE_SECRET_KEY` está configurada en `WorkerEnv`, se exige pase Turnstile válido (cookie HttpOnly `sindecon_special_ts` de `30` min o `turnstileToken` en `/next`); sin la variable (dev/tests), se omite la llamada externa manteniendo el contrato.
- Watermarks y disuasión: watermark zero-width (`U+200B`/`U+200C`) en `vignette` y `explanationCorrect`, watermark sutil visible (`email · YYYY-MM-DD`), CSS `select-none`, bloqueo `copy`/`cut`/`contextmenu` y `@media print { .special-mcq-protected { display: none !important; } }`.
- Todos los tests unitarios corren offline (SQLite temporal en `eunacom`, mocks D1 y `fetch` en Vitest).

---

### Task 1 (`eunacom`): Exportador D1 SQL (`special_d1_seed.py`) y CLI `publish-special-mcqs`

**Repo:** `C:\Users\NOWIS\Documents\eunacom`  
**Files:**
- Create: `src/eunacom_etl/cards/special_d1_seed.py`
- Modify: `src/eunacom_etl/cli.py:364-430` (agregar `@app.command("publish-special-mcqs")` junto a `publish-sindecon`)
- Test: `tests/test_special_d1_seed.py`

**Interfaces:**
- Consumes: `config.SPECIAL_MCQS_DB_PATH`, `cards.rewrite_db.connect_special_db`, `cards.d1_seed._q`, `cards.rewrite_apply.LETTERS`.
- Produces:
  - `export_special_mcqs_sql(sql_path: Path, *, special_db: Path | None = None, source_version: str | None = None) -> dict`
  - CLI: `eunacom-etl publish-special-mcqs [--special-db PATH] [--sql PATH]`

- [ ] **Step 1: Escribir los tests que fallan (`tests/test_special_d1_seed.py`)**

```python
"""Tests del exportador SQL de casos especiales `critic_passed` hacia Cloudflare D1."""

import json
import sqlite3
from contextlib import closing
from pathlib import Path

import pytest
from typer.testing import CliRunner

from eunacom_etl.cards.rewrite_db import connect_special_db
from eunacom_etl.cards.special_d1_seed import export_special_mcqs_sql
from eunacom_etl.cli import app

runner = CliRunner()


def _seed_row(conn: sqlite3.Connection, qid: int, status: str, sub_id: int = 1) -> None:
    opts = [f"Opción {x} del caso {qid}" for x in "abcde"]
    exps = {k: f"Justificación {k} para {qid}" for k in "abcde"}
    conn.execute(
        """INSERT INTO rewritten_questions (
               source_question_id, area_id, area, sub_area_id, sub_area,
               question_title, vignette, options_json, correct_option,
               explanation_correct, option_explanations_json, status,
               similarity_score, similarity_detail_json, issues_json,
               critic_meta_json, model_label, created_at, updated_at
           ) VALUES (?, 1, 'Medicina interna', ?, 'Cardiología', ?, ?, ?, 'b', ?, ?, ?, 0.2, '{}', '[]', '{}', 'pro', '2026-12-17T00:00:00Z', '2026-12-17T00:00:00Z')""",
        (
            qid,
            sub_id,
            f"Título '{qid}'",
            f"Viñeta clínica del caso {qid} con 'comillas' simples",
            json.dumps(opts, ensure_ascii=False),
            f"Síntesis clínica del caso {qid}",
            json.dumps(exps, ensure_ascii=False),
            status,
        ),
    )


def test_export_special_mcqs_sql_solo_critic_passed_e_idempotente(tmp_path: Path):
    s_db = tmp_path / "special.db"
    sql_out = tmp_path / "out" / "special_mcqs_seed.sql"
    with closing(connect_special_db(s_db)) as conn, conn:
        _seed_row(conn, 101, "critic_passed", sub_id=1)
        _seed_row(conn, 102, "draft", sub_id=1)
        _seed_row(conn, 103, "rejected_sim", sub_id=2)
        _seed_row(conn, 104, "needs_repair", sub_id=2)

    res = export_special_mcqs_sql(sql_out, special_db=s_db, source_version="v0.2.0")
    assert res["exported"] == 1
    assert res["subareas"] == 1

    sql_text = sql_out.read_text(encoding="utf-8")
    assert "DELETE FROM special_attempts" not in sql_text
    assert "DELETE FROM special_daily_views" not in sql_text
    assert "DELETE FROM special_mcqs WHERE id NOT IN (101);" in sql_text
    assert "ON CONFLICT(id) DO UPDATE SET" in sql_text

    # Aplicar el SQL generado sobre un esquema D1 simulado con intentos previos verifica idempotencia
    d1_sim = tmp_path / "d1.db"
    with closing(sqlite3.connect(d1_sim)) as d1, d1:
        d1.executescript(
            """
            CREATE TABLE deck_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
            CREATE TABLE special_mcqs (
              id INTEGER PRIMARY KEY, area_id INTEGER NOT NULL, area TEXT NOT NULL,
              sub_area_id INTEGER NOT NULL, sub_area TEXT NOT NULL,
              question_title TEXT NOT NULL, vignette TEXT NOT NULL,
              options_json TEXT NOT NULL, correct_option TEXT NOT NULL,
              explanation_correct TEXT NOT NULL, option_explanations_json TEXT NOT NULL,
              updated_at TEXT NOT NULL
            );
            CREATE TABLE special_attempts (
              user_email TEXT NOT NULL, question_id INTEGER NOT NULL,
              attempts_count INTEGER NOT NULL DEFAULT 1, last_chosen TEXT NOT NULL,
              is_correct INTEGER NOT NULL, first_answered_at TEXT NOT NULL,
              last_answered_at TEXT NOT NULL, PRIMARY KEY (user_email, question_id)
            );
            INSERT INTO special_mcqs VALUES (999, 1, 'A', 1, 'S', 'T', 'V', '[]', 'a', 'E', '{}', 'old');
            INSERT INTO special_attempts VALUES ('u@test.cl', 101, 2, 'b', 1, 't1', 't2');
            """
        )
        d1.executescript(sql_text)
        ids = [r[0] for r in d1.execute("SELECT id FROM special_mcqs").fetchall()]
        assert ids == [101]
        attempts = d1.execute("SELECT attempts_count FROM special_attempts WHERE user_email='u@test.cl'").fetchone()
        assert attempts[0] == 2
        meta = dict(d1.execute("SELECT key, value FROM deck_meta").fetchall())
        assert meta["special_source_version"] == "v0.2.0"
        assert meta["special_count"] == "1"


def test_export_special_mcqs_sql_falla_si_no_hay_critic_passed(tmp_path: Path):
    s_db = tmp_path / "special.db"
    with closing(connect_special_db(s_db)) as conn, conn:
        _seed_row(conn, 102, "draft")
    with pytest.raises(ValueError, match="critic_passed"):
        export_special_mcqs_sql(tmp_path / "empty.sql", special_db=s_db)


def test_cli_publish_special_mcqs(tmp_path: Path):
    s_db = tmp_path / "special.db"
    sql_out = tmp_path / "special.sql"
    with closing(connect_special_db(s_db)) as conn, conn:
        _seed_row(conn, 201, "critic_passed")

    r = runner.invoke(app, ["publish-special-mcqs", "--special-db", str(s_db), "--sql", str(sql_out)])
    assert r.exit_code == 0, r.stdout
    assert sql_out.exists()
    assert "201" in sql_out.read_text(encoding="utf-8")
```

- [ ] **Step 2: Correr tests para confirmar que fallan (RED)**

Run: `.\.venv\Scripts\python.exe -m pytest tests/test_special_d1_seed.py -v`  
Expected: FAIL (`ModuleNotFoundError: No module named 'eunacom_etl.cards.special_d1_seed'`).

- [ ] **Step 3: Implementar `src/eunacom_etl/cards/special_d1_seed.py` y comando CLI en `src/eunacom_etl/cli.py`**

Crear `src/eunacom_etl/cards/special_d1_seed.py`:

```python
"""Exporta casos `critic_passed` de `special_mcqs.db` a SQL idempotente para Cloudflare D1."""

from __future__ import annotations

import hashlib
import json
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from .d1_seed import _q
from .rewrite_apply import LETTERS
from .rewrite_db import connect_special_db


def export_special_mcqs_sql(
    sql_path: Path,
    *,
    special_db: Path | None = None,
    source_version: str | None = None,
) -> dict[str, object]:
    """Genera SQL idempotente (`UPSERT` + poda de retiradas) sin borrar intentos ni cuotas."""
    target = Path(sql_path)
    with closing(connect_special_db(special_db)) as conn:
        rows = conn.execute(
            """SELECT source_question_id, area_id, area, sub_area_id, sub_area,
                      question_title, vignette, options_json, correct_option,
                      explanation_correct, option_explanations_json, updated_at
                 FROM rewritten_questions
                WHERE status = 'critic_passed'
                ORDER BY area_id, sub_area_id, source_question_id"""
        ).fetchall()

    if not rows:
        raise ValueError("No hay filas con status='critic_passed' en special_mcqs.db.")

    validated: list[dict[str, object]] = []
    subareas: set[int] = set()
    hasher = hashlib.sha256()

    for r in rows:
        qid = int(r["source_question_id"])
        opts = json.loads(r["options_json"])
        exps = json.loads(r["option_explanations_json"])
        correct = str(r["correct_option"] or "").strip().lower()
        if not isinstance(opts, list) or len(opts) != len(LETTERS) or any(not str(x).strip() for x in opts):
            raise ValueError(f"Opciones inválidas en question_id={qid}")
        if correct not in LETTERS:
            raise ValueError(f"Clave inválida '{correct}' en question_id={qid}")
        if not isinstance(exps, dict) or set(exps.keys()) != set(LETTERS):
            raise ValueError(f"Explicaciones por opción inválidas en question_id={qid}")

        item = {
            "id": qid,
            "area_id": int(r["area_id"]),
            "area": str(r["area"]),
            "sub_area_id": int(r["sub_area_id"]),
            "sub_area": str(r["sub_area"]),
            "question_title": str(r["question_title"]),
            "vignette": str(r["vignette"]),
            "options_json": json.dumps(opts, ensure_ascii=False),
            "correct_option": correct,
            "explanation_correct": str(r["explanation_correct"]),
            "option_explanations_json": json.dumps(exps, ensure_ascii=False),
            "updated_at": str(r["updated_at"]),
        }
        hasher.update(json.dumps(item, ensure_ascii=False, sort_keys=True).encode("utf-8"))
        subareas.add(item["sub_area_id"])  # type: ignore[arg-type]
        validated.append(item)

    version = source_version or hasher.hexdigest()[:12]
    now = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    ids_sql = ", ".join(str(item["id"]) for item in validated)

    lines: list[str] = [
        f"DELETE FROM special_mcqs WHERE id NOT IN ({ids_sql});",
    ]
    for item in validated:
        lines.append(
            "INSERT INTO special_mcqs ("
            "id, area_id, area, sub_area_id, sub_area, question_title, "
            "vignette, options_json, correct_option, explanation_correct, "
            "option_explanations_json, updated_at"
            ") VALUES ("
            f"{item['id']}, {item['area_id']}, {_q(item['area'])}, {item['sub_area_id']}, {_q(item['sub_area'])}, "
            f"{_q(item['question_title'])}, {_q(item['vignette'])}, {_q(item['options_json'])}, "
            f"{_q(item['correct_option'])}, {_q(item['explanation_correct'])}, "
            f"{_q(item['option_explanations_json'])}, {_q(item['updated_at'])}"
            ") ON CONFLICT(id) DO UPDATE SET "
            "area_id=excluded.area_id, area=excluded.area, sub_area_id=excluded.sub_area_id, "
            "sub_area=excluded.sub_area, question_title=excluded.question_title, "
            "vignette=excluded.vignette, options_json=excluded.options_json, "
            "correct_option=excluded.correct_option, explanation_correct=excluded.explanation_correct, "
            "option_explanations_json=excluded.option_explanations_json, updated_at=excluded.updated_at;"
        )

    for key, value in (
        ("special_source_version", version),
        ("special_generated_at", now),
        ("special_count", str(len(validated))),
    ):
        lines.append(
            "INSERT INTO deck_meta (key, value) VALUES "
            f"({_q(key)}, {_q(value)}) "
            "ON CONFLICT(key) DO UPDATE SET value=excluded.value;"
        )

    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {
        "sql": str(target),
        "exported": len(validated),
        "subareas": len(subareas),
        "source_version": version,
    }
```

Añadir en `src/eunacom_etl/cli.py` justo debajo de `publish_sindecon_cmd` (~línea 427):

```python
@app.command(name="publish-special-mcqs")
def publish_special_mcqs_cmd(
    sql: Path = typer.Option(
        Path("data/decks/special_mcqs_seed.sql"),
        "--sql",
        help="Seed SQL idempotente de special_mcqs para Cloudflare D1",
    ),
    special_db: Path | None = typer.Option(
        None, "--special-db", help="Ruta a special_mcqs.db (default config.SPECIAL_MCQS_DB_PATH)"
    ),
    version: str | None = typer.Option(
        None, "--version", help="Etiqueta de versión para deck_meta (default sha256 corto)"
    ),
) -> None:
    """Exporta los casos clínicos `critic_passed` a SQL para la tabla D1 `special_mcqs`."""
    from .cards.special_d1_seed import export_special_mcqs_sql

    try:
        report = export_special_mcqs_sql(sql, special_db=special_db, source_version=version)
    except (FileNotFoundError, ValueError) as exc:
        rprint(f"[red]{exc}[/red]")
        raise typer.Exit(code=1)

    rprint(
        f"[green]✔[/green] Exportados {report['exported']} casos especiales "
        f"({report['subareas']} subáreas) → {report['sql']}"
    )
    rprint(f"  special_source_version: {report['source_version']}")
```

- [ ] **Step 4: Verificar GREEN y suite completa en `eunacom`**

Run:
`.\.venv\Scripts\python.exe -m pytest tests/test_special_d1_seed.py -v`
`.\.venv\Scripts\python.exe -m pytest tests/ -q`
Expected: `test_special_d1_seed.py` pasa 3/3 y suite completa verde sin regresiones.

- [ ] **Step 5: Commit en `eunacom`**

```bash
git add src/eunacom_etl/cards/special_d1_seed.py src/eunacom_etl/cli.py tests/test_special_d1_seed.py
git commit -m "feat(publish): add special_mcqs D1 SQL exporter and publish-special-mcqs CLI"
```

---

### Task 2 (`sindecon`): Migración D1 `0003_special_mcqs.sql` y primitivas de seguridad (`_security.ts`)

**Repo:** `C:\Users\NOWIS\Documents\sindecon`  
**Files:**
- Create: `app/migrations/0003_special_mcqs.sql`
- Create: `app/functions/api/special/_security.ts`
- Test: `app/functions/api/special/_security.test.ts`

**Interfaces:**
- Consumes: `buildScopedCookieHeader`, `readCookieByName` (`app/functions/api/oauth/_shared.ts`).
- Produces (`app/functions/api/special/_security.ts`):
  - `AttemptTokenPayload`, `parseAllowedEmails`, `isEmailAllowed`, `getChileDayKey`, `encodeZeroWidthWatermark`, `embedZeroWidthWatermark`, `decodeZeroWidthWatermark`, `deriveSpecialHmacSecret`, `signAttemptToken`, `verifyAttemptToken`, `createTurnstilePassCookie`, `hasValidTurnstilePassCookie`, `verifyTurnstileToken`

- [ ] **Step 1: Crear migración D1 `app/migrations/0003_special_mcqs.sql`**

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

-- Historial mínimo por usuario para progreso de subárea y priorización (cero caché en navegador)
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

-- Casos únicos entregados por día calendario Chile (America/Santiago)
CREATE TABLE IF NOT EXISTS special_daily_views (
  day_key TEXT NOT NULL,
  user_email TEXT NOT NULL,
  question_id INTEGER NOT NULL,
  viewed_at TEXT NOT NULL,
  PRIMARY KEY (day_key, user_email, question_id)
);
```

- [ ] **Step 2: Escribir los tests que fallan (`app/functions/api/special/_security.test.ts`)**

```ts
import { describe, it, expect } from 'vitest'
import {
  createTurnstilePassCookie,
  decodeZeroWidthWatermark,
  deriveSpecialHmacSecret,
  embedZeroWidthWatermark,
  getChileDayKey,
  hasValidTurnstilePassCookie,
  isEmailAllowed,
  signAttemptToken,
  verifyAttemptToken,
  verifyTurnstileToken,
} from './_security'

describe('special MCQs security primitives', () => {
  it('allowlist es fail-closed y normaliza mayúsculas/espacios', () => {
    expect(isEmailAllowed('user@test.cl', undefined)).toBe(false)
    expect(isEmailAllowed('user@test.cl', '   ')).toBe(false)
    expect(isEmailAllowed('other@test.cl', 'user@test.cl, admin@test.cl')).toBe(false)
    expect(isEmailAllowed('USER@Test.cl ', ' a@b.cl, user@test.cl ')).toBe(true)
  })

  it('embebe y decodifica watermark Zero-Width sin alterar lectura visual', () => {
    const original = 'Varón de 59 años consulta por disnea.'
    const watermarked = embedZeroWidthWatermark(original, 'doc@eunacom.cl', '2026-12-17')
    expect(watermarked).not.toBe(original)
    expect(watermarked.replace(/[\u200B\u200C\u200D]/g, '')).toBe(original)
    expect(decodeZeroWidthWatermark(watermarked)).toBe('doc@eunacom.cl|2026-12-17')
  })

  it('firma y verifica attemptToken ligado a email y expiración', async () => {
    const secret = deriveSpecialHmacSecret({ OAUTH_COOKIE_SECRET: 'cookie-secret' })
    const now = 1_700_000_000_000
    const token = await signAttemptToken(
      { sub: 'doc@eunacom.cl', qid: 10145, iat: now, exp: now + 60_000 },
      secret,
    )

    const valid = await verifyAttemptToken(token, secret, 'doc@eunacom.cl', now + 5_000)
    expect(valid?.qid).toBe(10145)

    expect(await verifyAttemptToken(token, secret, 'otro@eunacom.cl', now + 5_000)).toBeNull()
    expect(await verifyAttemptToken(token, secret, 'doc@eunacom.cl', now + 61_000)).toBeNull()
    const tampered = `${token.slice(0, -1)}${token.endsWith('a') ? 'b' : 'a'}`
    expect(await verifyAttemptToken(tampered, secret, 'doc@eunacom.cl', now + 5_000)).toBeNull()
  })

  it('cookie de pase Turnstile solo acepta mismo correo y vigencia', async () => {
    const secret = 'ts-secret'
    const header = await createTurnstilePassCookie(
      'doc@eunacom.cl',
      secret,
      'https://app.test/api/special-mcqs/next',
      1_700_000_000_000,
    )
    expect(header).toContain('Path=/api/special-mcqs')
    expect(header).toContain('HttpOnly')
    const cookie = header.split(';')[0]!
    const req = new Request('https://app.test/api/special-mcqs/next', { headers: { cookie } })

    expect(await hasValidTurnstilePassCookie(req, secret, 'doc@eunacom.cl', 1_700_000_010_000)).toBe(true)
    expect(await hasValidTurnstilePassCookie(req, secret, 'otro@eunacom.cl', 1_700_000_010_000)).toBe(false)
    expect(await hasValidTurnstilePassCookie(req, secret, 'doc@eunacom.cl', 1_700_002_000_000)).toBe(false)
  })

  it('getChileDayKey calcula YYYY-MM-DD en America/Santiago', () => {
    // 2026-12-18 01:30Z corresponde a 2026-12-17 22:30 CLT (UTC-3)
    const utcMs = Date.UTC(2026, 11, 18, 1, 30, 0)
    expect(getChileDayKey(utcMs)).toBe('2026-12-17')
  })

  it('verifyTurnstileToken consulta siteverify y respeta success booleano', async () => {
    const okFetch = (async () =>
      new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch
    const failFetch = (async () =>
      new Response(JSON.stringify({ success: false }), { status: 200 })) as unknown as typeof fetch

    expect(await verifyTurnstileToken('tok', 'sec', '1.2.3.4', okFetch)).toBe(true)
    expect(await verifyTurnstileToken('tok', 'sec', '1.2.3.4', failFetch)).toBe(false)
    expect(await verifyTurnstileToken('', 'sec', '1.2.3.4', okFetch)).toBe(false)
  })
})
```

- [ ] **Step 3: Correr test para confirmar RED**

Run: `npx vitest run functions/api/special/_security.test.ts` (desde `C:\Users\NOWIS\Documents\sindecon\app`)  
Expected: FAIL (`Cannot find module './_security'`).

- [ ] **Step 4: Implementar `app/functions/api/special/_security.ts`**

```ts
import { buildScopedCookieHeader, readCookieByName } from '../oauth/_shared'
import { fromBase64Url, toBase64Url } from '../../../shared/webauthnCrypto'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export const TURNSTILE_PASS_COOKIE_NAME = 'sindecon_special_ts'
export const TURNSTILE_PASS_PATH = '/api/special-mcqs'
export const TURNSTILE_PASS_TTL_SECONDS = 1800

export interface AttemptTokenPayload {
  sub: string
  qid: number
  iat: number
  exp: number
}

interface TurnstileCookiePayload {
  sub: string
  exp: number
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

export function parseAllowedEmails(raw?: string): Set<string> {
  if (!raw) return new Set()
  return new Set(
    raw
      .split(/[\s,;]+/)
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  )
}

export function isEmailAllowed(email: string, rawAllowlist?: string): boolean {
  const allowed = parseAllowedEmails(rawAllowlist)
  if (allowed.size === 0) return false
  return allowed.has(normalizeEmail(email))
}

export function getChileDayKey(nowMs = Date.now()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Santiago',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(nowMs))
}

const ZW_ZERO = '\u200B'
const ZW_ONE = '\u200C'
const ZW_GUARD = '\u200D'

export function encodeZeroWidthWatermark(email: string, dayKey: string): string {
  const bytes = encoder.encode(`${normalizeEmail(email)}|${dayKey}`)
  const bits = Array.from(bytes)
    .map((b) =>
      b
        .toString(2)
        .padStart(8, '0')
        .replace(/0/g, ZW_ZERO)
        .replace(/1/g, ZW_ONE),
    )
    .join('')
  return `${ZW_GUARD}${bits}${ZW_GUARD}`
}

export function embedZeroWidthWatermark(text: string, email: string, dayKey: string): string {
  const mark = encodeZeroWidthWatermark(email, dayKey)
  const spaceIdx = text.indexOf(' ')
  if (spaceIdx <= 0) return `${text}${mark}`
  return `${text.slice(0, spaceIdx)}${mark}${text.slice(spaceIdx)}`
}

export function decodeZeroWidthWatermark(text: string): string | null {
  const match = text.match(/\u200D([\u200B\u200C]+)\u200D/)
  if (!match?.[1]) return null
  const binary = match[1].replace(/\u200B/g, '0').replace(/\u200C/g, '1')
  if (binary.length % 8 !== 0) return null
  const bytes = new Uint8Array(binary.length / 8)
  for (let i = 0; i < bytes.length; i += 1) {
    bytes[i] = Number.parseInt(binary.slice(i * 8, (i + 1) * 8), 2)
  }
  return decoder.decode(bytes)
}

export function deriveSpecialHmacSecret(env: {
  SPECIAL_TOKEN_SECRET?: string
  OAUTH_COOKIE_SECRET?: string
}): string {
  const explicit = env.SPECIAL_TOKEN_SECRET?.trim()
  if (explicit) return explicit
  const base = env.OAUTH_COOKIE_SECRET?.trim() ?? ''
  return `special-mcq-v1:${base}`
}

async function importHmacKey(secret: string, usage: 'sign' | 'verify'): Promise<CryptoKey> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(secret))
  return crypto.subtle.importKey(
    'raw',
    hash,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    [usage],
  )
}

async function signRawToken(dataObj: unknown, secret: string): Promise<string> {
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(dataObj)))
  const key = await importHmacKey(secret, 'sign')
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadB64))
  return `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`
}

async function verifyRawToken<T>(token: string, secret: string): Promise<T | null> {
  const dot = token.indexOf('.')
  if (dot <= 0) return null
  const payloadB64 = token.slice(0, dot)
  const sigB64 = token.slice(dot + 1)
  const sigBytes = fromBase64Url(sigB64)
  if (!sigBytes) return null
  const key = await importHmacKey(secret, 'verify')
  const ok = await crypto.subtle.verify(
    'HMAC',
    key,
    new Uint8Array(sigBytes).buffer,
    encoder.encode(payloadB64),
  )
  if (!ok) return null
  const payloadBytes = fromBase64Url(payloadB64)
  if (!payloadBytes) return null
  try {
    return JSON.parse(decoder.decode(payloadBytes)) as T
  } catch {
    return null
  }
}

export async function signAttemptToken(payload: AttemptTokenPayload, secret: string): Promise<string> {
  return signRawToken(
    { ...payload, sub: normalizeEmail(payload.sub) },
    secret,
  )
}

export async function verifyAttemptToken(
  token: string,
  secret: string,
  expectedEmail: string,
  nowMs = Date.now(),
): Promise<AttemptTokenPayload | null> {
  if (!token) return null
  const parsed = await verifyRawToken<Partial<AttemptTokenPayload>>(token, secret)
  if (
    !parsed ||
    typeof parsed.sub !== 'string' ||
    typeof parsed.qid !== 'number' ||
    !Number.isInteger(parsed.qid) ||
    typeof parsed.iat !== 'number' ||
    typeof parsed.exp !== 'number'
  ) {
    return null
  }
  if (parsed.sub !== normalizeEmail(expectedEmail)) return null
  if (parsed.exp <= nowMs) return null
  return parsed as AttemptTokenPayload
}

export async function createTurnstilePassCookie(
  email: string,
  secret: string,
  requestUrl: string,
  nowMs = Date.now(),
): Promise<string> {
  const token = await signRawToken(
    { sub: normalizeEmail(email), exp: nowMs + TURNSTILE_PASS_TTL_SECONDS * 1000 },
    secret,
  )
  return buildScopedCookieHeader({
    name: TURNSTILE_PASS_COOKIE_NAME,
    value: token,
    path: TURNSTILE_PASS_PATH,
    maxAgeSeconds: TURNSTILE_PASS_TTL_SECONDS,
    requestUrl,
  })
}

export async function hasValidTurnstilePassCookie(
  request: Request,
  secret: string,
  email: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const raw = readCookieByName(request, TURNSTILE_PASS_COOKIE_NAME)
  if (!raw) return false
  const parsed = await verifyRawToken<Partial<TurnstileCookiePayload>>(raw, secret)
  if (!parsed || typeof parsed.sub !== 'string' || typeof parsed.exp !== 'number') return false
  return parsed.sub === normalizeEmail(email) && parsed.exp > nowMs
}

export async function verifyTurnstileToken(
  token: string,
  secretKey: string,
  remoteIp?: string | null,
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const clean = token.trim()
  if (!clean || !secretKey.trim()) return false
  const body = new URLSearchParams({ secret: secretKey.trim(), response: clean })
  if (remoteIp?.trim()) body.set('remoteip', remoteIp.trim())
  try {
    const res = await fetchFn('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
    if (!res.ok) return false
    const json = (await res.json()) as { success?: unknown }
    return json.success === true
  } catch {
    return false
  }
}
```

- [ ] **Step 5: Verificar GREEN y Commit**

Run: `npx vitest run functions/api/special/_security.test.ts`  
Expected: PASS (6/6 tests).

```bash
git add app/migrations/0003_special_mcqs.sql app/functions/api/special/_security.ts app/functions/api/special/_security.test.ts
git commit -m "feat(special-mcqs): add D1 schema migration and HMAC/watermark/Turnstile security primitives"
```

---

### Task 3 (`sindecon`): API 1-a-1 `/api/special-mcqs/*` (`special-mcqs.ts`) y ruta en `worker.ts`

**Repo:** `C:\Users\NOWIS\Documents\sindecon`  
**Files:**
- Create: `app/functions/api/special-mcqs.ts`
- Modify: `app/worker.ts:1-56`
- Test: `app/functions/api/special-mcqs.test.ts`

**Interfaces:**
- Consumes: `readAuthSessionCookie` (`auth/_session.ts`), `jsonResponse`, `validateSameOriginPost`, `CfPagesContext`, `OAuthEnv` (`oauth/_shared.ts`), `DecksDb` (`decks.ts`), helpers de `special/_security.ts`.
- Produces:
  - `DAILY_SPECIAL_QUOTA = 20`
  - `SpecialMcqsEnv` (`DECKS_DB`, `OAUTH_COOKIE_SECRET`, `SPECIAL_ALLOWED_EMAILS`, `SPECIAL_TOKEN_SECRET`, `TURNSTILE_SECRET_KEY`)
  - `onRequest(context: CfPagesContext, deps?: { fetchFn?: typeof fetch; nowMs?: () => number }): Promise<Response>`
  - Rutas en `worker.ts`: `/api/special-mcqs/catalog`, `/api/special-mcqs/next`, `/api/special-mcqs/answer`.

- [ ] **Step 1: Escribir tests completos de endpoints (`app/functions/api/special-mcqs.test.ts`)**

```ts
import { describe, it, expect } from 'vitest'
import { createAuthCookieHeader } from './auth/_session'
import type { DecksDb } from './decks'
import type { CfPagesContext } from './oauth/_shared'
import {
  createTurnstilePassCookie,
  decodeZeroWidthWatermark,
  deriveSpecialHmacSecret,
} from './special/_security'
import { DAILY_SPECIAL_QUOTA, onRequest, type SpecialMcqsEnv } from './special-mcqs'

const SECRET = 'cookie-secret-123'
const ALLOWED = 'doc@eunacom.cl'

interface McqRow {
  id: number
  area_id: number
  area: string
  sub_area_id: number
  sub_area: string
  question_title: string
  vignette: string
  options_json: string
  correct_option: string
  explanation_correct: string
  option_explanations_json: string
}

function makeSampleQuestions(count = 25): McqRow[] {
  return Array.from({ length: count }, (_, i) => ({
    id: 1000 + i,
    area_id: 1,
    area: 'Medicina interna',
    sub_area_id: i < 22 ? 1 : 2,
    sub_area: i < 22 ? 'Cardiología' : 'Endocrinología',
    question_title: `Caso clínico ${i}`,
    vignette: `Paciente de ${40 + i} años acude al CESFAM por cuadro clínico ${i}.`,
    options_json: JSON.stringify(['Opción A', 'Opción B', 'Opción C', 'Opción D', 'Opción E']),
    correct_option: 'c',
    explanation_correct: `Fundamento fisiopatológico del caso ${i}.`,
    option_explanations_json: JSON.stringify({
      a: 'Distractor A',
      b: 'Distractor B',
      c: 'Correcta C',
      d: 'Distractor D',
      e: 'Distractor E',
    }),
  }))
}

function createMockDb(questions: McqRow[]) {
  const attempts = new Map<string, { user_email: string; question_id: number; attempts_count: number; last_chosen: string; is_correct: number; last_answered_at: string }>()
  const dailyViews = new Set<string>()
  const rateCounts = new Map<string, number>()

  const db = {
    prepare(sql: string) {
      const exec = (binds: unknown[]) => {
        const all = async <T = Record<string, unknown>>() => {
          if (sql.includes('FROM special_mcqs m') && sql.includes('GROUP BY')) {
            const email = String(binds[0] ?? '')
            const grouped = new Map<number, { area_id: number; area: string; sub_area_id: number; sub_area: string; total: number; answered: number; correct: number }>()
            for (const q of questions) {
              const prev = grouped.get(q.sub_area_id) ?? {
                area_id: q.area_id,
                area: q.area,
                sub_area_id: q.sub_area_id,
                sub_area: q.sub_area,
                total: 0,
                answered: 0,
                correct: 0,
              }
              prev.total += 1
              const att = attempts.get(`${email}:${q.id}`)
              if (att) {
                prev.answered += 1
                if (att.is_correct === 1) prev.correct += 1
              }
              grouped.set(q.sub_area_id, prev)
            }
            return { results: Array.from(grouped.values()) as unknown as T[] }
          }

          if (sql.includes('FROM special_mcqs m') && sql.includes('WHERE m.sub_area_id = ?')) {
            const [dayKey, emailViews, emailAtt, subAreaId] = binds as [string, string, string, number]
            const rows = questions
              .filter((q) => q.sub_area_id === Number(subAreaId))
              .map((q) => {
                const att = attempts.get(`${emailAtt}:${q.id}`)
                const viewedToday = dailyViews.has(`${dayKey}:${emailViews}:${q.id}`) ? 1 : 0
                return {
                  id: q.id,
                  area_id: q.area_id,
                  area: q.area,
                  sub_area_id: q.sub_area_id,
                  sub_area: q.sub_area,
                  question_title: q.question_title,
                  vignette: q.vignette,
                  options_json: q.options_json,
                  viewed_today: viewedToday,
                  answered: att ? 1 : 0,
                  is_correct: att?.is_correct ?? null,
                  last_answered_at: att?.last_answered_at ?? null,
                }
              })
            return { results: rows as unknown as T[] }
          }

          return { results: [] as T[] }
        }

        const first = async <T = Record<string, unknown>>() => {
          if (sql.includes('INTO rate_limits')) {
            const bucket = String(binds[0])
            const count = (rateCounts.get(bucket) ?? 0) + 1
            rateCounts.set(bucket, count)
            return { count } as unknown as T
          }
          if (sql.includes('COUNT(*) AS cnt FROM special_daily_views')) {
            const [dayKey, email] = binds as [string, string]
            const prefix = `${dayKey}:${email}:`
            const cnt = Array.from(dailyViews).filter((k) => k.startsWith(prefix)).length
            return { cnt } as unknown as T
          }
          if (sql.includes('COUNT(*) AS total FROM special_mcqs')) {
            const subAreaId = Number(binds[0])
            return { total: questions.filter((q) => q.sub_area_id === subAreaId).length } as unknown as T
          }
          if (sql.includes('SELECT correct_option, explanation_correct, option_explanations_json')) {
            const qid = Number(binds[0])
            const q = questions.find((item) => item.id === qid) ?? null
            return q as unknown as T | null
          }
          return null
        }

        const run = async () => {
          if (sql.includes('INSERT OR IGNORE INTO special_daily_views')) {
            const [dayKey, email, qid] = binds as [string, string, number]
            dailyViews.add(`${dayKey}:${email}:${qid}`)
          } else if (sql.includes('INSERT INTO special_attempts')) {
            const [email, qid, chosen, isCorrect, firstAt, lastAt] = binds as [string, number, string, number, string, string]
            const key = `${email}:${qid}`
            const prev = attempts.get(key)
            attempts.set(key, {
              user_email: email,
              question_id: qid,
              attempts_count: (prev?.attempts_count ?? 0) + 1,
              last_chosen: chosen,
              is_correct: isCorrect,
              last_answered_at: lastAt || firstAt,
            })
          }
          return { success: true }
        }

        return { all, first, run }
      }

      return {
        bind: (...values: unknown[]) => exec(values),
        all: () => exec([]).all(),
        first: () => exec([]).first(),
      }
    },
  }

  return { db: db as unknown as DecksDb, dailyViews, attempts }
}

async function authCookie(email = ALLOWED): Promise<string> {
  const header = await createAuthCookieHeader(
    { sub: 'u1', email, name: 'Dr. Test', method: 'google' },
    SECRET,
    'https://app.test/api/auth/session',
  )
  return header.split(';')[0]!
}

function makeCtx(
  url: string,
  opts: {
    method?: string
    cookie?: string
    body?: unknown
    db?: DecksDb
    allowlist?: string
    turnstileSecret?: string
  } = {},
): CfPagesContext {
  const headers: Record<string, string> = { Origin: 'https://app.test' }
  if (opts.cookie) headers.cookie = opts.cookie
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json'
  return {
    request: new Request(`https://app.test${url}`, {
      method: opts.method ?? 'GET',
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }),
    env: {
      DECKS_DB: opts.db,
      OAUTH_COOKIE_SECRET: SECRET,
      SPECIAL_ALLOWED_EMAILS: opts.allowlist,
      TURNSTILE_SECRET_KEY: opts.turnstileSecret,
    } as SpecialMcqsEnv as CfPagesContext['env'],
  } as CfPagesContext
}

describe('API protegida /api/special-mcqs/*', () => {
  it('rechaza 401 sin sesión y 403 si allowlist vacía o correo no autorizado', async () => {
    const { db } = createMockDb(makeSampleQuestions(5))
    const r401 = await onRequest(makeCtx('/api/special-mcqs/catalog', { db, allowlist: ALLOWED }))
    expect(r401.status).toBe(401)

    const badCookie = await authCookie('intruder@test.cl')
    const r403 = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie: badCookie, allowlist: ALLOWED }),
    )
    expect(r403.status).toBe(403)

    const okCookie = await authCookie(ALLOWED)
    const rEmpty = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie: okCookie, allowlist: '' }),
    )
    expect(rEmpty.status).toBe(403)
  })

  it('GET /catalog entrega conteo por área/subárea y cuota sin filtrar preguntas', async () => {
    const { db } = createMockDb(makeSampleQuestions(25))
    const cookie = await authCookie()
    const res = await onRequest(
      makeCtx('/api/special-mcqs/catalog', { db, cookie, allowlist: ALLOWED }),
    )
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toContain('no-store')
    const data = (await res.json()) as {
      areas: Array<{ area: string; subareas: Array<{ total: number }> }>
      quota: { limit: number; remainingToday: number }
    }
    expect(data.quota.limit).toBe(DAILY_SPECIAL_QUOTA)
    expect(data.quota.remainingToday).toBe(20)
    expect(JSON.stringify(data)).not.toContain('CESFAM')
    expect(JSON.stringify(data)).not.toContain('correct_option')
  })

  it('POST /next entrega 1 caso con watermark sin clave y POST /answer valida HMAC y guarda intento', async () => {
    const { db, attempts } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()
    const nextRes = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1 },
      }),
    )
    expect(nextRes.status).toBe(200)
    const nextJson = (await nextRes.json()) as {
      case: { id: number; vignette: string; options: Record<string, string>; watermarkLabel: string }
      attemptToken: string
      quota: { usedToday: number; remainingToday: number }
    }
    expect(nextJson.quota.usedToday).toBe(1)
    expect(nextJson.quota.remainingToday).toBe(19)
    expect(Object.keys(nextJson.case.options)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(decodeZeroWidthWatermark(nextJson.case.vignette)).toContain(ALLOWED)
    expect(JSON.stringify(nextJson)).not.toContain('correctOption')
    expect(JSON.stringify(nextJson)).not.toContain('explanationCorrect')

    // Token de otro usuario falla 403
    const otherCookie = await authCookie('otro@eunacom.cl')
    const crossRes = await onRequest(
      makeCtx('/api/special-mcqs/answer', {
        method: 'POST',
        cookie: otherCookie,
        db,
        allowlist: `${ALLOWED}, otro@eunacom.cl`,
        body: { attemptToken: nextJson.attemptToken, chosenOption: 'c' },
      }),
    )
    expect(crossRes.status).toBe(403)

    // Usuario dueño responde y recibe clave + explicaciones con watermark
    const ansRes = await onRequest(
      makeCtx('/api/special-mcqs/answer', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { attemptToken: nextJson.attemptToken, chosenOption: 'c' },
      }),
    )
    expect(ansRes.status).toBe(200)
    const ansJson = (await ansRes.json()) as {
      isCorrect: boolean
      correctOption: string
      explanationCorrect: string
      optionExplanations: Record<string, string>
    }
    expect(ansJson.isCorrect).toBe(true)
    expect(ansJson.correctOption).toBe('c')
    expect(decodeZeroWidthWatermark(ansJson.explanationCorrect)).toContain(ALLOWED)
    expect(Object.keys(ansJson.optionExplanations)).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(attempts.size).toBe(1)
  })

  it('aplica cuota diaria de 20 casos nuevos y 429 al excederla', async () => {
    const { db } = createMockDb(makeSampleQuestions(25))
    const cookie = await authCookie()
    const seen: number[] = []
    for (let i = 0; i < 20; i += 1) {
      const r = await onRequest(
        makeCtx('/api/special-mcqs/next', {
          method: 'POST',
          cookie,
          db,
          allowlist: ALLOWED,
          body: { subAreaId: 1, excludeIds: seen },
        }),
      )
      expect(r.status).toBe(200)
      const body = (await r.json()) as { case: { id: number } }
      seen.push(body.case.id)
    }

    // Caso 21 nuevo en otra subárea devuelve 429 daily_quota_reached
    const over = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 2 },
      }),
    )
    expect(over.status).toBe(429)
    expect(((await over.json()) as { error: string }).error).toBe('daily_quota_reached')

    // Re-revisar uno ya abierto hoy en subárea 1 con reviewTodayOnly sí permite sin gastar nueva cuota
    const replay = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        body: { subAreaId: 1, reviewTodayOnly: true },
      }),
    )
    expect(replay.status).toBe(200)
  })

  it('exige Turnstile solo cuando TURNSTILE_SECRET_KEY está configurada y emite cookie de pase', async () => {
    const { db } = createMockDb(makeSampleQuestions(5))
    const cookie = await authCookie()

    // Sin token ni cookie de pase -> 403 turnstile_required
    const blocked = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 1 },
      }),
    )
    expect(blocked.status).toBe(403)
    expect(((await blocked.json()) as { error: string }).error).toBe('turnstile_required')

    // Con token Turnstile válido -> 200 y Set-Cookie de pase
    const fakeFetch = (async () =>
      new Response(JSON.stringify({ success: true }), { status: 200 })) as unknown as typeof fetch
    const unlocked = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 1, turnstileToken: 'ok-token' },
      }),
      { fetchFn: fakeFetch },
    )
    expect(unlocked.status).toBe(200)
    const setPass = unlocked.headers.get('Set-Cookie') ?? ''
    expect(setPass).toContain('sindecon_special_ts=')

    // Con cookie de pase previa ya no pide nuevo token
    const tsCookie = await createTurnstilePassCookie(
      ALLOWED,
      deriveSpecialHmacSecret({ OAUTH_COOKIE_SECRET: SECRET }),
      'https://app.test/api/special-mcqs/next',
    )
    const withPass = await onRequest(
      makeCtx('/api/special-mcqs/next', {
        method: 'POST',
        cookie: `${cookie}; ${tsCookie.split(';')[0]}`,
        db,
        allowlist: ALLOWED,
        turnstileSecret: 'ts-secret',
        body: { subAreaId: 1 },
      }),
    )
    expect(withPass.status).toBe(200)
  })
})
```

- [ ] **Step 2: Correr tests para confirmar RED**

Run: `npx vitest run functions/api/special-mcqs.test.ts`  
Expected: FAIL (`Cannot find module './special-mcqs'`).

- [ ] **Step 3: Implementar `app/functions/api/special-mcqs.ts` y registrar ruta en `app/worker.ts`**

Crear `app/functions/api/special-mcqs.ts`:

```ts
import { readAuthSessionCookie } from './auth/_session'
import type { DecksDb } from './decks'
import { jsonResponse, validateSameOriginPost, type CfPagesContext, type OAuthEnv } from './oauth/_shared'
import {
  createTurnstilePassCookie,
  deriveSpecialHmacSecret,
  embedZeroWidthWatermark,
  getChileDayKey,
  hasValidTurnstilePassCookie,
  isEmailAllowed,
  normalizeEmail,
  signAttemptToken,
  verifyAttemptToken,
  verifyTurnstileToken,
} from './special/_security'

export const DAILY_SPECIAL_QUOTA = 20
const MINUTE_LIMIT = 60
const ATTEMPT_TTL_MS = 30 * 60 * 1000
const LETTERS = ['a', 'b', 'c', 'd', 'e'] as const

type Letter = (typeof LETTERS)[number]

export interface SpecialMcqsEnv extends OAuthEnv {
  DECKS_DB?: DecksDb
  SPECIAL_ALLOWED_EMAILS?: string
  SPECIAL_TOKEN_SECRET?: string
  TURNSTILE_SECRET_KEY?: string
}

interface SpecialCatalogRow {
  area_id: number
  area: string
  sub_area_id: number
  sub_area: string
  total: number
  answered: number
  correct: number
}

interface CandidateRow {
  id: number
  area_id: number
  area: string
  sub_area_id: number
  sub_area: string
  question_title: string
  vignette: string
  options_json: string
  viewed_today: number
  answered: number
  is_correct: number | null
  last_answered_at: string | null
}

type DbRunHandle = {
  bind(...values: unknown[]): {
    run?: () => Promise<unknown>
    first<T = Record<string, unknown>>(): Promise<T | null>
    all<T = Record<string, unknown>>(): Promise<{ results: T[] }>
  }
}

async function execWrite(db: DecksDb, sql: string, ...values: unknown[]): Promise<void> {
  const stmt = (db as unknown as { prepare(s: string): DbRunHandle }).prepare(sql).bind(...values)
  if (typeof stmt.run === 'function') {
    await stmt.run()
  } else {
    await stmt.first()
  }
}

async function bumpMinuteLimit(db: DecksDb, email: string, nowMs: number): Promise<number | null> {
  const windowStart = Math.floor(nowMs / 1000 / 60) * 60
  const row = await db
    .prepare(
      `INSERT INTO rate_limits (bucket, window_start, count) VALUES (?, ?, 1)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start = excluded.window_start
                      THEN rate_limits.count + 1 ELSE 1 END,
         window_start = excluded.window_start
       RETURNING count`,
    )
    .bind(`special:m:${email}`, windowStart)
    .first<{ count: number }>()
  if ((row?.count ?? 1) > MINUTE_LIMIT) {
    return 60 - (Math.floor(nowMs / 1000) % 60)
  }
  return null
}

async function getUsedToday(db: DecksDb, dayKey: string, email: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS cnt FROM special_daily_views WHERE day_key = ? AND user_email = ?')
    .bind(dayKey, email)
    .first<{ cnt: number }>()
  return Number(row?.cnt ?? 0)
}

function buildQuota(usedToday: number, dayKey: string) {
  return {
    limit: DAILY_SPECIAL_QUOTA,
    usedToday,
    remainingToday: Math.max(0, DAILY_SPECIAL_QUOTA - usedToday),
    dayKey,
    timeZone: 'America/Santiago',
  }
}

function toOptionMap(optionsJson: string): Record<Letter, string> {
  const parsed = JSON.parse(optionsJson) as string[]
  return {
    a: parsed[0] ?? '',
    b: parsed[1] ?? '',
    c: parsed[2] ?? '',
    d: parsed[3] ?? '',
    e: parsed[4] ?? '',
  }
}

export async function onRequest(
  context: CfPagesContext,
  deps: { fetchFn?: typeof fetch; nowMs?: () => number } = {},
): Promise<Response> {
  const env = context.env as SpecialMcqsEnv
  const nowMs = (deps.nowMs ?? Date.now)()

  const db = env.DECKS_DB
  if (!db) return jsonResponse({ error: 'decks_not_configured' }, 503)

  const cookieSecret = env.OAUTH_COOKIE_SECRET?.trim()
  if (!cookieSecret) return jsonResponse({ error: 'server_not_configured' }, 500)

  const session = await readAuthSessionCookie(context.request, cookieSecret)
  if (!session) return jsonResponse({ error: 'unauthorized' }, 401)

  const email = normalizeEmail(session.user.email)
  if (!isEmailAllowed(email, env.SPECIAL_ALLOWED_EMAILS)) {
    return jsonResponse({ error: 'special_access_denied' }, 403)
  }

  const retryAfter = await bumpMinuteLimit(db, email, nowMs)
  if (retryAfter !== null) {
    return jsonResponse({ error: 'rate_limited', retry_after: retryAfter }, 429, {
      'Retry-After': String(retryAfter),
    })
  }

  const hmacSecret = deriveSpecialHmacSecret(env)
  const { pathname } = new URL(context.request.url)
  const action = pathname.replace(/^\/api\/special-mcqs\/?/, '')

  if (action === 'catalog') {
    if (context.request.method !== 'GET') {
      return jsonResponse({ error: 'method_not_allowed' }, 405, { Allow: 'GET' })
    }
    return handleCatalog(db, context.request, env, hmacSecret, email, nowMs)
  }

  if (action === 'next' || action === 'answer') {
    const postErr = validateSameOriginPost(context.request)
    if (postErr) return postErr
    if (action === 'next') {
      return handleNext(db, context.request, env, hmacSecret, email, nowMs, deps.fetchFn)
    }
    return handleAnswer(db, context.request, hmacSecret, email, nowMs)
  }

  return jsonResponse({ error: 'not_found' }, 404)
}

async function handleCatalog(
  db: DecksDb,
  request: Request,
  env: SpecialMcqsEnv,
  hmacSecret: string,
  email: string,
  nowMs: number,
): Promise<Response> {
  const dayKey = getChileDayKey(nowMs)
  const [rowsRes, usedToday] = await Promise.all([
    db
      .prepare(
        `SELECT m.area_id, m.area, m.sub_area_id, m.sub_area,
                COUNT(*) AS total,
                SUM(CASE WHEN a.question_id IS NOT NULL THEN 1 ELSE 0 END) AS answered,
                SUM(CASE WHEN a.is_correct = 1 THEN 1 ELSE 0 END) AS correct
           FROM special_mcqs m
           LEFT JOIN special_attempts a
             ON a.question_id = m.id AND a.user_email = ?
          GROUP BY m.area_id, m.area, m.sub_area_id, m.sub_area
          ORDER BY m.area_id, m.sub_area_id`,
      )
      .bind(email)
      .all<SpecialCatalogRow>(),
    getUsedToday(db, dayKey, email),
  ])

  const byArea = new Map<
    number,
    {
      areaId: number
      area: string
      subareas: Array<{ subAreaId: number; subArea: string; total: number; answered: number; correct: number }>
    }
  >()
  for (const row of rowsRes.results) {
    const group = byArea.get(row.area_id) ?? { areaId: row.area_id, area: row.area, subareas: [] }
    group.subareas.push({
      subAreaId: Number(row.sub_area_id),
      subArea: row.sub_area,
      total: Number(row.total),
      answered: Number(row.answered ?? 0),
      correct: Number(row.correct ?? 0),
    })
    byArea.set(row.area_id, group)
  }

  const turnstileRequired = Boolean(env.TURNSTILE_SECRET_KEY?.trim())
  const hasTurnstilePass = turnstileRequired
    ? await hasValidTurnstilePassCookie(request, hmacSecret, email, nowMs)
    : true

  return jsonResponse({
    areas: Array.from(byArea.values()),
    quota: buildQuota(usedToday, dayKey),
    turnstileRequired,
    hasTurnstilePass,
  })
}

async function handleNext(
  db: DecksDb,
  request: Request,
  env: SpecialMcqsEnv,
  hmacSecret: string,
  email: string,
  nowMs: number,
  fetchFn?: typeof fetch,
): Promise<Response> {
  let body: { subAreaId?: unknown; excludeIds?: unknown; turnstileToken?: unknown; reviewTodayOnly?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400)
  }

  const subAreaId = Number(body?.subAreaId)
  if (!Number.isInteger(subAreaId) || subAreaId <= 0) {
    return jsonResponse({ error: 'invalid_subarea' }, 400)
  }

  let newTurnstileCookie: string | null = null
  const turnstileSecret = env.TURNSTILE_SECRET_KEY?.trim()
  if (turnstileSecret) {
    const hasPass = await hasValidTurnstilePassCookie(request, hmacSecret, email, nowMs)
    if (!hasPass) {
      const token = typeof body?.turnstileToken === 'string' ? body.turnstileToken : ''
      const ip = request.headers.get('CF-Connecting-IP')
      const ok = await verifyTurnstileToken(token, turnstileSecret, ip, fetchFn)
      if (!ok) {
        return jsonResponse({ error: 'turnstile_required' }, 403)
      }
      newTurnstileCookie = await createTurnstilePassCookie(email, hmacSecret, request.url, nowMs)
    }
  }

  const dayKey = getChileDayKey(nowMs)
  const usedToday = await getUsedToday(db, dayKey, email)
  const reviewTodayOnly = body?.reviewTodayOnly === true
  const excludeSet = new Set(
    Array.isArray(body?.excludeIds)
      ? body.excludeIds.filter((x): x is number => typeof x === 'number' && Number.isInteger(x)).slice(-50)
      : [],
  )

  const candidatesRes = await db
    .prepare(
      `SELECT m.id, m.area_id, m.area, m.sub_area_id, m.sub_area, m.question_title,
              m.vignette, m.options_json,
              CASE WHEN v.question_id IS NOT NULL THEN 1 ELSE 0 END AS viewed_today,
              CASE WHEN a.question_id IS NOT NULL THEN 1 ELSE 0 END AS answered,
              a.is_correct,
              a.last_answered_at
         FROM special_mcqs m
         LEFT JOIN special_daily_views v
           ON v.question_id = m.id AND v.day_key = ? AND v.user_email = ?
         LEFT JOIN special_attempts a
           ON a.question_id = m.id AND a.user_email = ?
        WHERE m.sub_area_id = ?`,
    )
    .bind(dayKey, email, email, subAreaId)
    .all<CandidateRow>()

  const allInSubarea = candidatesRes.results
  if (allInSubarea.length === 0) {
    return jsonResponse({ error: 'subarea_not_found' }, 404)
  }

  const freshOrReplay = allInSubarea.filter((c) => !excludeSet.has(c.id))
  const poolBase = freshOrReplay.length > 0 ? freshOrReplay : allInSubarea

  let chosen: CandidateRow | undefined
  if (reviewTodayOnly || usedToday >= DAILY_SPECIAL_QUOTA) {
    const todayPool = poolBase.filter((c) => c.viewed_today === 1)
    if (todayPool.length > 0 && reviewTodayOnly) {
      chosen = todayPool[0]
    } else if (usedToday >= DAILY_SPECIAL_QUOTA) {
      return jsonResponse({ error: 'daily_quota_reached', quota: buildQuota(usedToday, dayKey) }, 429)
    } else {
      return jsonResponse({ error: 'no_today_cases_in_subarea', quota: buildQuota(usedToday, dayKey) }, 404)
    }
  } else {
    const ranked = [...poolBase].sort((x, y) => {
      const rank = (r: CandidateRow) => (r.answered === 0 ? 0 : r.is_correct === 0 ? 1 : 2)
      const diff = rank(x) - rank(y)
      if (diff !== 0) return diff
      if (x.last_answered_at && y.last_answered_at && x.last_answered_at !== y.last_answered_at) {
        return x.last_answered_at.localeCompare(y.last_answered_at)
      }
      return x.id - y.id
    })
    chosen = ranked[0]
  }

  let updatedUsed = usedToday
  if (chosen && chosen.viewed_today === 0) {
    const nowIso = new Date(nowMs).toISOString()
    await execWrite(
      db,
      'INSERT OR IGNORE INTO special_daily_views (day_key, user_email, question_id, viewed_at) VALUES (?, ?, ?, ?)',
      dayKey,
      email,
      chosen.id,
      nowIso,
    )
    updatedUsed += 1
  }

  if (!chosen) {
    return jsonResponse({ error: 'not_found' }, 404)
  }

  const attemptToken = await signAttemptToken(
    { sub: email, qid: chosen.id, iat: nowMs, exp: nowMs + ATTEMPT_TTL_MS },
    hmacSecret,
  )
  const answeredCount = allInSubarea.filter((c) => c.answered === 1).length

  const headers: HeadersInit = newTurnstileCookie ? { 'Set-Cookie': newTurnstileCookie } : {}
  return jsonResponse(
    {
      case: {
        id: chosen.id,
        area: chosen.area,
        subArea: chosen.sub_area,
        title: chosen.question_title,
        vignette: embedZeroWidthWatermark(chosen.vignette, email, dayKey),
        options: toOptionMap(chosen.options_json),
        watermarkLabel: `${email} · ${dayKey}`,
        subareaProgress: { answered: answeredCount, total: allInSubarea.length },
      },
      attemptToken,
      quota: buildQuota(updatedUsed, dayKey),
    },
    200,
    headers,
  )
}

async function handleAnswer(
  db: DecksDb,
  request: Request,
  hmacSecret: string,
  email: string,
  nowMs: number,
): Promise<Response> {
  let body: { attemptToken?: unknown; chosenOption?: unknown }
  try {
    body = (await request.json()) as typeof body
  } catch {
    return jsonResponse({ error: 'invalid_json' }, 400)
  }

  const token = typeof body?.attemptToken === 'string' ? body.attemptToken : ''
  const chosenRaw = typeof body?.chosenOption === 'string' ? body.chosenOption.trim().toLowerCase() : ''
  if (!LETTERS.includes(chosenRaw as Letter)) {
    return jsonResponse({ error: 'invalid_option' }, 400)
  }

  const payload = await verifyAttemptToken(token, hmacSecret, email, nowMs)
  if (!payload) {
    return jsonResponse({ error: 'invalid_attempt_token' }, 403)
  }

  const row = await db
    .prepare(
      'SELECT correct_option, explanation_correct, option_explanations_json FROM special_mcqs WHERE id = ?',
    )
    .bind(payload.qid)
    .first<{
      correct_option: string
      explanation_correct: string
      option_explanations_json: string
    }>()

  if (!row) {
    return jsonResponse({ error: 'question_not_found' }, 404)
  }

  const correctOption = row.correct_option.trim().toLowerCase()
  const isCorrect = chosenRaw === correctOption
  const nowIso = new Date(nowMs).toISOString()
  const dayKey = getChileDayKey(nowMs)

  await execWrite(
    db,
    `INSERT INTO special_attempts (
       user_email, question_id, attempts_count, last_chosen, is_correct, first_answered_at, last_answered_at
     ) VALUES (?, ?, 1, ?, ?, ?, ?)
     ON CONFLICT(user_email, question_id) DO UPDATE SET
       attempts_count = special_attempts.attempts_count + 1,
       last_chosen = excluded.last_chosen,
       is_correct = excluded.is_correct,
       last_answered_at = excluded.last_answered_at`,
    email,
    payload.qid,
    chosenRaw,
    isCorrect ? 1 : 0,
    nowIso,
    nowIso,
  )

  return jsonResponse({
    questionId: payload.qid,
    isCorrect,
    chosenOption: chosenRaw,
    correctOption,
    explanationCorrect: embedZeroWidthWatermark(row.explanation_correct, email, dayKey),
    optionExplanations: JSON.parse(row.option_explanations_json) as Record<Letter, string>,
  })
}
```

Actualizar `app/worker.ts` importando `handleSpecialMcqs` y añadiendo el prefijo `/api/special-mcqs`:

```ts
import { onRequest as handleSpecialMcqs } from './functions/api/special-mcqs'
// ... dentro de fetch():
    if (pathname === '/api/special-mcqs' || pathname.startsWith('/api/special-mcqs/')) {
      return await handleSpecialMcqs({ request, env })
    }
```

- [ ] **Step 4: Verificar GREEN y Commit**

Run: `npx vitest run functions/api/special-mcqs.test.ts functions/api/decks.test.ts`  
Expected: PASS (todos los tests verdes).

```bash
git add app/functions/api/special-mcqs.ts app/functions/api/special-mcqs.test.ts app/worker.ts
git commit -m "feat(api): add protected 1-to-1 /api/special-mcqs endpoints with quota, HMAC, and watermarks"
```

---

### Task 4 (`sindecon`): Cliente HTTP efímero (`specialMcqsApi.ts`) sin IndexedDB

**Repo:** `C:\Users\NOWIS\Documents\sindecon`  
**Files:**
- Create: `app/src/domain/specialMcqsApi.ts`
- Test: `app/src/domain/specialMcqsApi.test.ts`

**Interfaces:**
- Consumes: endpoints de Task 3 (`/api/special-mcqs/{catalog,next,answer}`).
- Produces:
  - `SpecialQuota`, `SpecialSubarea`, `SpecialAreaGroup`, `SpecialCatalogResponse`, `SpecialCasePayload`, `SpecialNextResponse`, `SpecialAnswerResponse`, `SpecialApiError`, `fetchSpecialCatalog`, `fetchNextSpecialCase`, `submitSpecialAnswer`.

- [ ] **Step 1: Escribir tests de contrato que fallan (`app/src/domain/specialMcqsApi.test.ts`)**

```ts
import { describe, it, expect } from 'vitest'
import {
  SpecialApiError,
  fetchNextSpecialCase,
  fetchSpecialCatalog,
  submitSpecialAnswer,
} from './specialMcqsApi'

describe('specialMcqsApi client', () => {
  it('fetchSpecialCatalog envía credentials same-origin y cache no-store', async () => {
    let seenUrl = ''
    let seenInit: RequestInit | undefined
    const mockFetch = (async (url: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(url)
      seenInit = init
      return new Response(
        JSON.stringify({
          areas: [],
          quota: { limit: 20, usedToday: 0, remainingToday: 20, dayKey: '2026-12-17', timeZone: 'America/Santiago' },
          turnstileRequired: false,
          hasTurnstilePass: true,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const res = await fetchSpecialCatalog(mockFetch)
    expect(seenUrl).toBe('/api/special-mcqs/catalog')
    expect(seenInit?.credentials).toBe('same-origin')
    expect(seenInit?.cache).toBe('no-store')
    expect(res.quota.limit).toBe(20)
  })

  it('envuelve errores 403/429 con código estructurado en SpecialApiError', async () => {
    const mockFetch = (async () =>
      new Response(
        JSON.stringify({
          error: 'daily_quota_reached',
          quota: { limit: 20, usedToday: 20, remainingToday: 0, dayKey: '2026-12-17', timeZone: 'America/Santiago' },
        }),
        { status: 429, headers: { 'Content-Type': 'application/json' } },
      )) as unknown as typeof fetch

    await expect(fetchNextSpecialCase({ subAreaId: 1 }, mockFetch)).rejects.toMatchObject({
      name: 'SpecialApiError',
      status: 429,
      code: 'daily_quota_reached',
    } satisfies Partial<SpecialApiError>)
  })

  it('submitSpecialAnswer envía attemptToken y chosenOption por POST JSON', async () => {
    let bodyText = ''
    const mockFetch = (async (_url: RequestInfo | URL, init?: RequestInit) => {
      bodyText = String(init?.body ?? '')
      return new Response(
        JSON.stringify({
          questionId: 10145,
          isCorrect: true,
          chosenOption: 'a',
          correctOption: 'a',
          explanationCorrect: 'Síntesis',
          optionExplanations: { a: '1', b: '2', c: '3', d: '4', e: '5' },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }) as unknown as typeof fetch

    const ans = await submitSpecialAnswer({ attemptToken: 'tok', chosenOption: 'a' }, mockFetch)
    expect(JSON.parse(bodyText)).toEqual({ attemptToken: 'tok', chosenOption: 'a' })
    expect(ans.isCorrect).toBe(true)
  })
})
```

- [ ] **Step 2: Correr tests para confirmar RED**

Run: `npx vitest run src/domain/specialMcqsApi.test.ts`  
Expected: FAIL (`Cannot find module './specialMcqsApi'`).

- [ ] **Step 3: Implementar `app/src/domain/specialMcqsApi.ts`**

```ts
export type McqLetter = 'a' | 'b' | 'c' | 'd' | 'e'

export interface SpecialQuota {
  limit: number
  usedToday: number
  remainingToday: number
  dayKey: string
  timeZone: string
}

export interface SpecialSubarea {
  subAreaId: number
  subArea: string
  total: number
  answered: number
  correct: number
}

export interface SpecialAreaGroup {
  areaId: number
  area: string
  subareas: SpecialSubarea[]
}

export interface SpecialCatalogResponse {
  areas: SpecialAreaGroup[]
  quota: SpecialQuota
  turnstileRequired: boolean
  hasTurnstilePass: boolean
}

export interface SpecialCasePayload {
  id: number
  area: string
  subArea: string
  title: string
  vignette: string
  options: Record<McqLetter, string>
  watermarkLabel: string
  subareaProgress: { answered: number; total: number }
}

export interface SpecialNextResponse {
  case: SpecialCasePayload
  attemptToken: string
  quota: SpecialQuota
}

export interface SpecialAnswerResponse {
  questionId: number
  isCorrect: boolean
  chosenOption: McqLetter
  correctOption: McqLetter
  explanationCorrect: string
  optionExplanations: Record<McqLetter, string>
}

export class SpecialApiError extends Error {
  status: number
  code: string
  quota?: SpecialQuota

  constructor(status: number, code: string, message: string, quota?: SpecialQuota) {
    super(message)
    this.name = 'SpecialApiError'
    this.status = status
    this.code = code
    this.quota = quota
  }
}

function errorMessageFor(status: number, code: string): string {
  if (status === 401 || code === 'unauthorized') {
    return 'Inicia sesión con tu cuenta autorizada para acceder a los Casos Especiales.'
  }
  if (code === 'special_access_denied') {
    return 'Tu cuenta no está habilitada para los Casos Especiales EUNACOM.'
  }
  if (code === 'turnstile_required') {
    return 'Completa la verificación anti-bot para continuar.'
  }
  if (code === 'daily_quota_reached') {
    return 'Alcanzaste tu cuota de 20 casos nuevos hoy. Puedes repasar los casos ya abiertos hoy.'
  }
  if (status === 429) {
    return 'Demasiadas solicitudes seguidas. Espera un momento e intenta de nuevo.'
  }
  return 'No se pudo cargar la sesión especial. Intenta nuevamente.'
}

async function requestJson<T>(
  url: string,
  init: RequestInit,
  fetchFn: typeof fetch = fetch,
): Promise<T> {
  const res = await fetchFn(url, {
    ...init,
    credentials: 'same-origin',
    cache: 'no-store',
  })
  const contentType = res.headers.get('content-type') ?? ''
  if (!contentType.includes('json')) {
    throw new SpecialApiError(res.status, 'invalid_response', errorMessageFor(res.status, 'invalid_response'))
  }
  const json = (await res.json()) as { error?: string; quota?: SpecialQuota }
  if (!res.ok) {
    const code = typeof json.error === 'string' ? json.error : `http_${res.status}`
    throw new SpecialApiError(res.status, code, errorMessageFor(res.status, code), json.quota)
  }
  return json as T
}

export function fetchSpecialCatalog(fetchFn: typeof fetch = fetch): Promise<SpecialCatalogResponse> {
  return requestJson<SpecialCatalogResponse>('/api/special-mcqs/catalog', { method: 'GET' }, fetchFn)
}

export function fetchNextSpecialCase(
  params: {
    subAreaId: number
    excludeIds?: number[]
    turnstileToken?: string
    reviewTodayOnly?: boolean
  },
  fetchFn: typeof fetch = fetch,
): Promise<SpecialNextResponse> {
  return requestJson<SpecialNextResponse>(
    '/api/special-mcqs/next',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    fetchFn,
  )
}

export function submitSpecialAnswer(
  params: { attemptToken: string; chosenOption: McqLetter },
  fetchFn: typeof fetch = fetch,
): Promise<SpecialAnswerResponse> {
  return requestJson<SpecialAnswerResponse>(
    '/api/special-mcqs/answer',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    },
    fetchFn,
  )
}
```

- [ ] **Step 4: Verificar GREEN y Commit**

Run: `npx vitest run src/domain/specialMcqsApi.test.ts`  
Expected: PASS (3/3).

```bash
git add app/src/domain/specialMcqsApi.ts app/src/domain/specialMcqsApi.test.ts
git commit -m "feat(domain): add ephemeral /api/special-mcqs HTTP client without local persistence"
```

---

### Task 5 (`sindecon`): Pestaña `Casos Especiales` en `DecksModal.tsx`

**Repo:** `C:\Users\NOWIS\Documents\sindecon`  
**Files:**
- Modify: `app/src/components/decks/DecksModal.tsx:1-341`

**Interfaces:**
- Consumes: `fetchSpecialCatalog`, `SpecialAreaGroup`, `SpecialQuota`, `SpecialApiError` (`src/domain/specialMcqsApi.ts`).
- Produces: prop `onPracticeSpecialSubarea?: (target: { subAreaId: number; subArea: string; area: string; turnstileToken?: string; reviewTodayOnly?: boolean }) => void` y prop opcional `specialRefreshKey?: number`.

- [ ] **Step 1: Agregar pestaña `Casos Especiales`, chip de cuota, acordeón 7 áreas × 23 subáreas y widget Turnstile opcional en `DecksModal.tsx`**

Cambios concretos en `app/src/components/decks/DecksModal.tsx`:
1. Ampliar `DecksModalProps`:
   ```ts
   export interface SpecialPracticeTarget {
     subAreaId: number
     subArea: string
     area: string
     turnstileToken?: string
     reviewTodayOnly?: boolean
   }
   interface DecksModalProps {
     isOpen: boolean
     onClose: () => void
     onDownloaded?: () => void
     onLogin?: () => void
     onStudyDeck?: (cardIds: string[]) => void
     onPracticeSpecialSubarea?: (target: SpecialPracticeTarget) => void
     specialRefreshKey?: number
   }
   ```
2. Estado interno de pestaña (`activeTab: 'classic' | 'special'`), catálogo (`specialCatalog: SpecialCatalogResponse | null`), áreas expandidas (`expandedAreaIds: Set<number>`), `specialLoading`, `specialError`, `specialNeedsAuth`, `turnstileToken`.
3. `useEffect` que al abrir `activeTab === 'special'` (o cambiar `specialRefreshKey`) consulta `fetchSpecialCatalog()` sin bloquear `Mazos Clásicos` si falla la auth especial.
4. Helper dinámico de Turnstile cuando `specialCatalog?.turnstileRequired && !specialCatalog.hasTurnstilePass && import.meta.env.VITE_TURNSTILE_SITE_KEY`: carga `https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit` una sola vez y renderiza el widget en un `div` ref dentro de la pestaña hasta obtener `turnstileToken`.
5. UI de pestañas debajo del `<header>`: dos botones (`Mazos Clásicos` | `Casos Especiales`).
6. En `activeTab === 'special'`:
   - Banner superior con chip de cuota (`remainingToday / limit casos nuevos hoy`, tono ámbar cuando es `0`), fecha Chile y mensaje claro cuando `specialNeedsAuth` (con botón `Iniciar sesión con Google`) o `specialError`.
   - Acordeón de `specialCatalog.areas` (expandida la primera área `Medicina interna` por defecto): clic en cabecera colapsa/expande las subáreas; cada subárea muestra nombre, barra/conteo `answered / total` (`correct` aciertos) y botón **`Practicar`** (deshabilitado solo si falta `turnstileToken` requerido) que llama a `onPracticeSpecialSubarea({ subAreaId, subArea, area, turnstileToken, reviewTodayOnly: quota.remainingToday === 0 })`.

- [ ] **Step 2: Verificar compilación TS y linter en `DecksModal.tsx`**

Run: `npx tsc --noEmit && npx oxlint src/components/decks/DecksModal.tsx`  
Expected: `0` errores de TypeScript o lint en `DecksModal.tsx`.

- [ ] **Step 3: Commit**

```bash
git add app/src/components/decks/DecksModal.tsx
git commit -m "feat(ui): add Casos Especiales 7-area accordion tab, quota chip, and Turnstile gate in DecksModal"
```

---

### Task 6 (`sindecon`): Modal `SpecialStudyModal.tsx`, protección `@media print` y conexión en `App.tsx`

**Repo:** `C:\Users\NOWIS\Documents\sindecon`  
**Files:**
- Create: `app/src/components/flashcards/SpecialStudyModal.tsx`
- Modify: `app/src/index.css` (agregar `@media print` al final del archivo)
- Modify: `app/src/App.tsx:230-240, 320-350, 1785-1800`

**Interfaces:**
- Consumes: `fetchNextSpecialCase`, `submitSpecialAnswer`, `SpecialCasePayload`, `SpecialAnswerResponse`, `SpecialQuota`, `SpecialApiError`, `McqLetter` (`domain/specialMcqsApi.ts`), `SpecialPracticeTarget` (`components/decks/DecksModal.tsx`).
- Produces: componente `SpecialStudyModal` integrado en `App.tsx`.

- [ ] **Step 1: Agregar regla `@media print` en `app/src/index.css`**

Al final de `app/src/index.css`:

```css
@media print {
  .special-mcq-protected {
    display: none !important;
  }
}
```

- [ ] **Step 2: Crear `app/src/components/flashcards/SpecialStudyModal.tsx` siguiendo visual Opción A**

Requisitos clave implementados en `SpecialStudyModal.tsx`:
- Recibe `{ target: SpecialPracticeTarget | null; onClose: () => void; onBackToCatalog?: () => void; onLogin?: () => void }`.
- Si `target === null`, retorna `null` y limpia todo estado en memoria (`currentCase`, `attemptToken`, `answer`, `excludeIds`, `error`).
- Contenedor modal con clases `special-mcq-protected select-none` y handlers `onCopy={(e) => e.preventDefault()}`, `onCut={(e) => e.preventDefault()}`, `onContextMenu={(e) => e.preventDefault()}`.
- Al abrir o pulsar **`Siguiente caso →`**, llama a `fetchNextSpecialCase({ subAreaId: target.subAreaId, excludeIds, turnstileToken: target.turnstileToken, reviewTodayOnly: reviewMode })`:
  - Guarda `case`, `attemptToken`, `quota` y agrega `case.id` a `excludeIds` en memoria.
  - Si recibe `429 daily_quota_reached`, muestra tarjeta limpia con opción `"Repasar casos ya vistos hoy"` (reintenta con `reviewTodayOnly: true`) o `"Volver al catálogo"`.
- Renderiza:
  - Cabecera: `area · subArea`, chip cuota (`quota.remainingToday / quota.limit hoy`) y botón `Cerrar (X)`.
  - Banda sutil de watermark visible (`case.watermarkLabel`) con `pointer-events-none select-none opacity-45 text-[11px] font-mono`.
  - Título (`case.title`) y viñeta clínica (`case.vignette`). **Sin giro 3D.**
  - Opciones `a`–`e` en botones táctiles amplios:
    - Mientras `answer === null`: tocar llama `submitSpecialAnswer({ attemptToken, chosenOption })` (`submitting` bloquea doble clic).
    - Tras recibir `answer`:
      - La opción `answer.correctOption` queda resaltada en **verde** (`border-emerald-500 bg-emerald-500/12`).
      - Si `!answer.isCorrect`, la `answer.chosenOption` queda resaltada en **rojo** (`border-red-500 bg-red-500/12`).
      - Abiertas de inmediato debajo: tarjeta **Opción correcta (`CORRECT`)** con `optionExplanations[correctOption]`; y si `!answer.isCorrect`, tarjeta **Por qué no aplica tu elección (`CHOSEN`)** con `optionExplanations[chosenOption]`.
      - Bloque colapsable `<details>` con título `"Ver los otros distractores y síntesis clínica"` mostrando `explanationCorrect` + las 3 (o 4) opciones restantes con sus justificaciones.
      - Botón primario **`Siguiente caso →`**.

- [ ] **Step 3: Conectar `SpecialStudyModal` y `DecksModal` en `app/src/App.tsx`**

En `app/src/App.tsx`:
1. Importar `SpecialStudyModal` y tipo `SpecialPracticeTarget` desde `./components/decks/DecksModal`.
2. Añadir estados `const [specialPracticeTarget, setSpecialPracticeTarget] = useState<SpecialPracticeTarget | null>(null)` y `const [specialCatalogRefreshKey, setSpecialCatalogRefreshKey] = useState(0)`.
3. En `<DecksModal ... />`: pasar `specialRefreshKey={specialCatalogRefreshKey}` y:
   ```tsx
   onPracticeSpecialSubarea={(target) => {
     setIsDecksModalOpen(false)
     setSpecialPracticeTarget(target)
   }}
   ```
4. Renderizar `<SpecialStudyModal />` junto a `<DecksModal />`:
   ```tsx
   <SpecialStudyModal
     target={specialPracticeTarget}
     onClose={() => {
       setSpecialPracticeTarget(null)
       setSpecialCatalogRefreshKey((k) => k + 1)
     }}
     onBackToCatalog={() => {
       setSpecialPracticeTarget(null)
       setSpecialCatalogRefreshKey((k) => k + 1)
       setIsDecksModalOpen(true)
     }}
     onLogin={() => handleGoogleSignIn(false)}
   />
   ```

- [ ] **Step 4: Verificar TypeScript, build y Vitest en `sindecon/app`**

Run:
`npm run build` (`tsc -b && vite build`)
`npx oxlint src/components/decks/DecksModal.tsx src/components/flashcards/SpecialStudyModal.tsx src/App.tsx`
`npx vitest run functions/api/special/_security.test.ts functions/api/special-mcqs.test.ts functions/api/decks.test.ts src/domain/specialMcqsApi.test.ts`
Expected: `tsc -b`, `vite build`, `oxlint` y todas las pruebas unitarias pasan con `0` errores.

- [ ] **Step 5: Commit en `sindecon`**

```bash
git add app/src/components/flashcards/SpecialStudyModal.tsx app/src/index.css app/src/App.tsx
git commit -m "feat(ui): add SpecialStudyModal MCQ flow, anti-copy guards, and App wiring"
```

---

### Task 7 (Integración `eunacom` + `sindecon`): Generar seed real de `460` casos y verificar suite completa

**Repos:** `C:\Users\NOWIS\Documents\eunacom` y `C:\Users\NOWIS\Documents\sindecon`

- [ ] **Step 1: Exportar SQL real desde `eunacom/data/special_mcqs.db`**

Run (en `C:\Users\NOWIS\Documents\eunacom`):
`.\.venv\Scripts\python.exe -m eunacom_etl.cli publish-special-mcqs --sql data/decks/special_mcqs_seed.sql`
Expected: `✔ Exportados 460 casos especiales (23 subáreas) → data\decks\special_mcqs_seed.sql`.

- [ ] **Step 2: Validar el seed real contra `0001_decks.sql` + `0003_special_mcqs.sql` en SQLite local efímero**

Run (Python one-liner con `:memory:` SQLite): aplicar `sindecon/app/migrations/0001_decks.sql`, `0002_rate_limits.sql`, `0003_special_mcqs.sql` y `eunacom/data/decks/special_mcqs_seed.sql`, y confirmar `SELECT COUNT(*), COUNT(DISTINCT sub_area_id), COUNT(DISTINCT area_id) FROM special_mcqs` == `(460, 23, 7)` y aplicar una segunda vez para confirmar idempotencia.

- [ ] **Step 3: Ejecutar suites completas de ambos repositorios**

- En `eunacom`: `.\.venv\Scripts\python.exe -m pytest tests/ -q`
- En `sindecon/app`: `npm run build` y `npx vitest run` (observando tiempos; reportar exacto resultado).

- [ ] **Step 4: Migración, seed remoto y secretos en Cloudflare (paso asistido / confirmación del usuario)**

Cuando el usuario confirme los valores de `SPECIAL_ALLOWED_EMAILS` (y opcionales Turnstile) y autorice despliegue a producción:
1. `npx wrangler d1 execute sindecon-decks --remote --file=migrations/0003_special_mcqs.sql`
2. `npx wrangler d1 execute sindecon-decks --remote --file=../../eunacom/data/decks/special_mcqs_seed.sql`
3. Configurar secreto `SPECIAL_ALLOWED_EMAILS` vía `wrangler secret put`
4. `npm run build && npx wrangler deploy`
