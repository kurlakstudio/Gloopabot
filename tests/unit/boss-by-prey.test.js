'use strict';

// Босс по истреблённому виду, вещи с боссов, оса и мышь (GDD §3.6.1, §3.11.3, §3.13.1; пожелания M1–M3).

const w = require('../../src/sim/world');
const eq = require('../../src/sim/equipment');
const { MONSTERS } = require('../../src/constants/monsters');
const { GAME, RAID, RAID_BOSS_OF } = require('../../src/constants/world');
const { GEAR } = require('../../src/constants/equipment');
const { ITEM_TYPES } = require('../../src/constants/items');
const { renderMessage } = require('../../src/worker/sender');
const { diaryEntry, diaryText } = require('../../src/sim/diary');
const digest = require('../../src/sim/digest');
const { translate } = require('../../src/locales');
const ru = require('../../src/locales/ru.json');
const en = require('../../src/locales/en.json');

const kill = (monster, kills, at = 0) => ({ monster, kills, last_at: new Date(at) });
const dice = (...a) => ({ next: () => a.shift() });

describe('босс выбитой дичи', () => {
  test('по группе, которую били чаще; виды группы складываются', () => {
    expect(w.gameBossOf([kill('slug_beetle', 3), kill('meadow_wasp', 3), kill('biter_hare', 5)])).toBe('beetle_queen');
    expect(w.gameBossOf([kill('field_mouse', 2), kill('steppe_wolf', 2), kill('marsh_toad', 3)])).toBe('pack_leader');
    expect(w.gameBossOf([kill('marsh_toad', 4), kill('stone_crab', 3)])).toBe('toad_queen');
    expect(w.gameBossOf([kill('coin_golem', 1), kill('stone_crab', 1), kill('marsh_toad', 1)])).toBe('giant_crab');
  });
  test('поровну — кого победили последним; никого — вожак стаи', () => {
    expect(w.gameBossOf([kill('slug_beetle', 2, 1000), kill('marsh_toad', 2, 2000)])).toBe('toad_queen');
    expect(w.gameBossOf([kill('slug_beetle', 2, 3000), kill('marsh_toad', 2, 2000)])).toBe('beetle_queen');
    expect(w.gameBossOf([])).toBe('pack_leader');
  });
  test('каждый зверь охоты — ровно в одной группе; у босса есть числа, молодой и награда-предмет', () => {
    const prey = Object.values(GAME.bosses).flatMap((b) => b.prey);
    const beasts = Object.entries(MONSTERS).filter(([, m]) => !m.raid && m.where.terrains.length).map(([k]) => k);
    expect([...prey].sort()).toEqual(beasts.sort());
    for (const [key, b] of Object.entries(GAME.bosses)) {
      expect(w.raidBossFor('game', false, key)).toEqual({ key, hp: 500, scale: 1 });
      expect(w.raidBossFor('game', true, key).hp).toBe(125);
      expect(MONSTERS[key].raid && MONSTERS[`${key}_young`].raid).toBeTruthy();
      expect(ITEM_TYPES[b.reward]).toBeDefined();
    }
  });
  test('награда: у дичи — своя у босса (и молодого), у ресурсов — сам ресурс (регрессия)', () => {
    expect(w.raidRewardItem('game', 'beetle_queen_young')).toBe('chitin');
    expect(w.raidRewardItem('game', 'giant_crab')).toBe('stone');
    expect(w.raidRewardItem('game', 'pack_leader')).toBe('meat');
    expect(w.raidRewardItem('wood', 'old_oak')).toBe('wood');
  });
});

describe('босс истощённого ресурса (решение владельца 2026-12-26)', () => {
  const { RESERVE_PER_CELL } = require('../../src/constants/world');
  const fs = require('fs');
  const path = require('path');
  test('у каждого ресурса — свой; у взрослого и молодого есть числа, имя и картинка', () => {
    const own = Object.entries(RAID_BOSS_OF).filter(([r]) => r !== 'game');
    expect(own.map(([r]) => r).sort()).toEqual(Object.keys(RESERVE_PER_CELL).filter((r) => r !== 'game').sort());
    expect(new Set(own.map(([, b]) => b)).size).toBe(own.length);
    for (const [resource, boss] of own) {
      expect(w.raidBossFor(resource, false).hp).toBeGreaterThan(0);
      expect(w.raidBossFor(resource, true).hp).toBe(Math.round(RAID.bossHp[boss] * 0.25));
      for (const key of [boss, `${boss}_young`]) {
        expect(MONSTERS[key].raid).toBe(true);
        expect(ru.monster[key] && en.monster[key]).toBeTruthy();
        expect(fs.existsSync(path.join(__dirname, `../../src/images/map/monsters/${key}.png`))).toBe(true);
      }
    }
  });
  test('прежние боссы на месте (регрессия); новые вещи — в свободных слотах и складываются с прежними', () => {
    expect(RAID_BOSS_OF).toMatchObject({ herbs: 'thorn_giant', clay: 'clay_golem', wood: 'old_oak', fish: 'river_pike', copper_ore: 'ore_golem' });
    const on = (...keys) => keys.map((type_key) => ({ type_key, quality: 3, durability: 5 }));
    expect(['berry_amulet', 'straw_wings', 'linen_wraps', 'baron_cap', 'reed_boat', 'boulder_boots'].map((k) => GEAR[k].slot)).toEqual(['amulet', 'wings', 'tentacles', 'helmet', 'talisman', 'boots']);
    expect(eq.combatBonuses(on('pike_maw', 'clay_shell', 'berry_amulet', 'straw_wings', 'baron_cap', 'boulder_boots'))).toEqual({ damage: { melee: 2.5, ranged: 10, block: 2.5 }, armor: 7.5 });
    expect(eq.gatherSpeedMultiplier(on('linen_wraps'), 'woodcutting')).toBeCloseTo(0.8125);
    expect(eq.moveSpeedMultiplier(on('queen_shoes', 'reed_boat'))).toBeCloseTo(0.8125 * 0.9);
    expect(eq.itemsWornBy(on('reed_boat', 'linen_wraps', 'straw_wings'), { move: true }).map((i) => i.type_key)).toEqual(['reed_boat']);
  });
});

describe('вещь с босса', () => {
  const damage = [{ slime_id: 1, damage: 75 }, { slime_id: 2, damage: 25 }, { slime_id: 3, damage: 0 }];
  test('шанс вещи: взрослый босс 20 % (было 50 %), стартовая зона 10 %', () => {
    expect(RAID.trophyChance).toBe(0.2);
    expect(RAID.trophyChanceStarter).toBe(0.1);
  });
  test('20 % / 10 %; кому — по доле урона; без урона — никогда', () => {
    expect(w.rollTrophy(dice(0.2), 'old_oak', damage)).toBeNull();
    expect(w.rollTrophy(dice(0.1), 'old_oak_young', damage)).toBeNull();
    expect(w.rollTrophy(dice(0.09, 0), 'old_oak_young', damage)).toEqual({ typeKey: 'ent_club', slimeId: 1 });
    expect(w.rollTrophy(dice(0.19, 0.74), 'old_oak', damage)).toEqual({ typeKey: 'ent_club', slimeId: 1 });
    expect(w.rollTrophy(dice(0.19, 0.76), 'old_oak', damage)).toEqual({ typeKey: 'ent_club', slimeId: 2 });
    expect(w.rollTrophy(dice(0, 0.9999999), 'old_oak', damage).slimeId).toBe(2);
  });
  test('у стража руин вещи нет; никто не бил — нет', () => {
    expect(w.rollTrophy(dice(0, 0), 'ruin_guardian', damage)).toBeNull();
    expect(w.rollTrophy(dice(0, 0), 'old_oak', [])).toBeNull();
  });
  test('у каждого рейд-босса — своя вещь; она снаряжение с весом, названием и починкой', () => {
    const bosses = new Set([...Object.values(RAID_BOSS_OF), ...Object.keys(GAME.bosses)]);
    expect(new Set(Object.values(RAID.trophies)).size).toBe(bosses.size);
    for (const boss of bosses) {
      const key = RAID.trophies[boss];
      expect(GEAR[key].repair).toBeDefined();
      expect(ITEM_TYPES[key]).toMatchObject({ kind: 'gear' });
      expect(ru.item[key] && en.item[key]).toBeTruthy();
    }
  });
  test('бонус — с качеством, прочность — нет; обычная вещь — как раньше', () => {
    expect(eq.effects('ent_club', 3).damage.melee).toBe(8.75);
    expect(eq.fullDurability('ent_club', 3)).toBe(120);
    expect(eq.fullDurability('ore_pick', 3)).toBe(250);
    expect(eq.maxDurability({ type_key: 'clay_shell', quality: 3, attrs: {} })).toBe(100);
    expect(eq.fullDurability('club', 3)).toBeGreaterThan(GEAR.club.durability);
    const worn = [{ type_key: 'crab_claw', quality: 3, durability: 5 }, { type_key: 'toad_cloak', quality: 3, durability: 5 }, { type_key: 'queen_shoes', quality: 3, durability: 5 }];
    expect(eq.combatBonuses(worn).damage).toEqual({ melee: 0, ranged: 0, block: 5 });
    expect(eq.gatherSpeedMultiplier(worn, 'fishing')).toBeCloseTo(0.75);
    expect(eq.moveSpeedMultiplier(worn)).toBeCloseTo(0.8125);
    const plan = eq.repairPlan({ type_key: 'ent_club', quality: 3, durability: 10, attrs: {} });
    expect(plan).toMatchObject({ material: 'wood' });
    expect(plan.newMax).toBeLessThan(120);
  });
});

describe('тексты', () => {
  test('вещь с босса — в «Последних делах» и в сводке', () => {
    const e = { type: 'raid.trophy', slime_id: 1, params: { monster: 'old_oak', item: 'ent_club', stored: false } };
    const t = (k, p) => translate('ru', k, p);
    expect(diaryText(t, diaryEntry(e))).toBe('вещь с босса Старый Дуб: 🏏 Дубина древня');
    const { text } = digest.buildDigest({
      t, variants: (k) => ru.journal[k.replace(/^journal\./, '')] || [], entries: [{ ...e, id: 1, created_at: new Date(1000) }],
      slimes: [{ id: 1, name: 'Буль' }], skillsNow: {}, skillsBefore: {}, since: new Date(0), now: new Date(2000), offsetMin: 0, random: () => 0
    });
    expect(text).toContain('🎁 вещь с босса «Старый Дуб»: 🏏 Дубина древня');
    expect(text).not.toMatch(/\{\{|undefined/);
  });
  test('сообщения о вещи и о боссе — без пустых подстановок', () => {
    for (const lang of ['ru', 'en']) {
      for (const key of ['raid.trophy', 'raid.trophy_stored', 'hunt.depleted', 'hunt.depleted_plain']) {
        const text = renderMessage({ key, params: { name: 'Буль' }, keys: { boss: 'monster.toad_queen', item: 'item.ent_club' } }, lang);
        expect(text).not.toMatch(/\{\{|\}\}|undefined/);
      }
    }
  });
  test('шутки: у каждого монстра и у вещи с босса — не меньше 30, RU и EN парами, без повторов', () => {
    for (const k of [...new Set(Object.keys(MONSTERS).map((m) => `fight_win_${digest.monsterJokeKind(m)}`)), 'raid_trophy']) {
      expect(en.journal[k]).toHaveLength(ru.journal[k].length);
      for (const l of [ru, en]) {
        const pool = l.journal[k];
        expect(pool.length).toBeGreaterThanOrEqual(30);
        expect(new Set(pool).size).toBe(pool.length);
      }
    }
  });
});
