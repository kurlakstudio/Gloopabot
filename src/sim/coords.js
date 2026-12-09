'use strict';

// Координаты для игрока (GDD §15.2): внутри игра считает в осевых гексовых (q, r) с (0, 0) в
// центре Междуречья; игроку показываем сетку «x, y» с началом в левом нижнем углу карты:
// x — столбец слева направо, y — ряд снизу вверх, обе от 1. Столбец ряда — «odd-r» (гексы
// с острой вершиной вверх, нечётные ряды сдвинуты вправо). Начало зафиксировано константами,
// чтобы координаты не «поехали», если мир расширят.

const ORIGIN = Object.freeze({ minCol: -17, maxR: 22 }); // левый столбец и нижний ряд Междуречья (портретная карта)

/** Осевые (q, r) → «x, y» для игрока. */
function display(q, r) {
  const col = q + (r - (r & 1)) / 2;
  return { x: col - ORIGIN.minCol + 1, y: ORIGIN.maxR - r + 1 };
}

/** «x, y» — для подписей вида «(x, y)». */
function text(cell) {
  const { x, y } = display(Number(cell.q), Number(cell.r));
  return `${x}, ${y}`;
}

/** Параметры {{x}}, {{y}} для текстов локали. */
function params(cell) {
  return display(Number(cell.q), Number(cell.r));
}

module.exports = { ORIGIN, display, text, params };
