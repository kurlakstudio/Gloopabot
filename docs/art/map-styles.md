# Карта окрестности: варианты визуального стиля

**Выбрано 2026-12-08: 4 — изометрия.** Каталог ассетов — [map-assets.md](map-assets.md).

Черновик для выбора стиля (до каталога ассетов `map-assets.md`). Тестовая сцена одна на все
стили: слайм на лугу в центре, роща с грибами, холм с камнями и каменным крабом, поле с ратушей,
река, болото с жабой, граница двух территорий («Ивовый лог», «Сырой брод»).

Общие требования ко всем промптам (дописывать в конец любого промпта):

> Top-down view of a single hexagonal map tile, pointy-top hexagon, the hexagon fills the whole
> square canvas edge to edge, transparent background outside the hexagon, no text, no letters,
> no border frame, no UI, consistent lighting from the top-left, seamless edges so neighbouring
> hexes join cleanly. 512×512 PNG.

Для объектов (монстры, постройки, иконки ресурсов, слайм) вместо этого:

> Single isolated object, centered, transparent background, no ground tile under it, small soft
> contact shadow only, no text, readable silhouette at 48 px. 512×512 PNG.

---

## 1. Пиксель-арт (16-bit)

Ретро-JRPG, ограниченная палитра, читаемо на маленьком экране телефона, ассеты маленькие и
дешёвые. Подписи — пиксельным шрифтом на тёмной плашке.

**Промпт-образец (тайл «роща»):**
> 16-bit pixel art in the style of classic SNES top-down RPGs, limited 32-colour palette, crisp
> pixels with no anti-aliasing and no blur, 1-px dark outline. A grove hex tile: a few round
> deciduous trees with dark-green canopies, brown trunks, a small cluster of red mushrooms,
> dithered grass ground. Rendered at 64×64 logical pixels and scaled up ×8 with nearest-neighbour.

**Плюсы:** дёшево, единообразно, хорошо масштабируется кратно. **Минусы:** трудно держать
одинаковую сетку пикселей у генеративных картинок — понадобится чистка/даунскейл.

## 2. Акварель, «книжная» карта

Как карта на форзаце фэнтези-книги: бумага, мягкие пятна краски, тонкий тушевой контур,
подписи курсивом с засечками. Самый «уютный» и атмосферный вариант.

**Промпт-образец (тайл «роща»):**
> Hand-painted watercolor illustration on warm cream paper, soft pigment blooms and uneven
> wet edges, thin sepia ink linework, storybook fantasy map style. A grove hex tile: three
> rounded deciduous trees with layered green washes, brown trunks, a few small red mushrooms,
> pale green ground wash with visible paper grain.

**Плюсы:** выразительно, генерация даёт хороший результат с первого раза. **Минусы:** мелкие
объекты (иконки ресурсов, монстры) на 48 px читаются хуже, швы между тайлами заметнее.

## 3. Плоский вектор

Современный мобильный казуал: чистые формы без контура, насыщенные цвета, белые зазоры между
гексами, подписи в белых «таблетках». Самый читаемый вариант.

**Промпт-образец (тайл «роща»):**
> Flat vector illustration, clean geometric shapes, no outlines, no gradients, no texture,
> bright saturated casual mobile game palette, subtle two-tone shading only. A grove hex tile:
> three round tree canopies in two shades of green with simple brown trunks, one small red
> mushroom, solid medium-green ground.

**Плюсы:** максимальная читаемость, легко дорисовать недостающее кодом (как фоллбэки в
Farm-tg). **Минусы:** меньше атмосферы, «как у всех».

## 4. Изометрия, диорама

Гексы — объёмные плитки-островки с боковой гранью земли, объекты стоят вертикально и
отбрасывают тень. Похоже на настольную игру.

**Промпт-образец (тайл «роща»):**
> Isometric low-poly diorama, stylized hand-painted 3D game asset, soft ambient occlusion,
> warm daylight from the top-left. A single hexagonal ground tile seen from a 30° isometric
> angle with a visible brown earth side face about one eighth of the tile height. On top: three
> cone-shaped stylized trees, a few small red mushrooms, green grass top surface.

**Плюсы:** самый «игровой» и объёмный. **Минусы:** сложнее рендер (сортировка по глубине,
высоты клеток), объекты должны совпадать по ракурсу, на картинке помещается меньше подписей.
