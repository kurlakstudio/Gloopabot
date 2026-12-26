'use strict';

// Летопись мира (GDD §8.2.2–§8.2.3): публикации бота «Глупабот» в общей группе Telegram.
// Одна группа (WORLD_FEED_CHAT_ID — числовой id или @имя) с темами RU и EN: каждое событие — в обе
// на своём языке, с одной и той же шуткой (номер варианта общий). Сообщение собирает отправщик:
// «📜 ЛЕТОПИСЬ · раздел», строка события с шуткой, хештеги.
// Как фид рыбалки Farm-tg: без настроенной группы или при BOT_ENV=test — не публикуем.

const events = require('../repositories/events');
const players = require('../repositories/players');
const realm = require('../repositories/realm');
const { translate } = require('../locales');
const { escapeHtml } = require('../utils/html');
const { MILESTONES } = require('../constants/skills');
const { shownKind } = require('../sim/building');
const { BUILDINGS } = require('../constants/buildings');

/** Разделы летописи: заголовок и хештег (chronicle.section_<s>, chronicle.tag_<s>). */
const SECTIONS = Object.freeze(['births', 'mastery', 'bosses', 'hunt', 'build', 'land', 'politics', 'war', 'crime', 'work', 'science', 'records', 'world']);

/** Сколько последних шуток события не повторять. */
const JOKE_NO_REPEAT = 10;

function feedTargets() {
  const raw = String(process.env.WORLD_FEED_CHAT_ID || '').trim();
  if (!raw || process.env.BOT_ENV === 'test') return [];
  // @AFKSlime — по имени группы; в очереди chat_id числовой, поэтому имя — в сообщении.
  const numeric = /^-?\d+$/.test(raw);
  const chatId = numeric ? Number(raw) : 0;
  const chat = numeric ? null : (raw.startsWith('@') ? raw : `@${raw}`);
  return [
    { lang: 'ru', thread: Number(process.env.WORLD_FEED_THREAD_RU) || null },
    { lang: 'en', thread: Number(process.env.WORLD_FEED_THREAD_EN) || null }
  ].map((t) => ({ ...t, chatId, chat }));
}

/** Номер шутки события: случайный, кроме последних JOKE_NO_REPEAT (их видели в группе). */
async function pickJoke(db, event, random = Math.random) {
  const pool = translate('ru', `feed_joke.${event}`);
  const n = Array.isArray(pool) ? pool.length : 0;
  if (!n) return null;
  const { rows } = await db.query(
    `SELECT payload->'joke'->>'i' AS i FROM outbox WHERE kind = 'feed' AND payload->>'key' = $1 AND payload->>'lang' = 'ru'
      ORDER BY id DESC LIMIT $2`,
    [`feed.${event}`, JOKE_NO_REPEAT]
  );
  const recent = new Set(rows.map((r) => Number(r.i) % n));
  const free = [...Array(n).keys()].filter((i) => !recent.has(i));
  const from = free.length ? free : [...Array(n).keys()];
  return from[Math.floor(random() * from.length)];
}

/**
 * Приписка страны к территории события (GDD §8.2.3): земля страны — « (страна «…»)» после
 * территории. place: { territoryId } — страна владельца земли сейчас; { houseId } — страна рода
 * (у «Земля снова ничья» земля уже ничья — страна рода, потерявшего её). Ничья земля или страна
 * без названия — без приписки ('').
 */
async function realmAt(db, place) {
  if (!place) return '';
  let owner = place.houseId || null;
  if (place.territoryId) {
    const { rows: [t] } = await db.query('SELECT owner_house_id FROM territories WHERE id = $1', [place.territoryId]);
    owner = t?.owner_house_id || null;
  }
  if (!owner) return '';
  const name = await realm.realmName(db, owner);
  return name ? { key: 'chronicle.in_realm', params: { realm: escapeHtml(name) } } : '';
}

/** Что нужно, чтобы нарисовать слайма: пока облик — по характеру. */
const lookOf = (slime) => (slime ? { slimeId: Number(slime.id), temperament: slime.temperament || null } : null);
const face = (slime) => ({ temperament: slime?.temperament || null });

/** Лицо рода на картинке — его первый слайм. */
async function faceOf(db, houseId) {
  if (!houseId) return face(null);
  const { rows: [s] } = await db.query('SELECT temperament FROM slimes WHERE house_id = $1 ORDER BY ordinal LIMIT 1', [houseId]);
  return face(s);
}

/** Сообщение летописи без языка и темы (общее для RU и EN) — для очереди и для /admin_chronicle. */
async function buildPayload(db, { event, section, params = {}, keys = {}, localized = {}, place = null, boss = null, victory = false, winner = null, picture = null, scene = null }) {
  const withRealm = localized.territory ? { ...params, realm_at: await realmAt(db, place) } : params;
  // boss — вид монстра: сообщение уйдёт с его картинкой; victory — поверженного, winner — слайм-победитель на ней.
  // picture — постройка { kind, site }: с картинкой стройки или готового здания.
  // scene — прочие события: сцена { type, … } для feedScenes.js.
  return { key: `feed.${event}`, section, params: withRealm, keys, localized, ...(boss ? { boss } : {}), ...(boss && victory ? { bossScene: { scene: 'victory', winner: lookOf(winner) } } : {}), ...(picture ? { building: picture } : {}), ...(scene ? { scene } : {}) };
}

/**
 * Поставить событие летописи в очередь отправки (в обе языковые темы).
 * params — уже экранированные (имена слаймов и родов — ввод игроков).
 */
async function publish(db, opts) {
  const targets = feedTargets();
  if (!targets.length) return false;
  const base = await buildPayload(db, opts);
  const i = await pickJoke(db, opts.event);
  for (const t of targets) {
    await events.enqueueMessage(db, {
      chatId: t.chatId,
      kind: 'feed',
      payload: {
        ...base, lang: t.lang, thread: t.thread,
        ...(t.chat ? { chat: t.chat } : {}),
        ...(i === null ? {} : { joke: { key: `feed_joke.${opts.event}`, i } })
      }
    });
  }
  return true;
}

/** «Первое» (в мире или у рода): true — только в первый раз (запись в world_firsts). */
async function first(db, key, slimeId = null) {
  const { rowCount } = await db.query(
    'INSERT INTO world_firsts (key, slime_id) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, slimeId]
  );
  return rowCount === 1;
}

/** Имя рода для летописи (экранировано); у рода без имени — «безфамильный» на языке чата. */
async function house(db, houseId) {
  return realm.houseLabelParam(db, houseId, { html: true });
}
const slimeName = (s) => escapeHtml(s.name);
const territoryNames = (t) => ({ territory: { ru: t.name_ru, en: t.name_en } });

// ── 🐣 Новые роды ─────────────────────────────────────────────────────────────

/** Игрок впервые нажал /start: в мире новый род. */
async function onNewHouse(db, slime) {
  if (!(await first(db, `house:${slime.house_id}`, slime.id))) return false;
  return publish(db, { event: 'new_house', section: 'births', scene: { type: 'new_house', slime: face(slime) }, params: { name: slimeName(slime) } });
}

/** У рода родился 2-й, 3-й… слайм. */
async function onNewSlime(db, slime) {
  return publish(db, {
    event: 'new_slime', section: 'births', scene: { type: 'new_slime', slime: face(slime) },
    params: { name: slimeName(slime), house: await house(db, slime.house_id), n: Number(slime.ordinal) }
  });
}

// ── 🎓 Мастерство ─────────────────────────────────────────────────────────────

/**
 * Освоение навыка: запись в журнал; первый в мире мастер навыка и первое мастерство рода — в летопись.
 * @returns {boolean} первым ли на сервере
 */
async function onSkillMastered(db, slime, skill) {
  const owner = await players.getSlimeOwner(db, slime.id);
  await events.addJournalEntry(db, { houseId: owner.house_id, slimeId: slime.id, type: 'skill.mastered', params: { skill } });
  const keys = { skill: `skill.${skill}` };
  const scene = { type: 'skill', slime: face(slime), skill };
  const worldFirst = await first(db, `mastery:${skill}`, slime.id);
  if (worldFirst) await publish(db, { event: 'first_mastery', section: 'mastery', scene: { ...scene, world: true }, params: { name: slimeName(slime) }, keys });
  // Первое мастерство рода — раз на род; первым в мире уже объявлено — не дублируем.
  if (await first(db, `house_mastery:${owner.house_id}`, slime.id) && !worldFirst) {
    await publish(db, { event: 'house_mastery', section: 'mastery', scene, params: { name: slimeName(slime), house: await house(db, owner.house_id) }, keys });
  }
  return worldFirst;
}

/** Практика выросла: первый в мире на вехе навыка (20, 50, 100…) — в летопись. */
async function onSkillProgress(db, slime, skill, before, after) {
  const from = Number(before?.practice) || 0;
  const to = Number(after?.practice) || 0;
  for (const m of MILESTONES) {
    if (from >= m || to < m) continue;
    if (await first(db, `milestone:${skill}:${m}`, slime.id)) {
      await publish(db, { event: 'first_milestone', section: 'mastery', scene: { type: 'skill', slime: face(slime), skill, world: true }, params: { name: slimeName(slime), m }, keys: { skill: `skill.${skill}` } });
    }
  }
}

// ── 🏹 Охота и 🛠 рекорды ─────────────────────────────────────────────────────

/** Первая в мире победа над видом зверя (молодой и взрослый — один вид). */
async function onMonsterKilled(db, slime, monster) {
  const kind = String(monster).replace(/_young$/, '');
  if (!(await first(db, `monster:${kind}`, slime.id))) return false;
  return publish(db, { event: 'first_kill', section: 'hunt', scene: { type: 'kill', slime: face(slime), monster }, params: { name: slimeName(slime) }, keys: { monster: `monster.${monster}` } });
}

/** Первое в мире изделие (снаряжение и инструменты — по виду предмета). */
async function onCrafted(db, slime, typeKey) {
  if (!(await first(db, `craft:${typeKey}`, slime.id))) return false;
  return publish(db, { event: 'first_craft', section: 'records', scene: { type: 'craft', slime: face(slime), item: typeKey }, params: { name: slimeName(slime) }, keys: { item: `item.${typeKey}` } });
}

// ── 👹 Боссы ──────────────────────────────────────────────────────────────────

async function onRaidSpawn(db, territory, bossKey, resource, territoryId = null) {
  return publish(db, {
    event: 'raid_spawn', section: 'bosses', boss: bossKey, localized: territory, place: { territoryId }, keys: { boss: `monster.${bossKey}`, resource: `item.${resource}` }
  });
}

/** Босс повержен; top — слайм с наибольшим уроном (или null). */
async function onRaidDefeated(db, territory, boss, top) {
  const keys = { boss: `monster.${boss.boss_key}`, resource: `item.${boss.resource}` };
  const place = { territoryId: boss.territory_id };
  if (!top) return publish(db, { event: 'raid_defeated', section: 'bosses', boss: boss.boss_key, victory: true, localized: territory, place, keys });
  return publish(db, {
    event: 'raid_defeated_by', section: 'bosses', boss: boss.boss_key, victory: true, winner: top, localized: territory, place, keys,
    params: { name: slimeName(top), house: await house(db, top.house_id) }
  });
}

async function onRuinsDungeon(db, t) {
  return publish(db, { event: 'ruins_dungeon', section: 'bosses', boss: 'ruin_guardian', localized: territoryNames(t), place: { territoryId: t.id } });
}

async function onRuinsCleared(db, t, top) {
  if (!top) return publish(db, { event: 'ruins_cleared', section: 'bosses', boss: 'ruin_guardian', victory: true, localized: territoryNames(t), place: { territoryId: t.id } });
  return publish(db, {
    event: 'ruins_cleared_by', section: 'bosses', boss: 'ruin_guardian', victory: true, winner: top, localized: territoryNames(t), place: { territoryId: t.id },
    params: { name: slimeName(top), house: await house(db, top.house_id) }
  });
}

// ── 🏗 Стройка, 🏰 земля ──────────────────────────────────────────────────────

/** Заложена постройка (шалаш и улучшения ратуши — нет). */
async function onSiteStarted(db, building, t) {
  if (BUILDINGS[building.kind]?.claimless || BUILDINGS[building.kind]?.upgradeOf) return false;
  return publish(db, {
    event: 'site_started', section: 'build', picture: { kind: building.kind, site: true }, localized: territoryNames(t), place: { territoryId: t.id },
    params: { house: await house(db, building.house_id) }, keys: { kind: `building.${building.kind}` }
  });
}

/**
 * Постройка готова: усадьба на ничьей земле — «земля обрела владельца», ратуша и её улучшение —
 * «поселение», остальное (кроме шалаша) — «достроено».
 */
async function onBuilt(db, building, t, { claimed = false, level = null } = {}) {
  const def = BUILDINGS[building.kind] || {};
  const h = await house(db, building.house_id);
  const place = { territoryId: t.id };
  const picture = { kind: building.kind };
  if (level) {
    return publish(db, {
      event: level > 1 ? 'settlement_grew' : 'settlement_founded', section: 'land', picture, localized: territoryNames(t), place,
      params: { house: h }, keys: { size: `settlement.size_${level}` }
    });
  }
  if (claimed) return publish(db, { event: 'land_claimed', section: 'land', picture, localized: territoryNames(t), place, params: { house: h } });
  if (def.claimless) return false;
  return publish(db, { event: 'built', section: 'build', picture, localized: territoryNames(t), place, params: { house: h }, keys: { kind: `building.${building.kind}` } });
}

/** Род дал своей постройке новое название (GDD §3.9.8): на картинке — сама постройка или её стройка. */
async function onBuildingNamed(db, building, t, name) {
  const kind = shownKind(building);
  return publish(db, {
    event: 'building_named', section: 'build', picture: { kind, site: building.status === 'site' }, localized: territoryNames(t), place: { territoryId: t.id },
    params: { house: await house(db, building.house_id), name: escapeHtml(name) }, keys: { kind: `building.${kind}` }
  });
}

/** Род выкупил ничью землю (GDD §3.9.3a); seat — его замок, цитадель или дворец. */
async function onLandBought(db, houseId, t, seat) {
  return publish(db, {
    event: 'land_bought', section: 'land', picture: { kind: seat }, localized: territoryNames(t), place: { territoryId: t.id },
    params: { house: await house(db, houseId) }
  });
}

async function onLandLost(db, t, houseId) {
  return publish(db, { event: 'land_lost', section: 'land', scene: { type: 'land_lost' }, localized: territoryNames(t), place: { houseId }, params: { house: houseId ? await house(db, houseId) : '?' } });
}

/**
 * Держатель титула переименовал владение (GDD §3.8.3, §4.2). land — единица карты со старым именем
 * { kind, id, name_ru, name_en }. Страна в скобках — только у баронства: выше земли бывают разных стран.
 */
async function onLandRenamed(db, houseId, land, name) {
  return publish(db, {
    event: 'land_renamed', section: 'land', scene: { type: 'land_renamed', slime: await faceOf(db, houseId), rank: land.kind },
    localized: territoryNames(land), place: land.kind === 'barony' ? { territoryId: land.id } : null,
    params: { house: await house(db, houseId), name: escapeHtml(name) }, keys: { unit: `chronicle.unit_${land.kind}` }
  });
}

// ── 👑 Политика ───────────────────────────────────────────────────────────────

/** Новые титулы графа, герцога, короля — каждый (титул, род) один раз. Барон — это «земля обрела владельца». */
async function announceTitles(db) {
  const { rows } = await db.query(
    `SELECT ti.kind, ti.unit_id, ti.house_id,
            COALESCE(d.name_ru, g.name_ru, b.name_ru) AS name_ru, COALESCE(d.name_en, g.name_en, b.name_en) AS name_en
       FROM titles ti
       LEFT JOIN districts d ON ti.kind = 'county' AND d.id = ti.unit_id
       LEFT JOIN regions g ON ti.kind = 'duchy' AND g.id = ti.unit_id
       LEFT JOIN biomes b ON ti.kind = 'kingdom' AND b.id = ti.unit_id
      ORDER BY ti.kind, ti.unit_id`
  );
  let n = 0;
  for (const r of rows) {
    if (!(await first(db, `title:${r.kind}:${r.unit_id}:${r.house_id}`))) continue;
    await publish(db, {
      event: `title_${r.kind}`, section: 'politics', scene: { type: 'title', slime: await faceOf(db, r.house_id), rank: r.kind }, localized: { unit: { ru: r.name_ru, en: r.name_en } },
      params: { house: await house(db, r.house_id) }
    });
    n += 1;
  }
  return n;
}

/** Присяга; knight — вассал без земли стал рыцарем (GDD §3.8.3), в тексте — титул. */
async function onOath(db, vassalId, liegeId, { knight = false } = {}) {
  return publish(db, {
    event: 'oath', section: 'politics', scene: { type: 'oath', a: await faceOf(db, vassalId), b: await faceOf(db, liegeId) },
    params: { vassal: await house(db, vassalId), liege: await house(db, liegeId) },
    keys: { rank: knight ? 'realm.rank_knight' : 'realm.rank_vassal' }
  });
}

async function onAlliance(db, aId, bId) {
  return publish(db, { event: 'alliance', section: 'politics', scene: { type: 'alliance', a: await faceOf(db, aId), b: await faceOf(db, bId) }, params: { a: await house(db, aId), b: await house(db, bId) } });
}

async function onRealmNamed(db, houseId, name) {
  return publish(db, { event: 'realm_named', section: 'politics', scene: { type: 'realm_named', slime: await faceOf(db, houseId) }, params: { house: await house(db, houseId), realm: escapeHtml(name) } });
}

// ── ⚔️ Война ──────────────────────────────────────────────────────────────────

/** Сцена войны: нападающий — a, защитник — b. */
async function warScene(db, type, war) {
  return { type, a: await faceOf(db, war.attacker_house_id), b: await faceOf(db, war.defender_house_id) };
}

async function onWarDeclared(db, war, t) {
  return publish(db, {
    event: 'war_declared', section: 'war', scene: await warScene(db, 'war', war), localized: territoryNames(t), place: { territoryId: t.id },
    params: { attacker: await house(db, war.attacker_house_id), defender: await house(db, war.defender_house_id) }
  });
}

/** Первый удар осады войны — один раз на войну. */
async function onSiege(db, war, slime) {
  if (!(await first(db, `siege:${war.id}`, slime.id))) return false;
  return publish(db, {
    event: 'siege', section: 'war', scene: { type: 'siege', a: face(slime) },
    params: { attacker: await house(db, war.attacker_house_id), defender: await house(db, war.defender_house_id) }
  });
}

async function onWarEnd(db, war, outcome) {
  return publish(db, {
    event: `war_end_${outcome}`, section: 'war', scene: await warScene(db, `war_${outcome}`, war),
    params: { attacker: await house(db, war.attacker_house_id), defender: await house(db, war.defender_house_id) }
  });
}

// ── 🦹 Преступность, 💼 работа, 🔬 наука, 🗓 мир ───────────────────────────────

/** Слайм стал преступником (новая метка, не продление). */
async function onOutlaw(db, slime, t) {
  return publish(db, {
    event: 'outlaw', section: 'crime', scene: { type: 'outlaw', slime: face(slime) }, localized: t ? territoryNames(t) : { territory: { ru: '?', en: '?' } }, place: t ? { territoryId: t.id } : null,
    params: { name: slimeName(slime), house: await house(db, slime.house_id) }
  });
}

const jobScene = (type, slime, building) => ({ type, slime: face(slime), building: building.kind || null });

/** Слайм нанят в постройку чужого рода. */
async function onHire(db, slime, building, post) {
  if (Number(slime.house_id) === Number(building.house_id)) return false;
  return publish(db, {
    event: 'hire', section: 'work', scene: jobScene('hire', slime, building),
    params: { name: slimeName(slime), house: await house(db, slime.house_id), employer: await house(db, building.house_id) },
    keys: { post: `job.post_${post}` }
  });
}

/** Работника чужого рода уволили; absent — за прогулы. */
async function onFired(db, slime, building, post, { absent = false } = {}) {
  if (Number(slime.house_id) === Number(building.house_id)) return false;
  return publish(db, {
    event: 'fired', section: 'work', scene: jobScene('fired', slime, building),
    params: { name: slimeName(slime), house: await house(db, slime.house_id), employer: await house(db, building.house_id), why: absent ? { key: 'chronicle.why_absent' } : '' },
    keys: { post: `job.post_${post}` }
  });
}

/** Слайм сам ушёл с работы у чужого рода. */
async function onQuit(db, slime, building, post) {
  if (Number(slime.house_id) === Number(building.house_id)) return false;
  return publish(db, {
    event: 'quit', section: 'work', scene: jobScene('quit', slime, building),
    params: { name: slimeName(slime), house: await house(db, slime.house_id), employer: await house(db, building.house_id) },
    keys: { post: `job.post_${post}` }
  });
}

/** Страна открыла знание (ruler — род-правитель страны). */
async function onKnowledge(db, rulerId, knowledge) {
  const named = await realm.realmName(db, rulerId);
  const params = { house: await house(db, rulerId) };
  if (named) params.realm = escapeHtml(named);
  return publish(db, { event: named ? 'knowledge_realm' : 'knowledge', section: 'science', scene: { type: 'knowledge', slime: await faceOf(db, rulerId) }, params, keys: { knowledge: `science.k_${knowledge}` } });
}

async function onSeason(db, season) {
  return publish(db, { event: 'season', section: 'world', scene: { type: 'season', season }, keys: { season: `season.${season}`, hint: `season.hint_${season}` } });
}

module.exports = {
  SECTIONS, publish, buildPayload, realmAt, feedTargets, pickJoke, first,
  onNewHouse, onNewSlime, onSkillMastered, onSkillProgress, onMonsterKilled, onCrafted,
  onRaidSpawn, onRaidDefeated, onRuinsDungeon, onRuinsCleared,
  onSiteStarted, onBuilt, onLandLost, onLandBought, onBuildingNamed, onLandRenamed, announceTitles, onOath, onAlliance, onRealmNamed,
  onWarDeclared, onSiege, onWarEnd, onOutlaw, onHire, onFired, onQuit, onKnowledge, onSeason
};
