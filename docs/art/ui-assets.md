# Каталог ассетов интерфейса сайта (веб-клиент v2)

Ассеты полос, окон и кнопок сайта по образцу Forge of Empires ([web-client-v2.md](../tech/web-client-v2.md) §7).
Стиль — тот же, что у карты ([map-assets.md](map-assets.md)): тёплая «настольная» диорама, мягкий
свет сверху-слева, сочная, но мягкая палитра. Генерация — через Claude in Chrome запросами в
ChatGPT (решение владельца 2026-12-14); каждая картинка просматривается до того, как лечь в репо.

Нет файла — сайт рисует эмодзи и простую рамку CSS, поэтому ассеты добавляются по одному.

## 1. Как генерируем

- **Листами**: несколько значков одной группы — одной картинкой-сеткой (например 4×2) на
  прозрачном фоне; скрипт `scripts/slice-sheet.js` режет лист на файлы по сетке. Так у значков
  одной группы один свет и масштаб.
- **Один чат** на весь набор: первый удачный лист прикладывается к следующим запросам
  («same style and lighting as the reference»).
- Путь файлов: `web/public/ui/<группа>/<key>.png`; сайт берёт их как `/ui/<группа>/<key>.png`.

### Общий стиль — в начало каждого промпта

> Cozy hand-painted fantasy game UI art for a browser strategy game about slimes, in the style of a
> premium tabletop board game: warm wood and parchment materials, soft warm daylight from the
> top-left, gentle ambient occlusion, saturated but soft palette, chunky readable shapes, no outlines,
> no text, no letters, no numbers.

### Лист значков — в конец промпта

> A sprite sheet of N separate icons arranged in a strict grid of C columns and R rows with generous
> equal empty spacing, each icon centered in its own cell and filling about 70% of the cell, all icons
> at the same scale and lighting, fully transparent background, no grid lines, no labels.
> Square cells, 1024×512 PNG (or 1024×1024 for 4×4).

## 2. Наборы

| Группа | Ключи (по порядку в сетке) | Сетка | Назначение |
|---|---|---|---|
| `menu` | build, work, items, afk, house, trade, realm, path | 4×2 | кнопки нижнего меню |
| `menu2` | more, bell, guide, logout, center, zoom_in, zoom_out, close | 4×2 | кнопки полос и окон |
| `res` | coin, inspiration, slimes, season_spring, season_summer, season_autumn, season_winter, storm | 4×2 | верхняя полоса |
| `att` | neglected, stalled, applications, debt, storage_full, revenue, idle, fight; exhausted, dead | 4×2; 2×1 | значки внимания на карте |
| `frame` | wood, parchment | по одному | бесшовные материалы: дерево — полосы и заголовки окон, пергамент — окна и панели |
| `portrait` | glutton, sleepy, hamster, fisher, brawler, tourist, inventor, minstrel, coward; rambler | 3×3; 1×1 | портрет слайма по характеру: полоса слаймов, шапка слайма |

### Описания значков

- **menu**: build — молоток и брусок; work — кирка в корзине с ягодами; items — кожаная сумка;
  afk — светящийся мозг-слизь с шестерёнкой; house — герб рода со слаймом; trade — мешочек монет и
  весы; realm — флаг на древке; path — компас с тропинкой.
- **menu2**: more — шестерёнка; bell — колокольчик; guide — раскрытая книга; logout — открытая
  деревянная дверь; center — мишень-прицел; zoom_in — лупа с плюсом в виде листика; zoom_out —
  лупа; close — деревянный крестик.
- **res**: coin — медная монета; inspiration — светящаяся звёздочка-искра; slimes — зелёный слайм;
  сезоны — росток, солнце, кленовый лист, снежинка; storm — грозовая туча.
- **att** (круглые медальоны с рисунком): neglected — паутина; stalled — пустой ящик;
  applications — свиток с пером; debt — треснувшая монета; storage_full — переполненный ящик;
  revenue — мешочек с монетами; idle — «zzz» облачко; fight — скрещённые мечи; exhausted — расплывшийся слайм с
  глазами-спиралями, оранжевый ободок; dead — добродушный череп, сливовый ободок.

## 3. Журнал генерации

- **2026-12-14** — ChatGPT в Chrome владельца, один чат «Generate Slime Game Icons». Четыре листа 4×2
  (1774×887): `menu`, `menu2`, `res`, `att` — промпты: общий стиль §1 + лист значков + описания §2;
  каждый следующий — «same style, scale, lighting and layout». Лист `res` первый раз вышел на тёмном
  фоне — переделан запросом «fully transparent background»; второй вариант пришёл на нарисованной
  светлой шахматке без альфа-канала — `slice-sheet.js` убирает её заливкой от краёв ячейки.
  Нарезка: `node scripts/slice-sheet.js <лист> web/public/ui/<группа> 4x2 <ключи> 128` — 32 файла,
  672 КБ. Скачивание листов — с разрешения владельца.
- **2026-12-14, второй заход** — тот же чат: лист портретов 3×3 (1254×1254; один и тот же зелёный слайм
  с предметом характера), бесшовные текстуры дерева и пергамента (1254×1254, без альфа-канала). Портреты:
  `node scripts/slice-sheet.js <лист> web/public/ui/portrait 3x3 <характеры> 192` — нарезка теперь стирает
  крапинки вокруг значка (пятна меньше 0,4 % от крупнейшего), «z» и ноты остаются. Текстуры уменьшены до
  512 px JPEG (`web/public/ui/frame/{wood,parchment}.jpg`, 24–32 КБ), швы проверены плиткой 2×2.
  В CSS дерево притемнено, пергамент осветлён полупрозрачным слоем — текст читается.
- **2026-12-26** — лист 2×1 `exhausted`, `dead` (у этих двух статусов картинок не было, на живой карте сайта вместо них была
  битая картинка). `node scripts/slice-sheet.js <лист> web/public/ui/att 2x1 exhausted,dead 128`.
- **2026-12-26** — портрет `rambler` (Грибной плутала): новый чат ChatGPT, образцы — портреты `tourist` и `coward`; грибы —
  коричневые боровики, без красных шляпок (мухомор — рейд-босс). `node scripts/slice-sheet.js <картинка> web/public/ui/portrait 1x1 rambler 192`,
  спрайт карты `own_rambler` — `scripts/build-slime-sprites.js`; глаза — `EYES` в `src/constants/feed-art.js`.
