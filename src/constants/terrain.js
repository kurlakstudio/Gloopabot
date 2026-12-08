'use strict';

// Ландшафты и время шага — GDD §15.2, §15.3. Числа — стартовые значения баланса.
// riverbank (10 мин) — дополнено при реализации слоя 1, см. GDD §15.2.

const TERRAINS = Object.freeze({
  field:      { passable: true,  stepMinutes: 10 },
  meadow:     { passable: true,  stepMinutes: 10 },
  coast:      { passable: true,  stepMinutes: 10 },
  riverbank:  { passable: true,  stepMinutes: 10 },
  grove:      { passable: true,  stepMinutes: 12 },
  hill:       { passable: true,  stepMinutes: 15 },
  foothill:   { passable: true,  stepMinutes: 18 },
  floodplain: { passable: true,  stepMinutes: 20 },
  marsh:      { passable: true,  stepMinutes: 20 },
  // Весенний разлив (GDD §3.11.2): пойма проходима, но вдвое медленнее — на ней могут стоять
  // постройки, закрывать их на весь сезон нельзя. Только для перемещения, в мире такой клетки нет.
  floodplain_flooded: { passable: true, stepMinutes: 40 },
  river:      { passable: false, stepMinutes: null },
  mountain:   { passable: false, stepMinutes: null },
  sea:        { passable: false, stepMinutes: null }
});

const MIN_STEP_MINUTES = Math.min(
  ...Object.values(TERRAINS).filter((t) => t.passable).map((t) => t.stepMinutes)
);

module.exports = { TERRAINS, MIN_STEP_MINUTES };
