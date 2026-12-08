-- Имя рода (GDD §3.7): задаёт игрок в «🔁 Слаймы»; единственное в мире (без учёта регистра).
CREATE UNIQUE INDEX IF NOT EXISTS houses_name_lower_uq ON houses (lower(name)) WHERE name IS NOT NULL;
