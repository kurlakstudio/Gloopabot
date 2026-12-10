-- Долг по окладу (GDD §3.14.4) — кому он причитается: гасится этому слайму из первых монет рода,
-- даже если тот уже уволился (иначе место с долгом нельзя было бы занять никогда).
ALTER TABLE jobs ADD COLUMN IF NOT EXISTS debt_slime_id BIGINT REFERENCES slimes(id);
