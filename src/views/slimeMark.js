'use strict';

// Отметка слайма в переключателе (GDD §8.6 п. 4) — общая для бота и сайта: режим (📜 🧠 🌀 ⚓ или ⚠️)
// и занятие. У любого занятия есть свой значок (пожелание владельца 2026-12-26).

const needs = require('../sim/needs');
const decreeService = require('../services/decreeService');
const { RECIPES } = require('../constants/recipes');
const { GATHERABLES } = require('../constants/gathering');

const MARKS = Object.freeze({
  // режим
  trouble: '⚠️', decree: '📜', afk: '🧠', autoplay: '🌀', hold: '⚓', idle: '😌',
  // занятие
  dead: '💀', fight: '⚔️', sleep: '💤', shift: '💼', move: '🚶',
  wood: '🪓', mine: '⛏', fish: '🎣', pick: '🧺', cook: '🍳', craft: '🔨', repair: '🔧', hunt: '🏹',
  build: '🏗', road: '🛤', farm: '🌾', book: '📖', research: '📚', city: '🏙', siege: '🏰', banditry: '🗡',
  busy: '⏳' // занятие, которому забыли дать значок
});

const GATHER_MARKS = Object.freeze({ woodcutting: 'wood', mining: 'mine', fishing: 'fish' });
const SAME = new Set(['sleep', 'shift', 'move', 'fight', 'craft', 'repair', 'build', 'road', 'farm', 'book', 'research', 'city', 'siege', 'banditry', 'dead']);

/** Ключ значка занятия; нет занятия — null. */
function activityMark(act) {
  if (!act) return null;
  if (act.type === 'gather') return GATHER_MARKS[GATHERABLES[act.resource]?.skill] || 'pick';
  if (act.type === 'craft' && RECIPES[act.recipe]?.skill === 'cooking') return 'cook';
  if (act.type === 'hunt_search') return 'hunt';
  if (act.type === 'pvp') return 'fight';
  return SAME.has(act.type) ? act.type : 'busy';
}

/**
 * Ключи отметки по порядку: гибель, бой — одни; здоровье < 30 % — ⚠️ и занятие; сон и смена — одни;
 * иначе режим (стоит здесь, по указу, АФК, самоиграйка) и занятие; руками игрока — только занятие.
 * Без занятия: ⚓, 🌀 или 😌. @returns {string[]} не пусто
 */
function slimeMarks(s, now = new Date()) {
  if (s.state === 'dead') return ['dead'];
  const act = activityMark(s.activity);
  if (act === 'fight') return ['fight'];
  const max = needs.maxStats(s.food_slots, now);
  const hp = needs.currentHp({ hp: s.hp, hpAt: s.hp_at, max: max.hp, now, sickUntil: s.sick_until });
  if (hp / max.hp < 0.3) return ['trouble', ...(act ? [act] : [])];
  if (act === 'sleep' || act === 'shift') return [act];
  if (!act) return [s.hold ? 'hold' : s.autoplay_since ? 'autoplay' : 'idle'];
  // Самоиграйка — и в АФК, пока сценариям нечего делать (GDD §3.5.7).
  const mode = s.hold ? 'hold' : decreeService.busyByDecree(s) ? 'decree' : s.autoplay_since ? 'autoplay' : s.afk ? 'afk' : null;
  return mode ? [mode, act] : [act];
}

/** Значки отметки одной строкой: «🧠🪓». */
const markText = (marks) => marks.map((k) => MARKS[k]).join('');

/** Отметка для сайта: значки и их ключи (слова — slimes.switch_<ключ>). */
function markOf(s, now = new Date()) {
  const marks = slimeMarks(s, now);
  return { marks, mark: markText(marks) };
}

module.exports = { MARKS, markOf, slimeMarks, activityMark, markText };
