-- Перерабатывающие постройки (GDD §3.9.9): ресурсы, которые постройка навсегда уничтожила на клетке.
ALTER TABLE cells ADD COLUMN IF NOT EXISTS spoiled TEXT[] NOT NULL DEFAULT '{}';
