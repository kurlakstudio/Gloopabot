-- Слой 3: АФК-режим и поведение (техдизайн слоя 3, §11).
-- behavior — документ одного слайма (сценарии, реакции); afk_state — выполнение сценария.
ALTER TABLE slimes
  ADD COLUMN IF NOT EXISTS behavior  JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS afk       BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS afk_state JSONB;
