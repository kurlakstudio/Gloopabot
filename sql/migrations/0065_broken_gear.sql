-- Сломанное снаряжение исчезает (GDD §3.13.1, 2026-12-26). С нулём остаются только «неразрушимые» — вещи с рейд-боссов.
-- broken_tool — навык инструмента, который сломался у слайма и ещё не заменён: для реакции АФК «Инструмент сломан».
ALTER TABLE slimes ADD COLUMN IF NOT EXISTS broken_tool TEXT;

UPDATE slimes s SET broken_tool = CASE WHEN i.type_key IN ('stone_axe', 'copper_axe') THEN 'woodcutting' ELSE 'mining' END
  FROM items i
 WHERE i.container_type = 'slime' AND i.container_id = s.id AND i.equipped_slot = 'tool' AND i.durability <= 0
   AND i.type_key IN ('stone_axe', 'copper_axe', 'stone_pick', 'copper_pick');

-- Уже сломанное у слаймов и на складах. Не трогаем: то, что чинят прямо сейчас, и вещи в лотах, обменах и наградах.
DELETE FROM items i
 WHERE i.durability <= 0 AND i.container_type IN ('slime', 'storage')
   AND i.type_key NOT IN ('ent_club', 'pack_claws', 'pike_maw', 'clay_shell', 'bush_hat', 'ore_pick', 'queen_shoes', 'toad_cloak', 'crab_claw')
   AND NOT EXISTS (SELECT 1 FROM slimes s WHERE s.activity->>'type' = 'repair' AND s.activity->>'itemId' = i.id::text);
