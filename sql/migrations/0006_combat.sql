-- Подслой 2b: восстановление здоровья (hp актуально на момент hp_at), как у выносливости.
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS hp_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Один предмет в слоте снаряжения слайма.
CREATE UNIQUE INDEX IF NOT EXISTS items_equipped_slot_uq
  ON items (container_type, container_id, equipped_slot) WHERE equipped_slot IS NOT NULL;
