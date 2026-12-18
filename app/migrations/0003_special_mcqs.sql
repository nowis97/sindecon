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
