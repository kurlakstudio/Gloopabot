'use strict';

// Каталог типов предметов (техдизайн слоя 2, §4, §6, §7). Экземпляры — в таблице items.
// kind: resource | food | gear | coin | book. Съедобность — наличие ключа в FOODS (сырые ягоды тоже едят).
// Снаряжение (gear) — слоты и эффекты в constants/equipment.js.

const ITEM_TYPES = Object.freeze({
  // Ресурсы
  berries:    { kind: 'resource', weight: 0.1 },
  herbs:      { kind: 'resource', weight: 0.1 },
  wild_grain: { kind: 'resource', weight: 0.2 },
  flax:       { kind: 'resource', weight: 0.2 },
  mushrooms:  { kind: 'resource', weight: 0.1 },
  reed:       { kind: 'resource', weight: 0.3 },
  clay:       { kind: 'resource', weight: 1.0 },
  wood:       { kind: 'resource', weight: 2.0 },
  fish:       { kind: 'resource', weight: 0.5 },
  stone:      { kind: 'resource', weight: 3.0 },
  copper_ore: { kind: 'resource', weight: 3.0 },
  // Добыча с монстров (охота)
  meat:       { kind: 'resource', weight: 1.0 },
  hide:       { kind: 'resource', weight: 1.5 },
  chitin:     { kind: 'resource', weight: 0.3 },
  // Фермерские постройки (GDD §3.9.11); шерсть и выделанная кожа — пока только товар
  wheat:       { kind: 'resource', weight: 0.2 },
  tender_meat: { kind: 'resource', weight: 1.0 },
  wool:        { kind: 'resource', weight: 0.5 },
  milk:        { kind: 'resource', weight: 0.5 },
  leather:     { kind: 'resource', weight: 1.0 },
  poultry:     { kind: 'resource', weight: 0.7 },
  egg:         { kind: 'resource', weight: 0.1 },
  // Хлам самоиграйки (GDD §3.5.7): без пользы, со смешными подписями; можно выбросить.
  boot:              { kind: 'junk', weight: 0.5 },
  seaweed:           { kind: 'junk', weight: 0.5 },
  rusty_can:         { kind: 'junk', weight: 0.5 },
  souvenir_pebble:   { kind: 'junk', weight: 0.5 },
  souvenir_postcard: { kind: 'junk', weight: 0.5 },
  // Монеты (GDD §4.1; слой 6b): одинаковы по форме, ценность — по металлу, курс рыночный.
  // Не «ресурс»: не теряются при гибели от монстра (штраф гибели — только ресурсы).
  coin_tin:    { kind: 'coin', weight: 0.01 },
  coin_copper: { kind: 'coin', weight: 0.01 },
  coin_bronze: { kind: 'coin', weight: 0.01 },
  // Снаряжение (подслой 2b; медное — слой 6b)
  copper_pick: { kind: 'gear', weight: 3.0 },
  linen_shirt: { kind: 'gear', weight: 0.5 },
  linen_kerchief: { kind: 'gear', weight: 0.2 }, // косынка, рукавицы и плащ — из полотна, в ткацкой (GDD §3.9.9)
  linen_mittens: { kind: 'gear', weight: 0.3 },
  linen_cloak: { kind: 'gear', weight: 0.8 },
  linen_cloth: { kind: 'resource', weight: 0.5 },
  copper_ingot: { kind: 'resource', weight: 4.0 }, // плавильня (GDD §3.9.9): из 2 руды и дерева
  ceramics:    { kind: 'resource', weight: 1.5 }, // гончарная (GDD §3.9.9): из 2 глины и дерева; горшок для супа и жаркого, кувшин для сока и пива
  papyrus:     { kind: 'resource', weight: 0.2 }, // из тростника; книги и библиотека (2026-12-13)
  sugar:       { kind: 'resource', weight: 0.2 }, // из тростника и дерева, руками или в сахароварне (GDD §3.13.4, §3.9.9); не еда — идёт в сок и пиво
  // Книга вехи (слой 8a): каждая — отдельная строка, attrs { skill, milestone, author, copyist }.
  book:        { kind: 'book', weight: 0.5 },
  copper_axe:  { kind: 'gear', weight: 2.5 },
  copper_sword: { kind: 'gear', weight: 3.0 },
  copper_hide_armor: { kind: 'gear', weight: 6.0 },
  stone_axe:  { kind: 'gear', weight: 2.5 },
  stone_pick: { kind: 'gear', weight: 3.0 },
  club:       { kind: 'gear', weight: 2.0 },
  reed_hat:   { kind: 'gear', weight: 0.5 },
  hide_armor: { kind: 'gear', weight: 4.0 },
  chitin_shoes: { kind: 'gear', weight: 0.6 },
  // С рейд-боссов (GDD §3.13.1)
  ent_club:   { kind: 'gear', weight: 4.0 },
  pack_claws: { kind: 'gear', weight: 1.0 },
  pike_maw:   { kind: 'gear', weight: 2.0 },
  clay_shell: { kind: 'gear', weight: 5.0 },
  bush_hat:   { kind: 'gear', weight: 0.5 },
  ore_pick:   { kind: 'gear', weight: 3.5 },
  queen_shoes: { kind: 'gear', weight: 0.8 },
  toad_cloak: { kind: 'gear', weight: 1.0 },
  crab_claw:  { kind: 'gear', weight: 4.0 },
  berry_amulet:  { kind: 'gear', weight: 0.3 },
  straw_wings:   { kind: 'gear', weight: 1.0 },
  linen_wraps:   { kind: 'gear', weight: 0.5 },
  baron_cap:     { kind: 'gear', weight: 1.0 },
  reed_boat:     { kind: 'gear', weight: 0.5 },
  boulder_boots: { kind: 'gear', weight: 4.0 },
  // Еда (готовка)
  baked_mushrooms: { kind: 'food', weight: 0.2 },
  fried_fish:      { kind: 'food', weight: 0.4 },
  berry_mix:       { kind: 'food', weight: 0.3 },
  flatbread:       { kind: 'food', weight: 0.3 },
  fried_meat:      { kind: 'food', weight: 0.5 },
  bread:           { kind: 'food', weight: 0.4 },
  fried_eggs:      { kind: 'food', weight: 0.3 },
  cheese:          { kind: 'food', weight: 0.4 },
  chicken_soup:    { kind: 'food', weight: 0.6 },
  stew:            { kind: 'food', weight: 0.7 },
  meat_pie:        { kind: 'food', weight: 0.6 },
  berry_pie:       { kind: 'food', weight: 0.6 },
  vital_juice:     { kind: 'food', weight: 1.0 },
  primitive_beer:  { kind: 'food', weight: 1.0 },
  herbal_tea:      { kind: 'food', weight: 1.0 }
});

// Еда: бонусы к максимуму здоровья и выносливости (GDD §3.5.2). Сырые ягоды тоже едят.
const FOODS = Object.freeze({
  berries:         { hp: 5,  stamina: 10 },
  baked_mushrooms: { hp: 10, stamina: 10 },
  fried_fish:      { hp: 20, stamina: 5 },
  berry_mix:       { hp: 0,  stamina: 20 },
  flatbread:       { hp: 15, stamina: 10 },
  fried_meat:      { hp: 25, stamina: 0 },
  // Из фермерских продуктов (GDD §3.9.11): сильнее дикой еды и действует minutes вместо общего часа.
  bread:           { hp: 30, stamina: 25, minutes: 120 },
  fried_eggs:      { hp: 30, stamina: 20, minutes: 120 },
  cheese:          { hp: 25, stamina: 40, minutes: 120 },
  chicken_soup:    { hp: 45, stamina: 20, minutes: 120 },
  stew:            { hp: 60, stamina: 10, minutes: 120 },
  meat_pie:        { hp: 60, stamina: 30, minutes: 120 },
  berry_pie:       { hp: 35, stamina: 50, minutes: 120 },
  // restore — съел без отравления: здоровье (hp) или выносливость (stamina) сразу до нового максимума (GDD §3.5.2)
  vital_juice:     { hp: 70, stamina: 0, minutes: 120, restore: 'hp' },
  primitive_beer:  { hp: 0, stamina: 70, minutes: 120, restore: 'stamina' },
  // Травяной чай: бонуса нет, меняет характер на другой случайный (GDD §3.5.7); сам слайм его не пьёт — только с руки игрока
  herbal_tea:      { hp: 0, stamina: 0, minutes: 120, temperament: true },
  // Хлам, который «пахнет едой» (GDD §3.5.7): бонуса нет, отравление — наверняка; ест только Обжора.
  seaweed:         { hp: 0,  stamina: 0, junk: true },
  rusty_can:       { hp: 0,  stamina: 0, junk: true }
});

// Значок качества стопки (GDD §3.13.3): 1 — очень плохое … 5 — очень хорошее.
const QUALITY_ICON = Object.freeze({ 1: '⚪', 2: '🟢', 3: '🔵', 4: '🔴', 5: '🟠' });

// Качество природных ресурсов Междуречья (GDD §3.13.3): сбор, урожай, лут монстров, награда
// рейда — по единице: 90 % ⚪, 9 % 🟢, 1 % 🔵. Выше 🔵 пока не даём никому (ни сбор, ни ремесло)
// — до следующих обновлений.
const NATURAL_QUALITY = Object.freeze([[1, 0.90], [2, 0.09], [3, 0.01]]);
const QUALITY_CAP = 3;

module.exports = { ITEM_TYPES, FOODS, QUALITY_ICON, NATURAL_QUALITY, QUALITY_CAP };
