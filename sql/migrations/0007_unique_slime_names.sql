-- Имя слайма уникально во всём мире, без учёта регистра.
-- Уже существующие повторы: все, кроме самого раннего, получают в конце свой id.
UPDATE slimes s
   SET name = s.name || ' ' || s.id
 WHERE EXISTS (
   SELECT 1 FROM slimes o WHERE lower(o.name) = lower(s.name) AND o.id < s.id
 );

CREATE UNIQUE INDEX IF NOT EXISTS slimes_name_lower_uq ON slimes (lower(name));
