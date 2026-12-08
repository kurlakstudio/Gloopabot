-- Название страны (GDD §3.8.3): задаёт правитель; хранится у его рода, видно всем родам страны.
ALTER TABLE houses ADD COLUMN IF NOT EXISTS realm_name TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS houses_realm_name_lower_uq ON houses (lower(realm_name)) WHERE realm_name IS NOT NULL;
