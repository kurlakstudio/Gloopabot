-- Путь новичка (GDD §9.2, §9.4): состояние пути игрока — документ одного владельца (§13.4.2).
-- { steps: { <шаг>: когда }, skipped: когда | null, hints: { autoplay: когда } }.
-- Игроки, пришедшие до этого (альфа), путь уже прошли: им ничего не скрывается.
ALTER TABLE users ADD COLUMN IF NOT EXISTS tutorial JSONB NOT NULL DEFAULT '{}'::jsonb;

UPDATE users SET tutorial = jsonb_build_object('skipped', now(), 'legacy', true)
 WHERE tutorial = '{}'::jsonb;
