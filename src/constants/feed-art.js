'use strict';

// Чем рисуются сцены летописи (GDD §8.2.3): значок ремесла и вид поры года.

/** Навык → картинка в медали: ['map', images/map/…] или ['ui', web/public/ui/…]. */
const SKILL_ART = Object.freeze({
  foraging: ['map', 'resources/berries'], woodcutting: ['map', 'resources/wood'], mining: ['map', 'resources/copper_ore'],
  fishing: ['map', 'resources/fish'], cooking: ['map', 'buildings/tavern'], carpentry: ['ui', 'menu/build'],
  tanning: ['map', 'buildings/tannery'], smithing: ['map', 'buildings/smithy'], construction: ['map', 'buildings/_site'],
  minting: ['ui', 'res/coin'], weaving: ['map', 'buildings/weaving'], pottery: ['map', 'buildings/potter_workshop'],
  farming: ['map', 'resources/wild_grain'], husbandry: ['map', 'buildings/pasture'], travel: ['ui', 'menu/path'],
  trading: ['ui', 'menu/trade'], scholarship: ['ui', 'menu2/guide'], sweeping: ['ui', 'att/neglected'],
  healing: ['map', 'resources/herbs'], questing: ['map', 'buildings/quest_board'], management: ['map', 'buildings/town_hall'],
  persuasion: ['ui', 'menu2/bell'], tactics: ['ui', 'att/fight'], ambush: ['map', 'decor/marsh_1'],
  siege: ['map', 'buildings/ruins/manor'], guarding: ['map', 'buildings/storage'], hunting: ['map', 'monsters/biter_hare'],
  stealth: ['map', 'slimes/own_coward'], health: ['ui', 'res/slimes'], melee: ['map', 'slimes/own_brawler'],
  ranged: ['ui', 'menu2/center'], block: ['ui', 'menu/house'], flee: ['ui', 'menu2/logout']
});

/** Пора года: небо, земля, декор [ассет, x, подъём, ширина, высота], что лежит на земле. Зима — дожди и грязь (§3.11). */
const SEASON_LOOK_CARD = Object.freeze({
  spring: {
    sky: [[0, '#fffbe0'], [0.45, '#bfe6d8'], [1, '#6fb0d0']], ground: '#7cbf5a', cover: 'seasons/petals',
    decor: [['decor/grove_2', 0.17, 24, 330, 400], ['decor/meadow_1', 0.86, 10, 190, 190]]
  },
  summer: {
    sky: [[0, '#fff3b0'], [0.45, '#8fd3f0'], [1, '#3f93cf']], ground: '#86b84a', cover: null,
    decor: [['decor/grove_1', 0.17, 24, 330, 400], ['decor/field_1', 0.86, 10, 210, 210]]
  },
  autumn: {
    sky: [[0, '#ffe2a6'], [0.45, '#e39a5c'], [1, '#7d5a78']], ground: '#a5813f', cover: 'seasons/leaves',
    decor: [['decor/grove_3', 0.17, 24, 330, 400], ['resources/mushrooms', 0.86, 0, 150, 150]]
  },
  winter: {
    sky: [[0, '#c3cedb'], [0.45, '#8496ab'], [1, '#46546b']], ground: '#6e6a4c', cover: 'seasons/mud', rain: true,
    decor: [['decor/marsh_2', 0.17, 20, 320, 390], ['decor/foothill_2', 0.86, 6, 210, 190]]
  }
});

/** Где глаза у облика slimes/own_<характер> (обрезанного): середина x, y и расстояние — доли ширины и высоты. */
const EYES = Object.freeze({
  brawler: [0.43, 0.44, 0.29], coward: [0.55, 0.4, 0.25], fisher: [0.49, 0.53, 0.22], glutton: [0.48, 0.35, 0.33], hamster: [0.37, 0.56, 0.23],
  inventor: [0.48, 0.44, 0.26], minstrel: [0.54, 0.43, 0.26], sleepy: [0.54, 0.61, 0.3], tourist: [0.36, 0.33, 0.24],
  rambler: [0.38, 0.45, 0.21], none: [0.5, 0.45, 0.38]
});

module.exports = { SKILL_ART, SEASON_LOOK_CARD, EYES };
