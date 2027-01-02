'use strict';

// Постройки (GDD §3.8.1, §3.9; техдизайн слоя 7, §4–§6). Стартовые значения баланса.
// cost — ресурсы стройки; builder — минимальная практика «Строительства»; upkeep — содержание
// в неделю (со склада рода, с 7b); durability — прочность готовой постройки.

// shelter — убежище (вместимость; rent — комнаты чужим за плату); storage — склад рода (ячейки);
// station — без постройки рецепт недоступен; workshop — ускорение и качество ремесла навыка;
// ownerOnly — пользоваться может только род-владелец; yard — двор фермерской: поле или стадо; terrains — где ставится;
// townHall — ратуша;
// upgradeOf/level — стройка улучшения постройки до уровня; disabled — пока не закладывается.
// process — переработка (GDD §3.9.9): inputs → output на складе постройки (recipes — рецепт из списка выбирает
// хозяин, byInputQuality — продукции столько, каково качество сырья, × perQuality); pollution — загрязнение вокруг
// (monster — кто выходит вместо дичи).
// Решение владельца 2026-12-14 (GDD §3.9.4): закладываются усадьба, шалаш, добывающие и перерабатывающие —
// остальные перерабатываются; построенные и начатые работают и достраиваются как раньше.
const BUILDINGS = Object.freeze({
  // Усадьба (GDD §3.9, решение 2026-12-08): занимает землю; в ней же ночлег рода на 4 места
  // (свободные — в аренду чужим, цену задаёт владелец) и небольшой склад на её клетке.
  manor:      { cost: { wood: 60, stone: 60, clay: 30 }, builder: 0, upkeep: { wood: 10 }, durability: 500, claims: true,
                shelter: { capacity: 4, rent: true }, storage: { slots: 20 } },
  // Улучшения одной усадьбы рода (GDD §3.9.3a) — стройки на её клетке; ступень живёт в усадьбе (constants/seats.js).
  castle:       { cost: { stone: 150, wood: 100, clay: 50 }, builder: 0, durability: 1000, upgradeOf: 'manor', level: 2 },
  citadel:      { cost: { stone: 300, wood: 200, copper_ingot: 20 }, builder: 0, durability: 2000, upgradeOf: 'manor', level: 3 },
  royal_palace: { cost: { stone: 600, wood: 400, copper_ingot: 50, ceramics: 50 }, builder: 0, durability: 4000, upgradeOf: 'manor', level: 4 },
  // Дом рода объединён с усадьбой: новые не закладываются, построенные работают как раньше.
  house_home: { cost: { wood: 40, stone: 20, reed: 20 }, builder: 20, upkeep: { wood: 5 }, durability: 300, shelter: { capacity: 4 }, ownerOnly: true, disabled: true },
  storage:    { cost: { wood: 50, stone: 30 }, builder: 20, upkeep: { wood: 5 }, durability: 300, storage: { slots: 60 }, ownerOnly: true, disabled: true },
  tavern:     { cost: { wood: 50, stone: 30, reed: 20 }, builder: 30, upkeep: { wood: 5 }, durability: 300, shelter: { capacity: 4, rent: true }, disabled: true },
  tannery:    { cost: { wood: 40, stone: 20, hide: 10 }, builder: 20, upkeep: { wood: 5 }, durability: 300,
                workshop: { skill: 'tanning', speed: 0.75, quality: 1, repairDiscount: 0.25 }, disabled: true },
  market:     { cost: { wood: 60, stone: 40, clay: 20 }, builder: 40, upkeep: { wood: 10 }, durability: 400, market: true, disabled: true },
  quest_board: { cost: { wood: 30, stone: 10 }, builder: 10, upkeep: { wood: 3 }, durability: 200, board: true, disabled: true },
  library:    { cost: { wood: 40, stone: 30, papyrus: 10 }, builder: 30, upkeep: { wood: 5 }, durability: 300, library: true, disabled: true },
  // Шалаш (GDD §3.9.4): на ничьей или своей земле, на землю не претендует (claimless); тайник и ночлег.
  hut:        { cost: { herbs: 30 }, builder: 0, durability: 100, claimless: true, ownerOnly: true,
                storage: { slots: 10 }, shelter: { capacity: 2, restBonus: 0.1, sleepPerHour: 25 } },
  // Перерабатывающие постройки (GDD §3.9.9, решение владельца 2026-12-26): на любой клетке своей земли,
  // губят один ресурс клетки и загрязняют округу. Склад — только сырьё и продукция.
  smelter:    { cost: { stone: 40, clay: 30, wood: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                storage: { slots: 3, only: ['wood', 'copper_ore', 'copper_ingot'] },
                process: { inputs: { copper_ore: 2, wood: 1 }, output: 'copper_ingot' },
                pollution: { monster: 'soot_imp', radius: 1, share: 0.25 } },
  potter_workshop: { cost: { clay: 40, wood: 30, stone: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                storage: { slots: 3, only: ['wood', 'clay', 'ceramics'] },
                process: { inputs: { clay: 2, wood: 1 }, output: 'ceramics' },
                pollution: { monster: 'mudling', radius: 1, share: 0.25 } },
  // Кузница (GDD §3.9.9, 2026-12-26; раньше — мастерская с бонусом ремеслу): делает то, что выбрал хозяин.
  smithy:     { cost: { stone: 40, wood: 20, copper_ore: 10 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                storage: { slots: 7, only: ['wood', 'copper_ingot', 'hide', 'copper_pick', 'copper_axe', 'copper_sword', 'copper_hide_armor'] },
                process: { recipes: ['copper_pick', 'copper_axe', 'copper_sword', 'copper_hide_armor'] }, // меч и доспех — без знания (решение владельца 2026-12-31)
                pollution: { monster: 'soot_imp', radius: 1, share: 0.25 } },
  // Ткацкая (GDD §3.9.9, решение владельца 2026-12-26; раньше — мастерская с заказами): полотно или рубаха, что выбрал
  // хозяин. Станок остался: руками ткут по-прежнему только здесь (station).
  weaving:    { cost: { wood: 40, reed: 20, flax: 10 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true, station: 'weaving',
                storage: { slots: 6, only: ['flax', 'linen_cloth', 'linen_shirt', 'linen_kerchief', 'linen_mittens', 'linen_cloak'] },
                process: { recipes: ['linen_cloth', 'linen_shirt', 'linen_kerchief', 'linen_mittens', 'linen_cloak'] },
                pollution: { monster: 'disfigured_flaxling', radius: 1, share: 0.25 } },
  // Сахароварня (GDD §3.9.9, решение владельца 2026-12-26): тот же сахар, что варят руками (constants/recipes.js).
  sugar_house: { cost: { stone: 30, clay: 30, wood: 30 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                storage: { slots: 3, only: ['reed', 'wood', 'sugar'] },
                process: { inputs: { reed: 4, wood: 1 }, output: 'sugar' },
                pollution: { monster: 'bitter_reedling', radius: 1, share: 0.25 } },
  // Трактир (GDD §3.9.9, решение владельца 2026-12-26): блюда из фермерских продуктов, сок и пиво — что выбрал хозяин.
  // Готовят их только здесь (station): и трактирщик, и слаймы рода руками на её клетке.
  // Таверна (tavern, комнаты за плату) — другая постройка.
  eatery:     { cost: { wood: 50, stone: 30, clay: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true, station: 'eatery',
                storage: { slots: 21, only: ['wheat', 'egg', 'milk', 'poultry', 'herbs', 'tender_meat', 'mushrooms', 'berries', 'wild_grain', 'sugar', 'ceramics',
                  'bread', 'fried_eggs', 'cheese', 'chicken_soup', 'stew', 'meat_pie', 'berry_pie', 'vital_juice', 'primitive_beer', 'herbal_tea'] },
                process: { recipes: ['bread', 'fried_eggs', 'cheese', 'chicken_soup', 'stew', 'meat_pie', 'berry_pie', 'vital_juice', 'primitive_beer', 'herbal_tea'] },
                pollution: { monster: 'rancid_brothling', radius: 1, share: 0.25 } },
  // Монетный двор (GDD §3.9.9, §4.1): монет — по качеству сырья, сразу в казну рода.
  mint:       { cost: { stone: 40, clay: 30, copper_ore: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 400, ownerOnly: true,
                storage: { slots: 2, only: ['wood', 'copper_ingot'] },
                // perQuality: 3 — монет втрое больше качества (решение владельца 2027-01-02): качество 1 → 3, 5 → 15.
                process: { inputs: { copper_ingot: 1, wood: 1 }, output: 'coin_copper', byInputQuality: true, perQuality: 3 },
                pollution: { monster: 'thief_crow', radius: 1, share: 0.25 } },
  // Фермерские (GDD §3.9.11, решение владельца 2026-12-26): губят все ресурсы клетки, урожай и стадо живут во дворе
  // постройки (constants/husbandry.js), округа дичает — тем же механизмом, что загрязнение.
  farm:       { cost: { wood: 40, stone: 20, clay: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                terrains: ['field', 'meadow', 'floodplain'], storage: { slots: 2, only: ['wheat', 'wild_grain'] },
                yard: { field: true }, pollution: { monster: 'rogue_weed', radius: 1, share: 0.25 } },
  pasture:    { cost: { wood: 60, stone: 20, reed: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                terrains: ['meadow', 'field', 'hill'], storage: { slots: 6, only: ['wild_grain', 'wheat', 'wool', 'milk', 'tender_meat', 'leather'] },
                yard: { animals: ['sheep', 'cow', 'pig'] },
                pollution: { monster: 'feral_sheep', byAnimal: { sheep: 'feral_sheep', cow: 'feral_cow', pig: 'feral_pig' }, radius: 1, share: 0.25 } },
  coop:       { cost: { wood: 40, clay: 20, reed: 20 }, builder: 0, upkeep: { wood: 5 }, durability: 300, ownerOnly: true,
                storage: { slots: 4, only: ['wild_grain', 'wheat', 'egg', 'poultry'] },
                yard: { animals: ['chicken'] }, pollution: { monster: 'feral_rooster', radius: 1, share: 0.25 } },
  ...extractionBuildings(),
  // Ратуша (слой 9d): территория — поселение, лимит построек снят; в лимит сама не входит.
  town_hall:  { cost: { wood: 60, stone: 60, coin_copper: 20 }, builder: 40, upkeep: { wood: 10, stone: 5 }, durability: 500, townHall: true, disabled: true },
  // Улучшения ратуши — стройки на её клетке (не закладываются из меню построек).
  town_hall_town:    { cost: { wood: 80, stone: 120, coin_copper: 50 }, builder: 60, upgradeOf: 'town_hall', level: 2, disabled: true },
  town_hall_city:    { cost: { wood: 120, stone: 200, coin_copper: 100 }, builder: 80, upgradeOf: 'town_hall', level: 3, disabled: true },
  town_hall_capital: { cost: { wood: 200, stone: 300, coin_copper: 200 }, builder: 100, upgradeOf: 'town_hall', level: 4, disabled: true }
});

/**
 * Добывающие постройки (GDD §3.9.4; решение владельца 2026-12-14): на ресурс — своя постройка,
 * только на своей земле и своей местности (terrains — из GATHERABLES / GAME), в лимите построек.
 * extract.resource — ресурс (запас территории ×2), extract.item — что добывает работник;
 * склад — «готовая продукция»: один вид, только extract.item.
 */
function extractionBuildings() {
  const kinds = {
    forestry: 'wood', quarry: 'stone', copper_mine: 'copper_ore', clay_pit: 'clay', reed_bed: 'reed',
    fishing_hut: 'fish', mushroom_glade: 'mushrooms', berry_patch: 'berries', herb_garden: 'herbs',
    flax_plot: 'flax', stubble: 'wild_grain', hunting_lodge: 'game'
  };
  const base = { cost: { wood: 30, stone: 20 }, builder: 0, upkeep: { wood: 3 }, durability: 200, ownerOnly: true };
  const special = { copper_mine: { cost: { stone: 40, wood: 30 }, upkeep: { wood: 5 } } };
  const out = {};
  for (const [kind, resource] of Object.entries(kinds)) {
    const item = resource === 'game' ? 'meat' : resource;
    out[kind] = { ...base, ...(special[kind] || {}), storage: { slots: 1, only: item }, extract: { resource, item } };
  }
  return out;
}

/** Добывающая постройка ресурса resource (или null). */
const EXTRACTION_OF = Object.freeze(Object.fromEntries(
  Object.entries(BUILDINGS).filter(([, d]) => d.extract).map(([kind, d]) => [d.extract.resource, kind])
));

/** Перерабатывающие постройки (GDD §3.9.9). */
const PROCESSING_KINDS = Object.freeze(Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].process));

/** Фермерские постройки (GDD §3.9.11). */
const YARD_KINDS = Object.freeze(Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].yard));
/** Все, кто портит охоту вокруг: перерабатывающие и фермерские. */
const POLLUTING_KINDS = Object.freeze(Object.keys(BUILDINGS).filter((k) => BUILDINGS[k].pollution));

// Квесты (GDD §6.5; техдизайн слоя 8, §3).
const QUESTS = Object.freeze({
  templates: ['deliver', 'gather', 'hunt', 'craft', 'bounty', 'escort'],   // bounty — 8c; escort — сопровождение (9b)
  perTaker: 3,                     // у слайма до 3 взятых квестов
  feeCoin: 'coin_copper', fee: 2,  // сбор за объявление по умолчанию — владельцу доски
  fees: [0, 1, 2, 5, 10],
  counts: [1, 5, 10, 20, 50],
  rewards: [1, 2, 5, 10, 20, 50],
  days: [1, 3, 7],
  repeats: [1, 3, 5, 10],
  qualities: [1, 2, 3, 4, 5]
});

// Рынок (GDD §6.1; техдизайн слоя 7, §7). Сбор за выставление сгорает; комиссия — владельцу.
const MARKET = Object.freeze({
  lotDays: 3,
  lotsPerHouse: 10,
  listingFee: 0.02,
  commissionDefault: 5,
  commissions: [0, 2, 5, 10],
  prices: [1, 2, 3, 5, 10, 20],
  coins: ['coin_copper']   // пока только медь (GDD §4.1)
});

// Отдых после сна в убежище (GDD §3.5.1): +20 % к приросту практики на 4 часа.
const REST = Object.freeze({ bonus: 0.2, hours: 4 });

// Таверна: цена комнаты за сутки (реального времени) — у владельца; по умолчанию 2 медных.
const TAVERN = Object.freeze({ defaultCoin: 'coin_copper', defaultPrice: 2, prices: [1, 2, 5, 10], nightHours: 24 });

// Содержание раз в неделю (понедельник 00:00 МСК); запустение — прочность −25 % в неделю.
// Ремонт (GDD §3.9.5, утверждено 2026-12-14): repairShare ресурсов стройки × доля потерянной
// прочности (вверх); ресурсы сдают слаймы из сумки на клетке постройки.
const UPKEEP = Object.freeze({ neglectLoss: 0.25, repairShare: 0.5 });

// Снос постройки (GDD §3.9.7, утверждено 2026-12-14): роду — доля ресурсов стройки (вниз);
// усадьба держит землю, ратуша — поселение: их не сносят.
const DEMOLISH = Object.freeze({ refundShare: 0.5, protectedKinds: Object.freeze(['manor', 'town_hall']) });

const LAND = Object.freeze({
  limitBuildings: false,     // лимит построек на территорию пока снят (решение владельца 2026-12-26); true — вернуть
  extraBuildings: 3,         // при включённом лимите: усадьба + 3 постройки на территорию
  hutsPerHouse: 3,           // шалашей у рода (по одному на территорию)
  nameMax: 24,               // своё название постройки — до 24 символов (GDD §3.9.8)
  hutDays: 7,                // шалаш — временный: через 7 дней реального времени сносится сам
  unclaimAfterDays: 3,       // земля без вдохновения рода — ничья через 3 дня
  checkHours: 6,             // как часто worker проверяет землю
  accessModes: ['open', 'toll', 'closed'],
  tollCoins: ['coin_copper'],
  tollAmounts: [1, 2, 5, 10]
});

// Стройка: одно действие строителя — 10 игровых минут, вкладывает 5 единиц + 1 за каждые
// 20 практики «Строительства».
// helpNotifyHours — хозяину чужой стройки: «тебе помогли» не чаще раза в N ч на пару стройка + помощник (GDD §3.9.2).
const CONSTRUCTION = Object.freeze({ minutes: 10, baseUnits: 5, unitsPerPractice: 1 / 20, helpNotifyHours: 6 });

module.exports = { BUILDINGS, EXTRACTION_OF, PROCESSING_KINDS, YARD_KINDS, POLLUTING_KINDS, LAND, CONSTRUCTION, REST, TAVERN, UPKEEP, DEMOLISH, MARKET, QUESTS };
