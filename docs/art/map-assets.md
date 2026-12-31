# Каталог ассетов карты окрестности (изометрия)

Картинка экрана «🗺 Карта»: клетка слайма и всё в радиусе **2 гексов** (19 клеток). Стиль —
**изометрическая диорама** (выбран 2026-12-08, варианты — [map-styles.md](map-styles.md)).
Ключи файлов — ключи из констант и глоссария (`src/constants/terrain.js`, `gathering.js`,
`monsters.js`, `buildings.js`).

Любого файла может не быть: рендер рисует вместо него цветную заливку или простую фигуру
(как в Farm-tg). Так что ассеты можно добавлять по одному, и код от этого не меняется.

---

## 1. Как собирается картинка

| Слой (снизу вверх) | Что | Откуда |
|---|---|---|
| 1. Фон-карта | пергамент (пятна, крапинки, виньетка); клетки мира за радиусом 2 (до 5) — плоские, выцветшие, с тонкой сеткой; тень под островом | код + `terrain/*.png` |
| 2. Боковые грани гексов | две видимые грани (юго-запад светлее, юго-восток в тени), затенение к низу, текстура идёт вдоль ребра | `sides/*.png`, иначе тёмный цвет |
| 3. Верх гексов | поверхность ландшафта; текстура привязана к сетке всей картинки (без шва между клетками одной местности), общий свет сверху-слева, едва заметная сетка, светлая кромка над обрывом | `terrain/*.png`, иначе цвет ландшафта |
| 3а. Переходы | разная местность — текстура соседа растворяется от ребра (на ребре 50/50); у воды — песок на берегу и пена на воде; у подножия более высокой клетки — тень | код |
| 4. Границы территорий | пунктир между клетками разных территорий | код |
| 5. Объекты, от дальних к ближним | декор, постройки, монстры, слаймы | `decor/`, `buildings/`, `monsters/`, `slimes/` |
| 6. Значки ресурсов | маленькие иконки запаса у переднего края клетки | `resources/*.png` + уровень запаса кодом |
| 7. Подписи | названия территорий, полоски здоровья боссов | код (текст на плашке) |

**Почему поверхности — плоские текстуры.** ChatGPT не умеет повторять один и тот же
изометрический ракурс гекса с точностью до пикселя. Поэтому поверхность генерируется как
**квадратная бесшовная текстура строго сверху**, а код вырезает гекс, сжимает его по вертикали
(×0.6) и дорисовывает боковую грань. Объёмными картинками остаются только **объекты** на
клетках: у них ракурс должен быть одним и тем же, но пиксельная точность не нужна.

## 2. Технические требования

### Геометрия рендера (для справки, задаётся в коде)
- Картинка **почти квадратная 900×860** (под экран телефона), JPEG. Гекс с острой вершиной вверх,
  радиус 100 px, сжатие по вертикали ×0.66, так что верх гекса — 173×132 px; остров из 5 гексов —
  во всю ширину, пустой бумаги сверху и снизу нет. Боковая грань — 24 px плюс высота ландшафта.
  Вверху листа — плашка сезона и погоды. Понадобится место под доп. инфо — увеличить `height`.
- Высота плиток (только для красоты, на игру не влияет): море −8, река −6, болото −2, остальные 0.
  Холм, предгорье и горы — не поднятая плита, а картинка холма или пика на клетке общего уровня (§4а).

### Файлы
| Тип | Размер PNG | Фон | Опорная точка |
|---|---|---|---|
| Поверхность `terrain/` | 512×512, бесшовная | непрозрачный | — |
| Боковая грань `sides/` | 512×128, бесшовная по горизонтали | непрозрачный | — |
| Объект (`decor/`, `buildings/`, `monsters/`, `slimes/`) | 512×512 | прозрачный | низ-центр, точка опоры ≈ (256, 470) |
| Значок ресурса `resources/` | 256×256 | прозрачный | центр |

Объекты на картинке рисуются в масштабе: постройка ≈ 120 px шириной, рейд-босс ≈ 100 px, монстр
≈ 55 px, свой слайм ≈ 60 px, чужой ≈ 40 px, дерево декора ≈ 45 px, значок ресурса 26 px.
**Силуэт должен читаться на 48 px** — мелкие детали пропадут.

Путь: `src/images/map/<папка>/<key>.png`.

### Общие части промптов

**СТИЛЬ** — дописывать в начало каждого промпта:
> Stylized isometric diorama game art, cozy hand-painted low-poly look like a premium tabletop
> board game, soft warm daylight from the top-left, gentle ambient occlusion, saturated but
> soft palette, chunky readable shapes, no outlines.

**ОБЪЕКТ** — дописывать в конец промптов объектов:
> Single isolated object, 3/4 front view with the camera elevated about 35° and facing the
> viewer straight on (not rotated 45°), standing on an invisible ground plane, its base
> touching the bottom-centre of the frame, small soft contact shadow only, no ground tile, no
> pedestal, transparent background, no text, no letters, silhouette readable at 48 px.
> 512×512 PNG.

**ПОВЕРХНОСТЬ** — дописывать в конец промптов поверхностей:
> Seamless tileable ground texture seen strictly from directly above (orthographic top-down,
> no perspective, no horizon), flat lighting, only ground-level detail (grass blades, pebbles,
> ripples) — no trees, rocks, buildings or anything that casts a tall shadow, no text.
> 512×512 PNG, edges wrap seamlessly.

**ЗНАЧОК** — дописывать в конец промптов значков ресурсов:
> Small chunky 3D game icon of the item, 3/4 view, centered, fills ~80% of the frame,
> transparent background, no text, readable at 32 px. 256×256 PNG.

**Совет по единообразию.** Генерировать всё в одном чате. Первый удачный объект (лучше слайма)
прикладывать к следующим запросам: «same style, camera angle and lighting as the reference».

---

## 3. Поверхности ландшафтов — `terrain/<key>.png` (12)

Промпт: СТИЛЬ + сюжет + ПОВЕРХНОСТЬ.

| key | Ландшафт | Цвет-заглушка | Сюжет (en) |
|---|---|---|---|
| `field` | Поле | #f0cd66 | golden dry grass field with faint furrows and a few wheat stalks lying flat |
| `meadow` | Луг | #8fd36e | lush bright green meadow grass with tiny scattered white and pink flowers |
| `coast` | Побережье | #e8d8a8 | pale sandy beach with small shells and pebbles, a thin wet darker band |
| `riverbank` | Берег реки | #a9c98a | muddy green riverbank grass with wet pebbles and small puddles |
| `grove` | Роща | #52ad6c | shady forest floor: dark green moss, fallen leaves, twigs |
| `hill` | Холм | #c9b18a | dry hillside: sparse yellow-green grass over brown soil, small stones |
| `foothill` | Предгорье | #b39c80 | rocky foothill ground: grey gravel, cracked stone slabs, tufts of hardy grass |
| `floodplain` | Пойма | #9cc48a | wet floodplain: damp green grass, shallow puddles reflecting the sky, silt patches |
| `marsh` | Болото | #87a976 | murky marsh: dark olive water patches between moss hummocks, duckweed |
| `river` | Река | #4ea6e0 | clear blue river water with soft ripples and light caustics, flowing left to right |
| `mountain` | Горы | #9a958e | bare grey mountain rock with snow patches in crevices |
| `sea` | Море | #2f7fc4 | deep blue sea water with gentle waves and small white foam crests |

### Боковые грани — `sides/<key>.png` (3)

Промпт: СТИЛЬ + сюжет + «Seamless horizontal strip texture, side cross-section view, tiles
left-to-right. 512×128 PNG, no text.»

| key | Для ландшафтов | Сюжет (en) |
|---|---|---|
| `earth` | поле, луг, роща, берег, пойма, болото, побережье | layered brown soil cross-section with a thin grass lip on top, small roots and pebbles |
| `rock` | холм, предгорье, горы | layered grey-brown rock strata cross-section with cracks |
| `water` | река, море | translucent blue water cross-section darkening downward, sandy bottom line |

## 4. Декор ландшафтов — `decor/<terrain>_<n>.png`

Объекты, которые делают плитку объёмной. 1–3 варианта на ландшафт, код расставляет их
по клетке детерминированно (по координатам), чтобы картинка не прыгала между открытиями.
Промпт: СТИЛЬ + сюжет + ОБЪЕКТ.

| Файл | Сюжет (en) |
|---|---|
| `grove_1`, `grove_2`, `grove_3` | a stylized round deciduous tree, oak / birch / maple variants, chunky canopy |
| `hill_1`, `hill_2` | a low grassy mound with a couple of grey boulders / a single weathered rock outcrop |
| `foothill_1`, `foothill_2` | a jagged grey rock spire with moss / a pile of broken stone slabs |
| `mountain_1`, `mountain_2` | a tall snow-capped mountain peak, chunky low-poly, fills the whole frame width — рисуется не декором, а рельефом клетки гор, как холм (§4а) |
| `marsh_1`, `marsh_2` | a clump of cattails and reeds / a dead twisted tree stump in water |
| `floodplain_1` | a small clump of reeds with a willow shrub |
| `riverbank_1` | a cluster of reeds and smooth river stones |
| `meadow_1` | a small flowering bush with pink and white blossoms |
| `field_1` | a small haystack / a cluster of tall wild wheat |
| `coast_1` | a piece of driftwood with a few seashells |
| `sea_1` | a small rocky islet with a seagull |

## 4а. Холмы и горы — `hills/<terrain>_<n>.png` (4) и `decor/mountain_<n>.png`

Как в Civilization: холм — это сама клетка, земля плавно поднимается. Картинка пологого холма шире
клетки (склоны уходят к соседям), от неё — только форма и свет, а цвет и рисунок — от текстуры клетки
(режим «color»; у предгорья — наполовину, оно остаётся каменистым). Рисуется после всех клеток и до
объектов; всё на клетке стоит на рельефе — постройка на вершине. Вариант — по координатам клетки. Картинка 2:1, вписана в 512×512 по низу. Промпт: СТИЛЬ + сюжет + «…base flares
out softly into flat ground with no cliff, no soil edge, no tile» + ОБЪЕКТ.

| Файл | Сюжет (en) |
|---|---|
| `hill_1` | a broad gentle rolling hill: a wide, low, rounded mound covered with dry yellow-green grass, a few small stones and grass tufts, about 2.5 times wider than tall |
| `hill_2` | the same gentle hill, double-crested with two soft rounded tops of different height and a small patch of yellow wildflowers |
| `foothill_1` | a broad rocky foothill: a wide rounded mound of grey stone slabs and gravel with tufts of hardy green grass, about twice as wide as tall |
| `foothill_2` | the same rocky foothill with a few larger stone outcrops on one side and more grass on the other |

## 5. Значки ресурсов — `resources/<key>.png` (12)

Стоят у переднего края клетки, где ресурс можно добыть (ландшафт из `GATHERABLES`). Запас в
`territory_reserves` хранится на всю территорию, поэтому уровень у всех её клеток общий.
Под значком кодом рисуется тёмная плашка с тремя делениями: много — 3 зелёных, средне — 2 жёлтых,
мало — 1 красное; «истощено» — красный крестик, «не сезон» — серая плашка и бледный значок. Промпт: СТИЛЬ + сюжет + ЗНАЧОК.

| key | Ресурс | Где | Сюжет (en) |
|---|---|---|---|
| `berries` | Ягоды | луг | a small sprig of bright red and blue wild berries with leaves |
| `herbs` | Травы | луг, пойма | a tied bundle of fresh green healing herbs |
| `wild_grain` | Дикие злаки | поле | three golden wild grain ears tied together |
| `flax` | Лён | поле | a bundle of flax stalks with small blue flowers |
| `mushrooms` | Грибы | роща | two brown forest mushrooms with a red-capped one |
| `reed` | Тростник | пойма, берег | a bundle of tall green-brown reeds with cattail heads |
| `clay` | Глина | пойма, берег | a wet lump of orange-brown clay with finger marks |
| `wood` | Древесина | роща | two chopped logs stacked with visible tree rings |
| `fish` | Рыба | берег, побережье | a silver river fish, slightly curved, glossy |
| `stone` | Камень | холм, предгорье | a rough grey stone block, chipped edges |
| `tin_ore` | Оловянная руда | холм, предгорье | a grey rock chunk with pale silvery tin veins |
| `copper_ore` | Медная руда | холм, предгорье | a dark rock chunk with bright orange-green copper veins |

## 6. Монстры — `monsters/<key>.png`

Промпт: СТИЛЬ + сюжет + ОБЪЕКТ. Все монстры **милые, но опасные на вид**: мир про слаймов, без
жести и крови.

### Монстры охоты (6)
На клетке, где идёт охота (`combat.monstersAt`), рисуется маленькая фигурка обычного вида (если
видов несколько, вид выбирается по координатам клетки) и, если здесь водится редкий (`rarity`,
монетный голем), — ещё и он. Код выделяет монстров, чтобы они не сливались с землёй и постройками
(`MONSTER_LOOK`): контур по силуэту и пятно с кольцом под ногами. У обычных контур тёмно-красный,
у босса — красное свечение, у редкого — золотое. Если у территории есть запас дичи
(`territory_reserves`, `game`), под монстром — та же плашка запаса, что у ресурсов. В PNG контур
рисовать не нужно. На территории, где проснулся вожак стаи (дичь выбита), монстров охоты нет — там
стоит только вожак. Постройки, стройки и руины код так же обводит тёмно-коричневым контуром с
мягкой тенью-ореолом — они не сливаются с полем и соломой.

| key | Монстр | Где | Сюжет (en) |
|---|---|---|---|
| `slug_beetle` | Жук-слизнеед | луг, поле | a round shiny green-bronze beetle with a slimy trail and small mandibles |
| `biter_hare` | Заяц-кусака | луг, поле | a grumpy brown hare with oversized front teeth, ears back, ready to bite |
| `marsh_toad` | Болотная жаба | болото, пойма | a fat warty olive-green toad with puffed cheeks, about to spit |
| `stone_crab` | Каменный краб | холм, побережье | a crab whose shell is a grey mossy boulder, big stone claws raised |
| `steppe_wolf` | Степной волк | луг (восток) | a lean grey-tan steppe wolf, low stance, yellow eyes |
| `coin_golem` | Монетный голем | холм, предгорье | a small golem made of stacked tin, copper and bronze coins, glinting |

**Новые звери** (пожелание игроков M1). Сгенерированы 2026-12-25 в ChatGPT
через Claude in Chrome одним чатом; образцы стиля — `slug_beetle` и `pack_leader`. Осу ChatGPT отдал на чёрном фоне:
фон вырезан, тень дорисована:

| key | Монстр | Где | Сюжет (en) |
|---|---|---|---|
| `meadow_wasp` | Луговая оса | луг | a plump fuzzy amber-and-brown striped wasp with big angry eyes, small mandibles, short translucent wings raised, striped abdomen curled under the body with an oversized curved stinger at its tip, hovering just above the ground |
| `field_mouse` | Полевая мышь | поле | a stocky sandy-brown field mouse reared up on hind legs, huge round ears, sharp front teeth, gripping a wheat ear like a spear |
| `soot_imp` | Копотник | загрязнение возле плавильни (GDD §3.9.9) | a small round imp made of billowing dark soot and smoke, glowing orange ember eyes and a wide mischievous toothy grin, stubby clawed arms, little curled smoke horns, a few glowing embers in its body |
| `mudling` | Грязевик | загрязнение возле гончарной (GDD §3.9.9) | a squat blob-like creature of wet brown mud, dripping sides, two pale pebble eyes under a heavy angry mud brow, a wide gap-toothed mouth, thick stubby mud arms, a broken terracotta pot stuck on its head like a helmet, a few grass blades and pebbles in its body |
| `disfigured_flaxling` | Обезображенный льняник | загрязнение возле ткацкой (GDD §3.9.9) | a small hunched creature made of tangled torn flax stalks and frayed linen threads, lopsided body bound with crooked knots, one big glowing pale-green eye and one tiny one, a crooked stitched mouth, long uneven stringy arms, a few wilted blue flax flowers sprouting from its head, a broken wooden weaving shuttle stuck in its side |
| `bitter_reedling` | Горький тростинщик | загрязнение возле сахароварни (GDD §3.9.9) | a small grumpy creature made of a bundle of burnt brown-green reed stalks tied with a cord, dripping dark sticky molasses, a sour scrunched-up face with squinting yellow eyes and puckered lips, cattail tufts as messy hair, thin jointed reed arms, a cracked sugar lump stuck to its shoulder |
| `rancid_brothling` | Прогорклый похлёбыш | загрязнение возле трактира (GDD §3.9.9) | a squat grumpy creature of thick murky green-brown spoiled soup spilling out of a cracked clay cooking pot that it wears as a body, a dented pot lid held as a shield, a ladle in the other blobby hand, bulging mismatched yellow eyes, bubbles, a bay leaf, a boiled carrot and a fish bone sticking out, two tiny flies |
| `thief_crow` | Ворона-воровка | загрязнение возле монетного двора (GDD §3.9.9) | a plump glossy blue-black thief crow with a sly squinting amber eye and ruffled head feathers, a tiny ragged burglar mask across its eyes, wings half-spread, clutching a shiny copper coin in its big beak, a small bulging cloth sack of copper coins gripped in one foot |
| `rogue_weed` | Злой сорняк | округа фермы (GDD §3.9.11) | an angry walking weed plant with a thick thorny green stem body, jagged leaf arms like claws, a purple thistle flower as a mohawk, furious yellow eyes, a toothy leafy mouth, root legs |
| `feral_sheep` | Одичавшая овца | округа пастбища с овцами | a shaggy overgrown sheep with a huge dirty cream tangled fleece full of twigs and burrs, a dark angry face with glaring amber eyes, stomping hooves |
| `feral_cow` | Одичавшая корова | округа пастбища с коровами | a stocky wild cow with a brown and cream shaggy coat, chipped horns, steam puffing from the nostrils, a frayed rope with a dented bell on the neck, furious amber eyes, head lowered to charge |
| `feral_pig` | Одичавшая свинья | округа пастбища со свиньями | a bristly pink-brown wild farm pig smeared with mud, one torn ear, small tusks, a curly tail, furious amber eyes, charging pose |
| `feral_rooster` | Одичавший петух | округа курятника | a scruffy fighting rooster with a big red crooked comb, rust and dark teal feathers, raised ruffled tail, sharp spurs, wings spread, furious amber eyes, open beak |

### Самоиграйка (1)
Безобидный «монстр» для занятий Задиры и Менестреля (GDD §3.5.7): на охоте не встречается
(`where.terrains` пуст), на карте окрестности не появляется — картинка для боя и экранов.

| key | Монстр | Где | Сюжет (en) |
|---|---|---|---|
| `stump` | Пень | — (самоиграйка) | a funny old tree stump with two big round googly eyes and a few mushrooms on top, small root-legs planted wide in a brave «fighting stance», a tiny twig arm raised like a fist, bark texture, harmless and silly |

### Рейд-боссы (5 + 5 молодых)
Босс живёт на территории (`raid_bosses`), а не на клетке. На картинке он стоит на **постоянной**
клетке территории, не зависящей от слайма (`mapScene.bossCell`): середина территории, если там
добывается его ресурс, иначе первая такая клетка по (q, r); страж руин — первая по (q, r) клетка
руин. Клетка вне острова — босса на этой картинке нет. Над боссом код рисует полоску общего
здоровья. Боссы в 2 раза крупнее монстров. Молодые боссы стартовой зоны (`*_young`) — отдельные
файлы; если файла нет, берётся взрослый спрайт в масштабе 0.7.

| key | Босс | За какие ресурсы | Сюжет (en) |
|---|---|---|---|
| `thorn_giant` | Чертополох-великан | травы | a towering humanoid made of thistle stalks and thorny vines, purple thistle crown |
| `thorn_giant_young` | Молодой чертополох | — | a small knee-high thistle sprout creature with a single purple flower head, angry face |
| `clay_golem` | Глиняный голем | глина | a hulking golem of wet orange clay with stones embedded, dripping |
| `clay_golem_young` | Глиняный големчик | — | a small chubby clay golem, lumpy, with pebble eyes |
| `old_oak` | Старый Дуб | древесина | an ancient walking oak tree with a stern bark face, root legs, mossy beard |
| `old_oak_young` | Дубовый пень | — | a grumpy oak stump creature with a few sprouting leaves and root feet |
| `river_pike` | Речная Щука | рыба | a huge pike fish leaping out of a water splash, toothy grin, green-gold scales |
| `river_pike_young` | Щурёнок | — | a small cheeky pike fish jumping out of a little splash |
| `ore_golem` | Рудный голем | олово, медь | a massive golem of dark rock with glowing copper and tin ore veins |
| `ore_golem_young` | Рудный голёмчик | — | a small squat rock golem with a few shiny ore crystals on its back |
| `pack_leader` | Вожак стаи | дичь | a pack leader raid boss: a huge grizzled alpha wolf with a thick grey-brown mane, an old scar over one eye, glowing amber eyes, standing proud and bracing to charge |
| `pack_leader_young` | Молодой вожак | — | a young pack leader mini-boss: a scrappy young wolf with a small fluffy grey mane, cocky stance, bright amber eyes, smaller and less scarred |

**Боссы выбитой дичи** (2026-12-25, тем же чатом; M2, GDD §3.6.1). Молодые (`*_young`) — отдельные рисунки
(2026-12-26, ниже): сайт берёт картинку по ключу босса:

| key | Босс | Чья | Сюжет (en) |
|---|---|---|---|
| `beetle_queen` | Матка жуков | жуки, осы | a massive beetle queen, dark violet and bronze shell, tall crown-like horns, huge serrated mandibles, swollen glowing amber abdomen |
| `toad_queen` | Царица жаб | жабы | an enormous swamp toad queen, dark teal warty skin, crown of water lilies and reeds, bulging glowing yellow throat |
| `giant_crab` | Краб-великан | крабы, монетные големы | a colossal crab carrying a craggy mountain peak as a shell, one claw far larger than the other, glowing blue eyes |

**Босс у каждого ресурса** (2026-12-26, ChatGPT, эталон стиля — готовые боссы; GDD §3.6.1). Молодые — отдельные рисунки ниже:

| key | Босс | Ресурс | Сюжет (en) |
|---|---|---|---|
| `jam_giant` | Варенье-великан | ягоды | a towering wobbly giant of glossy dark-red berry jam, whole blueberries and raspberries inside, a broken glass jar rim as a crown, sulky face |
| `grain_colossus` | Колосс | дикое зерно | a colossal humanoid woven of golden wheat sheaves, one enormous ear of wheat as its head, straw fists, stern glowing eyes |
| `linen_mummy` | Льняная мумия | лён | a big clumsy mummy wrapped in loose cream linen bandages, little blue flax flowers sprouting between them, one glowing blue eye |
| `amanita_baron` | Мухомор-барон | грибы | a pompous fly agaric mushroom baron, huge red white-spotted cap, monocle, curled moustache, leaf cape, tiny mushroom cane |
| `reed_lurker` | Камышовый водяной | тростник | a hunched swamp water spirit of green reeds and brown cattails, long dripping reed beard, glowing yellow eyes |
| `grumpy_boulder` | Валун-ворчун | камень | an enormous grumpy grey boulder with a frowning face, mossy eyebrows, short stone legs and huge stone fists |

**Молодые версии** (2026-12-26, ChatGPT, эталон — взрослые; детские пропорции: большая голова и глаза, «пытается напугать»):

| key | Босс | Сюжет (en) |
|---|---|---|
| `jam_giant_young` | Вареньице | a wobbly blob of red berry jam in a little tipped glass jar worn like a diaper, one raspberry on the head, pouting |
| `grain_colossus_young` | Колосок | a tiny round bundle of golden straw with one sprouting ear of wheat on its head, stubby straw arms raised |
| `linen_mummy_young` | Льняная мумийка | a toddler mummy tripping over its own trailing bandage, one big glowing blue eye, a blue flax flower |
| `amanita_baron_young` | Мухомор-баронет | a button-stage fly agaric with a cap too big for it, an oversized golden monocle, a leaf cape |
| `reed_lurker_young` | Камышовый водяничок | a small round tuft of green reeds with one cattail, big yellow eyes, tiny webbed hands, a water lily |
| `grumpy_boulder_young` | Камушек-ворчушка | a small round grey pebble creature with a big pout, mossy eyebrows, a tiny sprout on top |
| `beetle_queen_young` | Молодая матка жуков | a plump violet and bronze beetle grub-princess, crown of stubby horns, softly amber belly |
| `toad_queen_young` | Жабья царевна | a small round teal toadlet with a water lily and reed tiara, puffed yellow throat, spoiled haughty look |
| `giant_crab_young` | Молодой краб-великан | a tiny crab carrying a pointed rock like a toy mountain, one claw comically too big, big blue eyes |

### Страж руин (1)
| key | Монстр | Где | Сюжет (en) |
|---|---|---|---|
| `ruin_guardian` | Страж руин | на клетке руин (данж) | a hulking moss-covered stone sentinel assembled from broken masonry, glowing green eyes, holding a cracked door as a shield |

## 7. Постройки — `buildings/<key>.png`

Рисуется на своей клетке (`buildings.q, r`). Промпт: СТИЛЬ + сюжет + ОБЪЕКТ. Все постройки —
деревня слаймов: округлые формы, мягкие крыши, немного зелёной слизи в декоре.

| key | Постройка | Сюжет (en) |
|---|---|---|
| `manor` | Усадьба | a cozy fortified manor house of stone and timber with a small tower and a banner |
| `castle` | Замок (GDD §3.9.3a) | a proud count's castle of warm beige stone and timber with red shingled roofs: a tall central keep with an arched wooden double gate, two round corner towers with conical roofs, a crenellated curtain wall, green banners with a slime face and a small golden crown, drips of green slime on the battlements, warm windows, small bushes |
| `citadel` | Цитадель (GDD §3.9.3a) | a duke's mighty citadel of grey-beige stone in two tiers: thick bastion walls with copper-plated battlements, a heavy gatehouse with a raised copper portcullis, a broad square donjon and four squat round towers with dark teal-green copper roofs, long green banners with a slime face and a crown, thick drips of slime, two braziers at the gate; heavier than a castle |
| `royal_palace` | Королевский дворец (GDD §3.9.3a) | a king's royal palace: cream stone walls, a central hall with a big translucent green slime-shaped dome wearing a golden crown, slender side towers with royal purple roofs and golden spires, glazed ceramic tiles, a wide staircase to a golden door, stained-glass windows, purple and green banners, trimmed bushes and a tiny fountain |
| `house_home` | Дом рода | a round cottage with a thatched roof, round door and a little garden |
| `hut` | Шалаш | a small humble hut shelter made of bundled dry grass and reeds, a rounded sheaf-like thatched lean-to with a low open entrance, big enough for two small slimes, with a small woven basket cache beside it |
| `storage` | Склад рода | a sturdy timber barn-warehouse with crates and barrels by the door |
| `mint` | Монетный двор | a small stone workshop with a chimney and a big coin sign, stacks of coins |
| `tavern` | Таверна | a warm two-storey timber tavern with a hanging mug sign and lit windows |
| `smithy` | Кузница | an open-front stone smithy with an anvil, glowing forge and chimney smoke |
| `tannery` | Кожевня | a timber shed with hides stretched on wooden frames and a vat |
| `weaving` | Ткацкая | a small cottage workshop with a loom visible and skeins of flax yarn |
| `farm` | Ферма | a small farmhouse with tilled crop rows and a wooden fence |
| `pasture` | Пастбище | a round fenced green paddock with a wooden gate, an open livestock barn with a green shingled roof, a water trough, hay bales, a milk can; no animals |
| `coop` | Курятник | a small raised wooden henhouse on short stilts with a little ramp, a red shingled roof, round doorway, nest boxes with straw and white eggs, a small wicker fence and a grain bowl; no birds |
| `market` | Рынок | a cluster of colourful canvas market stalls with goods |
| `quest_board` | Доска объявлений | a wooden notice board with a little roof and pinned paper notes |
| `library` | Библиотека | a small stone library with arched windows, a book emblem and a dome |
| `town_hall` | Ратуша (посёлок) | a modest timber village hall with a bell on the roof |
| `town_hall_town` | Ратуша (городок) | a two-storey stone-and-timber town hall with a clock tower |
| `town_hall_city` | Ратуша (город) | a grand stone city hall with columns, a tall clock tower and flags |
| `town_hall_capital` | Ратуша (столица) | a majestic palace-like capitol with a golden dome and banners |
| `forestry` | Лесничество | a small log forester's lodge at the edge of a grove with a chopping block, a stack of split logs and an axe |
| `quarry` | Каменоломня | a small open stone quarry cut into a hillside with a wooden crane, a cart and stacks of cut stone blocks |
| `copper_mine` | Медный рудник | a timber-framed mine entrance in a rocky hill with a lantern, mine cart on rails and chunks of green-orange copper ore |
| `clay_pit` | Глиняный карьер | a shallow reddish clay pit with wooden steps, a shovel, buckets and a few drying clay bricks |
| `reed_bed` | Тростниковая заводь | a little wooden boardwalk over a reedy pond with bundles of cut reeds drying on a rack |
| `fishing_hut` | Рыбацкая хижина | a small wooden fishing hut on stilts by the water with nets hanging to dry, a rod and a basket of fish |
| `mushroom_glade` | Грибная поляна | a cosy glade with mossy stumps, a little fence, a tiny shed and clusters of brown and red mushrooms |
| `berry_patch` | Ягодник | a fenced patch of berry bushes heavy with red and blue berries, a small shelter and full woven baskets |
| `herb_garden` | Травяной сад | neat raised herb beds with labels, a small potting shed and bundles of herbs drying under its eaves |
| `flax_plot` | Льняная делянка | a small plot of blue-flowered flax in rows with a wattle fence and sheaves of flax drying on a frame |
| `stubble` | Жнивьё | a small field of golden wild grain partly harvested, sheaves stacked in a stook, a scarecrow and a sickle |
| `hunting_lodge` | Охотничий домик | a small timber hunting lodge with wooden antlers over the door, a lookout ladder and a drying rack with hides |
| `smelter` | Плавильня (GDD §3.9.9) | a small copper smelter: a stout round stone-and-clay furnace with a glowing orange mouth and a tall sooty chimney puffing a small dark smoke cloud, an open timber shed roof beside it, a heap of green-orange copper ore, a stack of split logs and a neat pile of shiny copper ingots; scorched bare ground |
| `potter_workshop` | Гончарная (GDD §3.9.9) | a small potter's workshop: a cosy clay-plastered hut with a wide thatched roof and an open front, a big potter's wheel with a half-made pot, a low beehive-shaped clay kiln, shelves with terracotta and blue-glazed pots, a heap of wet clay, a small stack of split logs, muddy puddles |
| `sugar_house` | Сахароварня (GDD §3.9.9) | a cosy open-front sugar boiling house with a wide reed-thatched roof and a brick chimney with sweet steam, a big copper cauldron of bubbling golden syrup over a stone hearth, a little green slime in a cook's cap stirring it with a paddle, bundles of cut reeds, split logs, clay cone moulds and white sugar loaves on a shelf |
| `eatery` | Трактир (GDD §3.9.9) | a cosy open-front slime eatery with a warm red-brown shingled roof and a stone chimney with steam, a brick oven with glowing fire and a loaf inside, a wooden counter with a pot of soup, a pie, clay jugs of red berry juice and foamy clay mugs of beer, a little green slime in an apron holding a ladle, one small round table with stools, a hanging blank wooden sign shaped like a pot |

Добывающие постройки (GDD §3.9.4) и их стройки сгенерированы 2026-12-14 в ChatGPT по этим промптам; в начало
промпта добавлено «Generate an image with a real transparent background (PNG alpha, not a drawn checkerboard)» —
без этого ChatGPT иногда отдаёт чёрный или нарисованный шахматный фон. Ответ 1254×1254 → LANCZOS до 512×512.

Размер ратуши — из её `state.level` (1–4, `settlementService.levelOf`): картинка своя на каждый
размер, и сама ратуша крупнее — `OBJECT_SIZE.building × TOWN_HALL_SCALE` (1 / 1,12 / 1,24 / 1,36).

**Клетка ратуши — город** (GDD §3.9.4): на ней нет монстров охоты, значков ресурсов и декора.
**Кварталы** (`buildings.quarter_of` = id ратуши, §3.9.6) — те же картинки построек, но мелкими
домиками (`OBJECT_SIZE.quarter`) по бокам и спереди ратуши; основная постройка клетки — ратуша,
в центре. **Шалаш** клетку не занимает: один — в центре, рядом с другой постройкой — сбоку и меньше
(`OBJECT_SIZE.hutBeside`). Стройка улучшения (`upgrade_of`) отдельно не рисуется.

### Состояния построек (`buildings.status`)
| Файл | Когда | Сюжет (en) |
|---|---|---|
| `_site.png` | `site` (стройка) — запасной, если нет `site/<key>.png` | a construction site: wooden scaffolding, a half-built timber frame, a pile of planks and stones |
| `_neglected.png` (наложение) | `neglected` (запустение) | overlay only: creeping vines, cobwebs and a few loose boards, transparent everywhere else, same 512×512 framing as buildings |
| `_ruins.png` | `abandoned` (данж) — запасной, если нет `ruins/<key>.png` | crumbling overgrown stone ruins of a building, broken walls, moss and ivy |

`ruined` и `cancelled` не рисуются.

### Руины — `buildings/ruins/<key>.png` (38)

Заброшенная постройка (`abandoned`, данж §3.9.5) рисуется руинами **своего** здания: у каждого вида из
`BUILDINGS` своя картинка, у ратуши — по размеру (`town_hall`, `town_hall_town/city/capital`). Нет файла —
общие `_ruins.png`. Делаются в ChatGPT **по образцу самого здания**: прикрепить `buildings/<key>.png` и
промпт «Generate an image with a real transparent background (PNG alpha, not a drawn checkerboard). Using the
attached picture as the reference, draw an abandoned, ruined version of exactly this building: same building
and layout, same style, camera angle, framing and scale. Long abandoned: roof partly collapsed with holes,
broken walls and empty dark windows, fallen boards and cracked stones, faded colours, overgrown with moss,
ivy and weeds; no slimes, no lit lamps, no smoke.» + ОБЪЕКТ (для рынка, доски, шалаша, добывающих — свои
детали разрухи). Сплошной чёрный или белый фон, если ChatGPT его всё же отдал, вырезается заливкой от краёв
по цвету углов (с мягким краем).

### Стройки — `buildings/site/<key>.png` (28)

У каждой постройки свой недострой: узнаваемый каркас здания, леса и кучи материалов из его
стоимости. Улучшения ратуши (`town_hall_town/city/capital`) строятся на клетке готовой ратуши —
отдельной картинки нет. Нет файла — рисуются общие леса `_site.png`. Промпт: СТИЛЬ + «Buildings
belong to a village of cute slimes…» + сюжет + ОБЪЕКТ.

| key | Сюжет (en) |
|---|---|
| `manor` | a fortified manor house under construction: half-built stone and timber walls with a small round tower frame, wooden scaffolding, piles of logs, stone blocks and clay bricks |
| `house_home` | a round thatched cottage under construction: round stone base and timber frame, half-laid thatch roof, small scaffolding, piles of logs, stones and reed bundles |
| `storage` | a timber barn-warehouse under construction: timber frame with half-boarded walls and an open roof frame, scaffolding, a few crates, piles of logs and stone blocks |
| `mint` | a small stone mint workshop under construction: half-built stone walls and an unfinished chimney, a big round coin emblem leaning against the wall, piles of stones, clay bricks and copper ore chunks |
| `tavern` | a two-storey timber tavern under construction: timber frame with a half-built upper floor and no roof yet, a hanging mug sign leaning against it, scaffolding, piles of logs, stones and reed bundles |
| `smithy` | an open-front stone smithy under construction: half-built stone walls and an unfinished chimney, an anvil already in place, piles of stone blocks, logs and copper ore chunks |
| `tannery` | a timber tannery shed under construction: bare timber frame without roof, empty wooden drying frames, a wooden vat, piles of logs, stones and folded animal hides |
| `weaving` | a small weaving workshop cottage under construction: timber frame with half-built walls, an unfinished wooden loom inside, piles of logs, reed bundles and flax bundles |
| `farm` | a small farmhouse under construction: timber frame with half-built walls, freshly dug crop rows not yet planted, a few fence posts, piles of logs, stones and clay |
| `pasture` | the pasture barn as a bare timber frame with a few green shingles laid, scaffolding with a ladder, half of the fence posts standing, piles of logs, stones and reed bundles |
| `coop` | the chicken coop as an unfinished timber frame on stilts with a few red shingles laid, scaffolding, empty nest boxes on the ground, piles of planks, clay bricks and reed bundles |
| `market` | a cluster of market stalls under construction: three bare wooden stall frames without canvas, rolled colourful canvas lying on the ground, piles of logs, stones and empty clay pots |
| `quest_board` | a wooden notice board under construction: two wooden posts with a half-built shingled little roof, the blank board leaning against a post, a small pile of planks and a few stones |
| `library` | a small stone library under construction: half-built stone walls with empty arched window frames, a dome frame of bare wooden ribs, scaffolding, piles of logs, stone blocks and rolls of linen cloth |
| `town_hall` | a modest timber village hall under construction: timber frame with an unfinished bell turret without the bell, scaffolding, piles of logs, stone blocks and a small open chest of copper coins |
| `smelter` | a small copper smelter under construction: a half-built round stone-and-clay furnace without a chimney, wooden scaffolding, a bare timber shed frame, piles of stone blocks, clay bricks and logs |
| `potter_workshop` | a small potter's workshop under construction: half-plastered walls over a bare timber frame, only the first bundles of thatch on the roof, an unfinished kiln, a potter's wheel without a pot, piles of clay, logs and stones |
| `sugar_house` | the same sugar boiling house under construction: bare timber frame, half-built stone hearth without fire, an empty copper cauldron on the ground, only the first bundles of thatch on the roof, scaffolding, piles of clay, logs, stones and reeds |
| `eatery` | the same eatery under construction: bare timber frame, only a few shingles on the roof, half-built brick oven without fire, unfinished counter, scaffolding, piles of logs, stones and clay |
| `hut` | a small grass hut under construction: a dome frame of bent sticks with only a few bundles of dry grass tied on, loose piles of cut grass and green herbs nearby, an empty woven basket |
| `forestry` | a small log forester's lodge at the edge of a grove under construction: bare timber frame, scaffolding, piles of logs and stones |
| `quarry` | a small open stone quarry cut into a hillside under construction: bare timber frame, scaffolding, piles of logs and stones |
| `copper_mine` | a timber-framed mine entrance in a rocky hill under construction: bare timber frame, scaffolding, piles of logs and stones |
| `clay_pit` | a shallow reddish clay pit under construction: bare timber frame, scaffolding, piles of logs and stones |
| `reed_bed` | a little wooden boardwalk over a reedy pond under construction: bare timber frame, scaffolding, piles of logs and stones |
| `fishing_hut` | a small wooden fishing hut on stilts by the water under construction: bare timber frame, scaffolding, piles of logs and stones |
| `mushroom_glade` | a cosy glade under construction: bare timber frame, scaffolding, piles of logs and stones |
| `berry_patch` | a fenced patch of berry bushes heavy under construction: bare timber frame, scaffolding, piles of logs and stones |
| `herb_garden` | neat raised herb beds under construction: bare timber frame, scaffolding, piles of logs and stones |
| `flax_plot` | a small plot of blue-flowered flax in rows under construction: bare timber frame, scaffolding, piles of logs and stones |
| `stubble` | a small field of golden wild grain partly harvested, sheaves stacked in a stook, a scarecrow and a sickle under construction: bare timber frame, scaffolding, piles of logs and stones |
| `hunting_lodge` | a small timber hunting lodge under construction: bare timber frame, scaffolding, piles of logs and stones |

## 8. Слаймы — `slimes/<key>.png`

Промпт: СТИЛЬ + сюжет + ОБЪЕКТ.

| key | Что | Сюжет (en) |
|---|---|---|
| `own_<характер>`, `ally`, `stranger`, `enemy` | свои по характеру; своя страна и союзники; посторонние; враги (GDD §15.5) | не генерируются: их собирает `node scripts/build-slime-sprites.js` перекраской портретов сайта, `self` и `other` |
| `self` | исходник для `ally` | a cute glossy translucent mint-green slime blob with big friendly eyes and a highlight, happy |
| `house` | запасная картинка своего слайма | the same cute slime blob, soft blue color |
| `other` | исходник для `stranger` и `enemy` | the same cute slime blob, warm orange color |
| `_outlaw.png` (наложение) | метка «преступник» | overlay only: a small red bandit mask over the eyes of a slime, transparent elsewhere, same framing |

Под своим слаймом код рисует светящееся кольцо. Если чужих на клетке больше трёх, видны три
фигурки и плашка «+N».

## 8а. Сезон и погода — `seasons/`, `weather/` (7)

Сезон перекрашивает зелень ландшафта и декора кодом (`SEASON_LOOK` в `src/constants/map-render.js`:
весна — сочнее, лето — теплее, осень — рыжая, зима — тусклая оливково-бурая; вода и постройки не
меняются) и кладёт слой поверх клеток. **Зима в Междуречье — дожди и грязь, а не снег** (GDD §3.11).
Погода — эффекты поверх всего кадра кодом: ясно — лучи солнца, дождь — струи и круги на воде,
гроза — ливень, тучи и молния, туман — дымка, гуще к краям, жара — блик и тёплый тон,
заморозок — иней на клетках и в углах листа. Плашка «Весна, день 2 / Дождь до 16:00» со
значками, нарисованными кодом, — вверху листа; тексты — `map.climate_season`, `map.climate_weather`.

Слои клеток — бесшовные текстуры сверху (как `terrain/`), 512×512; облака — 768×768, вписаны по низу.

| Файл | Когда | Сюжет (en) |
|---|---|---|
| `seasons/petals.png` | весна: луг, поле, роща, пойма, берег, холм | scattered small spring wildflowers and pink-white blossom petals, top-down, ~15% coverage, transparent elsewhere, seamless |
| `seasons/flood.png` | весна: пойма в разливе (`SEASON_EFFECTS.spring.flooded`) | shallow floodwater, top-down, submerged grass tips and reeds poking out, seamless, opaque |
| `seasons/leaves.png` | осень: луг, поле, роща, берег, холм, предгорье | scattered fallen autumn leaves, top-down, ~25% coverage, transparent elsewhere, seamless |
| `seasons/mud.png` | зима: вся суша, кроме гор | winter rain mud patches and grey puddles, top-down, ~30% coverage, transparent elsewhere, seamless |
| `weather/frost.png` | погода «заморозок»: суша (слабо, ×0.2) | patchy fresh snow cover / rime, top-down, transparent elsewhere, seamless |
| `weather/fog.png` | погода «туман» | a single soft wispy bank of white fog, wide and low, transparent elsewhere |
| `weather/cloud.png` | погода «гроза» | a single dark grey-blue storm cloud, chunky cumulonimbus, transparent elsewhere |

Картинка перерисовывается при смене погоды (сезон и погода — в подписи сцены для кеша `file_id`).

## 8б. Реквизит летописи — `src/images/feed/` (26)

Сцены летописи (GDD §8.2.3) собирает `src/services/feedScenes.js` из слаймов, построек, зверей и значков сайта; этих
вещей там не было. Два листа 4×3 одним чатом, образец стиля — значки сайта; вырезаны по непрозрачному, до 384 px.
Промпт листа: «a sprite sheet of 12 separate game item icons in exactly the same art style and lighting as the attached
reference…, strict grid of 4 columns and 3 rows, generous equal empty spacing, fully transparent background, no text».

| Файлы | Сюжет (en) |
|---|---|
| `item_stone_axe`, `item_stone_pick`, `item_club`, `item_reed_hat`, `item_hide_armor`, `item_chitin_shoes`, `item_copper_pick`, `item_copper_axe`, `item_copper_sword`, `item_copper_hide_armor`, `item_linen_shirt`, `item_linen_kerchief`, `item_linen_mittens`, `item_linen_cloak` | изделия: stone axe / stone pickaxe / knobbly wooden club / wide hat woven from reeds / leather hide vest / shoes of dark glossy beetle shell / copper pickaxe / copper axe / copper short sword / leather vest with riveted copper plates / cream linen shirt / cream linen headscarf tied with a knot / pair of cream linen mittens with leather cross-stitches / cream linen hooded cloak with a wooden clasp (последние три — отдельный лист 3×1, образец — рубаха) |
| `wreath`, `catapult` | golden laurel wreath; wooden catapult |
| `crown_county`, `crown_duchy`, `crown_kingdom` | simple small golden coronet; richer duke's coronet with leaves and red gems; grand king's crown with red velvet |
| `dove`, `swords`, `flame`, `contract` | white dove with an olive branch; two crossed steel swords; campfire flame only; parchment contract with a red wax seal |
| `bindle`, `empty_purse`, `wanted`, `mask` | cloth bundle on a stick; empty open coin purse with one tiny coin; signpost with a wanted poster of a masked slime; black bandit eye mask |

Новое изделие-снаряжение по рецепту — добавить `item_<ключ>.png` (проверяет тест).

## 9. Подписи и интерфейс — кодом

Названия территорий, полоски здоровья, «+N», кольца и линия пути рисуются **текстом и
фигурами в коде**, без ассетов. Эмодзи на canvas не рисуются (правило Farm-tg). Название
территории ставится над её клеткой, ближайшей к верхнему краю, на светлой плашке, шрифт с
обводкой. Подписи берутся из `name_ru` / `name_en` по языку игрока.
Границы стран на окрестности — кодом (`REALM_BORDER`): полупрозрачная полоса и линия цвета страны
(`biomeMap.realmColor`, как на карте биома) чуть внутри её клетки, поверх клеток и под пунктиром
границ территорий.
Название страны — плашкой за островом (`REALM_LABEL`), со стороны её клеток, не на гексах и подписях.
Координаты каждой клетки острова — «x, y» игрока (`sim/coords.text`, GDD §15.2), как в тексте бота: мелкие белые цифры с тёмной обводкой
у заднего края клетки (`COORDS` в `map-render.js`), поверх объектов, под подписями территорий.

Фон — не картинка, а «бумажная карта» кодом (см. §1, слой 1): за островом видно продолжение мира.
На карте биома кодом же — стартовая зона: зелёная заливка, зелёный пунктир по краю и плашка со
щитом «Стартовая зона — безопасно» над зоной (ассетов нет).
Рамка листа — двойная линия чернилами.
На карте биома кодом же — маршруты АФК рода (`AFK_ROUTE` в `map-render.js`): пунктир цвета слайма и
кружки дел под точками; картинки дел — уже готовые ассеты карты (ресурсы, `monsters/biter_hare`, постройки).

---

## 10. Порядок генерации

1. **Минимум**: `slimes/self`, 12 поверхностей, `sides/earth`, `sides/rock`, `sides/water`. С ними
   карта уже выглядит как карта.
2. Декор: `grove_*`, `mountain_*`, `hill_1`, `marsh_1`.
3. Значки ресурсов (12).
4. Постройки (16) + `_site`, `_ruins`.
5. Монстры охоты (6), боссы (10), `ruin_guardian`.
6. Остальное: `slimes/house`, `slimes/other`, наложения, остальной декор.

Итого ≈ 90 картинок (+7 сезона и погоды, §8а).
