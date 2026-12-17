# Музыка веб-клиента: промты для Suno

> Статус: 📝 черновик. Звук в GDD пока не описан — это каталог треков для веб-клиента v2
> ([web-client-v2.md](../tech/web-client-v2.md)). Бот музыки не играет.

## 1. Звуковая идея

Сайт — изометрическая «настольная диорама» (стиль — [ui-assets.md](ui-assets.md)): тёплое дерево,
пергамент, мягкий свет. Игра про род слаймов в Междуречье — уютная MMO-песочница с юмором летописи,
которая **идёт сама**, пока игрок решает (столпы §1.4). Отсюда правила музыки:

- **Фон, а не событие.** Игрок держит карту открытой долго (сессии 5–30 мин, §1.3) — фон
  спокойный, без ярких мелодий, которые надоедают на десятом круге. Без вокала.
- **Сказочный фолк + немного «слизи».** Основа — акустика средневековой деревни (лютня, флейта,
  арфа, колёсная лира, лёгкая перкуссия). Своя краска — «булькающие», пружинящие звуки: маримба,
  пиццикато, мягкие синт-плюки, легкий бас «боинг». Так музыка узнаётся как наша, а не как
  очередное фэнтези.
- **Мир меняется сам** (§3.11) — главный слой фона меняется **по сезону** (раз в неделю): весна
  половодья, летний зной, осенняя жатва, зимние дожди. Сезон и погода видны в верхней полосе —
  музыка их подтверждает.
- **Бой и война** — короче и плотнее, но всё ещё «мультяшно-средневековые», без эпической
  оркестровой тяжести: бои у нас секундные и смешные (пень, кусачий заяц, болотная жаба).

## 2. Как пользоваться Suno

- Режим **Custom**, переключатель **Instrumental** включён.
- Поле **Style of Music** — английский текст из блока «Style» ниже (Suno лучше понимает стиль
  по-английски). Имена реальных артистов и игр Suno отклоняет — их в промтах нет.
- Поле **Lyrics** — блок «Structure»: теги структуры без слов. Они задают форму и помогают
  сделать трек ровным для петли.
- **Exclude styles** (если есть в версии) — общий список из §2.1.
- На каждый трек — 2–4 генерации, берём лучшую; удачную можно продлить (**Extend**) или
  перегенерировать часть (**Replace section**).
- **Петли.** Suno не делает идеальный бесшовный луп: берём ровный кусок 1:30–3:00 без вступления и
  финала, режем по такту в Audacity/Reaper, на стыке — кроссфейд 1–2 с. Сайт всё равно делает
  кроссфейд между треками (§5).
- **Короткие сигналы (стингеры)** Suno делает плохо: генерируем 30–60 с в нужном стиле и
  вырезаем самое яркое место 2–6 с. Если не выходит — их можно сделать в генераторе звуковых
  эффектов; промты ниже годятся и для него.

### 2.1 Общие части

**В конец каждого Style** (длинные треки):
```
instrumental, no vocals, seamless loopable background music for a cozy browser strategy game, steady tempo, consistent mood, no big drops, no sudden endings, warm mix, soft dynamics
```

**Exclude styles:**
```
vocals, singing, choir lyrics, rap, EDM drop, dubstep, heavy metal, distorted guitar, trap hi-hats, modern pop, cinematic trailer, epic braaam
```

**Structure для фоновых петель** (Lyrics):
```
[Instrumental]
[Intro - short, 4 bars]
[Main Theme]
[Variation]
[Main Theme]
[Bridge - softer]
[Main Theme]
[Outro - fade, same key as intro]
```

## 3. Каталог треков

Ключ — имя файла: `web/public/audio/<группа>/<key>.ogg`.

| # | Группа | key | Где звучит | Длина | Приоритет |
|---|---|---|---|---|---|
| 1 | theme | `main_theme` | Гостевая страница, вход, загрузка | 2–3 мин | P1 |
| 2 | map | `season_spring` | Карта, весна | 2–4 мин петля | P1 |
| 3 | map | `season_summer` | Карта, лето | 2–4 мин петля | P1 |
| 4 | map | `season_autumn` | Карта, осень | 2–4 мин петля | P1 |
| 5 | map | `season_winter` | Карта, зима | 2–4 мин петля | P1 |
| 6 | combat | `skirmish` | Окно ручного боя (монстр, ПК) | 1:30–2 мин петля | P1 |
| 7 | combat | `raid_boss` | Бой с рейд-боссом, страж руин | 2–3 мин петля | P2 |
| 8 | combat | `war_siege` | Война, осада усадьбы | 2–3 мин петля | P3 |
| 9 | mode | `build_mode` | Режим стройки 🏗 | 2–3 мин петля | P2 |
| 10 | mode | `market` | Окно 💰 Торг, рынок, таверна | 2 мин петля | P2 |
| 11 | mode | `realm` | Окно 🏳 Страна: титулы, вассалы, наука | 2 мин петля | P3 |
| 12 | mode | `afk_lullaby` | Окно 🧠 АФК, все слаймы спят | 2–3 мин петля | P2 |
| 13 | mode | `newcomer` | Путь новичка, стартовая зона | 2 мин петля | P2 |
| 14 | region | `region_*` (5) | Слой вместо сезона, если камера в регионе (по желанию) | 2–3 мин | P3 |
| 15 | sting | см. §4 | Короткие сигналы событий | 2–6 с | P1–P2 |

Приоритет: **P1** — минимальный набор для запуска звука (тема, 4 сезона, бой, основные сигналы),
P2 — следующий заход, P3 — когда соответствующие механики станут живыми на сайте.

---

### 1. `main_theme` — главная тема

Узнаваемый мотив игры: 6–8 нот, которые потом можно вплетать в сигналы (рождение слайма,
освоение навыка). Единственный трек, где мелодия на первом плане.

**Style:**
```
whimsical medieval folk main theme, cozy fantasy adventure, playful bouncy melody on wooden flute and plucked lute, pizzicato strings, soft marimba bubbles, gentle frame drum and shaker, warm acoustic bass, hopeful and charming, storybook village feeling, a memorable simple hummable motif, 100 bpm, D major, instrumental, no vocals
```

**Structure:**
```
[Instrumental]
[Intro - music box plays the motif]
[Main Theme - flute and lute, full band joins]
[Verse - marimba and pizzicato, light and bouncy]
[Main Theme - bigger, warm strings]
[Bridge - quiet harp, curious]
[Main Theme - final, joyful]
[Outro - music box motif, soft ending]
```

---

### 2–5. Сезоны на карте

Главный фон. Один лад и темп у всех четырёх (около 80–90 bpm), разная окраска — чтобы при
смене сезона в понедельник переход не резал слух. Яркой мелодии нет: длинные фразы, много воздуха.

#### 2. `season_spring` — весна, половодье

Реки разливаются, нерест, сев на полях. Свежесть, вода, оживание.

**Style:**
```
gentle pastoral medieval folk ambience, spring flood season, flowing harp arpeggios like running water, soft recorder melody, light plucked lute, bubbling marimba droplets, airy strings pad, birdsong-like flute trills, fresh hopeful and calm, slow 84 bpm, G major
```
\+ общая часть §2.1.

#### 3. `season_summer` — лето, зной

Жара, засуха, быстрые дороги, стада уходят в Предгорья. Ленивый тёплый полдень.

**Style:**
```
lazy warm medieval folk ambience, hot summer afternoon over fields, slow strummed lute and acoustic guitar, hurdy-gurdy drone, low wooden flute, soft hand percussion, cicada-like shaker texture, hazy and sun-drenched, relaxed and sleepy, 82 bpm, D mixolydian
```
\+ общая часть §2.1.

#### 4. `season_autumn` — осень, жатва

Пик работы, сбор урожая, сезон караванов и походов. Самый «деловой» и тёплый.

**Style:**
```
warm rustic medieval folk, autumn harvest season, cheerful working rhythm, fiddle and lute interplay, bodhran and frame drum steady pulse, pizzicato strings, bouncy marimba accents, cozy and busy village at harvest time, golden light, light dance feel but not loud, 90 bpm, A minor to C major
```
\+ общая часть §2.1.

#### 5. `season_winter` — зима, дожди

Холод, ливни, туман, грязь на дорогах; сон вне убежища вреднее. Тихо, уютно у огня.

**Style:**
```
quiet melancholic medieval folk ambience, cold rainy winter in a river valley, soft fingerpicked lute, low cello drone, sparse celesta and glockenspiel like rain drops, muffled warm felt piano, distant flute, misty and introspective but cozy like sitting by a hearth, slow 76 bpm, E minor
```
\+ общая часть §2.1.

---

### 6. `skirmish` — стычка

Ручной бой раундами: натиск, плевок, блок, бегство. Противники — кусачий заяц, слизнежук,
болотная жаба, каменный краб, степной волк, монетный голем, а у Задиры — пень. Бой секундный и
комичный: бодро, напряжённо, но с подмигиванием.

**Style:**
```
playful medieval battle music, comedic tension, fast plucked lute ostinato, staccato pizzicato strings, punchy taiko and frame drums, bouncy tuba bass, quick flute runs, rubbery slime-like synth plucks, mischievous and energetic, cartoon fantasy skirmish, 140 bpm, D minor, instrumental, no vocals, loopable, steady intensity
```

**Structure:**
```
[Instrumental]
[Intro - drum hit and lute riff, 2 bars]
[Battle Loop - driving]
[Variation - tuba and pizzicato call and response]
[Battle Loop]
[Short Break - drums only]
[Battle Loop]
```

---

### 7. `raid_boss` — рейд-босс

Рейд-боссы истощённой земли: Терновый великан, Глиняный голем, Старый дуб, Речная щука,
Рудный голем, Вожак стаи; страж руин. Бой на минуты, роду нужно собраться. Тяжелее стычки,
но в той же палитре.

**Style:**
```
heavy folk fantasy boss battle, ancient nature spirit awakens, low brass and deep frame drums, driving cello and double bass ostinato, hurdy-gurdy drone, urgent fiddle melody, tribal percussion, ominous but still storybook, not too dark, sense of a whole clan fighting together, 120 bpm, C minor, instrumental, no vocals, loopable, no ending
```

**Structure:**
```
[Instrumental]
[Intro - low drums and brass swell]
[Boss Theme - heavy]
[Build - fiddle rises]
[Boss Theme - full]
[Breakdown - drums and drone]
[Boss Theme]
```

---

### 8. `war_siege` — война

Серия боёв отрядов за территорию, осада усадьбы, часы на подход подкреплений. Марш, а не
кульминация: звучит долго.

**Style:**
```
medieval war march, feudal siege of a wooden manor, steady snare and field drums, low horns, marching lute and fiddle, pipes and hurdy-gurdy, determined and grim but folk not orchestral epic, toy-army charm, mid tempo 104 bpm, G minor, instrumental, no vocals, loopable
```

---

### 9. `build_mode` — стройка

Режим 🏗: выбор постройки, подсветка клеток, закладка; шалаш, усадьба, добывающие постройки.
Ремесленный ритм — как будто где-то стучат молотки.

**Style:**
```
cheerful medieval craftsman workshop music, building a village, light woodblock and mallet percussion like hammers, plucked lute rhythm, pizzicato bass, whistling flute melody, marimba, steady productive groove, positive and focused, 96 bpm, F major
```
\+ общая часть §2.1.

---

### 10. `market` — торг

Рынок и таверны — всё держат игроки, NPC нет. Шумно, живо, немного плутовато.

**Style:**
```
lively medieval tavern and market music, merchants bargaining, jaunty fiddle and accordion-like hurdy-gurdy, strummed lute, tambourine and hand claps, slightly cheeky and roguish, warm crowded atmosphere but background level, light dance, 108 bpm, A dorian
```
\+ общая часть §2.1.

---

### 11. `realm` — страна

Титулы (рыцарь, барон и выше), вассалы, присяга, союзы, наука страны. Торжественно и
«по-придворному», с иронией.

**Style:**
```
stately medieval court music, small feudal kingdom council chamber, harpsichord-like plucked strings, recorder consort, soft brass fanfare phrases, gentle timpani, noble and slightly pompous with a wink, parchment and wax seals mood, calm 88 bpm, C major
```
\+ общая часть §2.1.

---

### 12. `afk_lullaby` — АФК, сон

Окно 🧠 АФК: слаймы живут сами по поведению, или весь род спит в убежищах. Тихая колыбельная,
под которую можно оставить вкладку открытой.

**Style:**
```
soft fantasy lullaby, sleepy slimes resting in a straw hut at night, music box and celesta melody, warm felt piano, gentle harp, soft low strings pad, very calm and safe, dreamy and cozy, slow 66 bpm, F major
```
\+ общая часть §2.1.

---

### 13. `newcomer` — путь новичка

Стартовая зона с абсолютной защитой: первые шаги — имя, сбор, еда, освоение. Голос слайма-советника.
Самый простой и дружелюбный трек, лёгкая вариация главной темы.

**Style:**
```
gentle tutorial music, first steps of a newborn slime in a safe meadow, simple friendly melody on ukulele-like plucked lute and glockenspiel, soft pizzicato, light shaker, curious and encouraging, innocent and warm, 92 bpm, D major
```
\+ общая часть §2.1.

---

### 14. Регионы (по желанию, P3)

Если захочется, чтобы карта звучала по-разному в разных частях Междуречья, — вариации сезонного
фона по регионам. Тот же темп и лад, что у сезонов, меняется инструментовка. Добавлять к Style
текущего сезона одну строку:

| key | Регион | Добавка к Style |
|---|---|---|
| `region_foothills` | Предгорья (запад, медь, камень) | `add low male hum drone, distant pick and anvil clinks, stone and wind, sturdier and lower register` |
| `region_forest_bank` | Северное поречье (рощи, дерево, рыба) | `add woodland flutes, wooden percussion, rustling leaves texture, river shimmer` |
| `region_fields` | Срединные поля (зерно, лён, стартовая зона) | `add open pastoral feeling, light strummed lute, wide and sunny` |
| `region_steppe_bank` | Южное поречье (степные луга, дичь, шкуры) | `add steppe drone, horse-gallop-like hand drum, overtone flute, wide open plains` |
| `region_delta` | Дельта (болота, пойма, побережье, соль) | `add marshy bubbling synth, low reed pipes, frog-like woodblocks, distant sea waves and gulls feel` |

## 4. Короткие сигналы (стингеры)

Генерировать 30–60 с в этом стиле и вырезать лучший кусок нужной длины. Общая добавка к каждому:
```
short musical sting, one clear gesture, clean ending, instrumental, no vocals
```

| key | Событие | Длина | Style |
|---|---|---|---|
| `slime_born` | Рождение нового слайма | 3–4 с | `magical whimsical arrival jingle, rising harp glissando, bubbly marimba pop, music box plays a bright motif, joyful, D major` |
| `skill_mastered` | Навык освоен — его можно доверить АФК | 3–4 с | `triumphant small fanfare, plucked lute and bright brass, glockenspiel sparkle, proud and cheerful, achievement unlocked feeling` |
| `milestone` | Веха практики навыка | 2–3 с | `short ascending flute and marimba arpeggio, soft sparkle, satisfying level up` |
| `victory` | Победа в бою | 3–5 с | `short comedic victory fanfare, brass and frame drum, bouncy tuba ending, cartoon medieval` |
| `defeat` | Проигрыш / бегство не удалось | 3–4 с | `short sad trombone-like descending phrase on low brass and pizzicato, gentle comedic failure, not tragic` |
| `flee_ok` | Удачное бегство | 2 с | `quick scurrying pizzicato run upwards, playful escape, whistle flourish` |
| `slime_died` | Гибель слайма | 4–5 с | `soft melancholic harp and cello phrase, gentle and short, a little sad but warm, minor key resolving softly` |
| `resurrected` | Воскрешение | 3 с | `gentle magical reverse shimmer, harp rising, warm hopeful chord` |
| `build_started` | Закладка постройки | 2 с | `wooden mallet knocks in rhythm and a short plucked lute chord, start of work` |
| `build_done` | Постройка готова | 4 с | `cheerful village celebration jingle, fiddle and tambourine, warm brass chord, proud and cozy` |
| `season_change` | Сменился сезон (понедельник) | 5–6 с | `gentle transition motif, harp and flute, turning of the seasons, soft bell, calm wonder` |
| `weather_storm` | Пришла гроза | 4 с | `distant timpani rumble and low strings tremolo, brief ominous swell, folk fantasy` |
| `coins` | Выручка рынка, монеты | 1–2 с | `bright coin jingle on glockenspiel and metallic chimes, rewarding` |
| `title_granted` | Новый титул, присяга, союз | 4–5 с | `noble short fanfare, trumpets and timpani roll, regal but playful` |
| `war_declared` | Объявлена война | 4–5 с | `war horn call and heavy drum hits, dramatic folk medieval, short` |
| `notification` | Тост ленты событий | <1 с | `single soft bubbly pluck, friendly UI notification, marimba and soft bell` |
| `tutorial_step` | Шаг пути новичка выполнен | 2 с | `cute ascending glockenspiel triad and soft bubble pop, encouraging` |

## 5. Как это подключать на сайте (для будущей задачи)

Не реализовано — заметки к задаче «звук на сайте»:

- **Слои:** фон (сезон или режим) + боевой трек поверх с приглушением фона + стингеры. Переход
  между фонами — кроссфейд 2–3 с; бой — заменяет фон, по окончании боя фон возвращается.
- **Выбор фона:** окно боя → `skirmish`/`raid_boss`/`war_siege`; режим стройки → `build_mode`;
  открыт Торг / Страна / АФК → свой трек; иначе — сезон из `/api/hud`.
- **Автозапуск:** браузеры запрещают звук до первого клика — музыку включаем после первого
  взаимодействия; на гостевой странице — кнопка «🔊».
- **Настройки** в ⚙️: громкость музыки и звуков отдельно, «выключить всё»; хранить в
  `localStorage`. В режиме для незрячих стингеры полезны, а фон по умолчанию тише.
- **Файлы:** OGG Vorbis ~96–128 кбит/с + MP3 запасным, громкость выровнена (около −16 LUFS для
  фона, стингеры на 2–3 дБ громче), подгрузка лениво — сначала текущий сезон.
- **Права:** треки Suno на платном тарифе можно использовать коммерчески — генерировать на
  аккаунте с подпиской и сохранить ссылки на генерации рядом с файлами.

## 6. Сгенерировано

### Заход 1 — 2026-12-17, черновики P1

Бесплатный аккаунт, модель **v6-mini** (на каждый запуск — 2 полных трека v6-mini и 2 превью v6.1
по 1:00, полные v6.1 — только на Pro). Поле Lyrics пустое (так Suno делает инструментал), Style —
промт трека + общая часть §2.1. ⚠️ Треки бесплатного тарифа **нельзя использовать коммерчески**,
и подписка задним числом права на них не даёт. Поэтому это черновики для выбора звучания:
понравившиеся варианты для релиза перегенерировать на Pro с тем же промтом.

| key | Вариант A (v6-mini) | Вариант B (v6-mini) | Превью v6.1 (1:00) |
|---|---|---|---|
| `main_theme` | [2:55](https://suno.com/song/3f2f0618-fba7-4222-9220-ebcf5b451f48) | [2:58](https://suno.com/song/af81ca83-6ea0-4a0c-93bd-3ae1fbf6511e) | [1](https://suno.com/song/d61c44db-6956-45c1-a288-bf5871a73ee7) · [2](https://suno.com/song/63da0ca7-bff8-4b04-9998-ff1b0866b63c) |
| `season_spring` | [3:10](https://suno.com/song/9a3e5179-45fc-4a2f-93c6-079603c70655) | [3:07](https://suno.com/song/eee9f05e-5aec-44fb-8809-a54328508d62) | [1](https://suno.com/song/6b62f082-d8b5-4f7a-8472-de40b02aba49) · [2](https://suno.com/song/4e1eb957-459d-422f-b36a-c0b7ff9aa401) |
| `season_summer` | [3:08](https://suno.com/song/40b56fa2-1977-4548-a6a4-be966cd4a90c) | [3:10](https://suno.com/song/24ec5ad5-d0f1-4a93-8231-5247e2b54ce8) | [1](https://suno.com/song/b7c8cfe0-2306-4482-ba4a-c54c331df85e) · [2](https://suno.com/song/4029e43d-cc4e-426d-b1e8-f039c0d4a952) |
| `season_autumn` | [2:56](https://suno.com/song/5611311c-607d-4ec6-9030-17d6c192e2d9) | [3:00](https://suno.com/song/2fb953ab-443f-42a6-be68-57e7c710c769) | [1](https://suno.com/song/5aae4a12-e520-4250-8d13-c5847214c086) · [2](https://suno.com/song/4f70821f-0903-4d1c-8398-7db04456849c) |
| `season_winter` | [2:54](https://suno.com/song/3ef94abc-fce8-411d-99b2-cba58af90a04) | [3:02](https://suno.com/song/e429c5f2-add3-4cde-99fb-2dda811bdf19) | [1](https://suno.com/song/e7861cea-bf46-48dd-a136-1845ab581e07) · [2](https://suno.com/song/726ca347-db45-4c71-ac87-3f99abc75fdc) |
| `skirmish` | [2:18](https://suno.com/song/6f5a72ef-a801-4534-bb20-45109d6d8eaf) | [2:34](https://suno.com/song/7939f498-c02f-4adb-bde4-519820c582ee) | — |

Не прослушано (у ассистента нет звука): выбрать вариант на слух, проверить, что нет вокала и
резких концовок.

### Заход 2 — 2026-12-17, черновики остального (только для прослушивания)

Тот же бесплатный аккаунт и v6-mini, только 2 полных трека на запуск. После каждого запуска
бесплатный тариф даёт паузу ≈10 мин, а после 16 запусков за день — ≈9,5 ч.

| key | Вариант A | Вариант B |
|---|---|---|
| `raid_boss` | [3:18](https://suno.com/song/86d92baf-68f5-4c09-af0e-8b03391a8fa5) | [3:10](https://suno.com/song/a4f2442d-8c2b-4543-97b0-00656a2a1360) |
| `war_siege` | [2:00](https://suno.com/song/de047ffc-0866-4074-8791-74c19abea5e3) | [1:53](https://suno.com/song/08461350-7c9f-47c1-b23d-cdebf4846757) |
| `build_mode` | [2:38](https://suno.com/song/2093c5e1-1578-42b2-a582-f43029e643d6) | [2:32](https://suno.com/song/859c3df2-04f5-4cac-ac90-e34a2765e81f) |
| `market` | [2:34](https://suno.com/song/069008bc-c176-443e-afa1-ee8f94ef3567) | [2:42](https://suno.com/song/2603d723-576d-4806-93da-d1565778a459) |
| `realm` | [2:20](https://suno.com/song/274820d7-d427-4e3e-87f4-66fb8540ebf9) | [2:07](https://suno.com/song/666068fe-d7cf-4504-b4c0-16c73dca4fc5) |
| `afk_lullaby` | [3:04](https://suno.com/song/092721f6-2b2f-40b1-95f8-b6e07d83942e) | [2:49](https://suno.com/song/2d45169d-4a3c-4340-97df-69584420ddbf) |
| `newcomer` | [2:14](https://suno.com/song/252c7e6c-981a-46cc-8276-97d919ae9831) | [2:04](https://suno.com/song/dad82ea3-0a91-4710-b18b-e2104b0fb614) |
| `region_foothills` | [2:45](https://suno.com/song/ed81684e-efe0-4843-84e0-b889929bb851) | [3:00](https://suno.com/song/aa40f3e1-99bd-447e-8b1c-f5231f1db8ad) |
| `region_forest_bank` | [3:09](https://suno.com/song/831e16ec-ec95-4fc9-8461-86d3954f766e) | [3:07](https://suno.com/song/9d6e1585-f174-4099-80b8-8c43d3f30107) |
| `region_fields` | [2:44](https://suno.com/song/d972ec17-7448-4915-863a-0a412e87f096) | [2:39](https://suno.com/song/286185a3-504b-4516-bd7c-5561bd7b6cd0) |
| `region_steppe_bank` | [3:02](https://suno.com/song/ad1d3759-9d2d-4f12-abba-1072d496430d) | [3:03](https://suno.com/song/d7a83abf-b47b-4223-b9a1-aca4a1ae07b5) |
| `region_delta` | — не успели, дневной лимит | — |

Регионы сделаны на общей пасторальной основе (не на конкретном сезоне) + добавка из таблицы п. 14 в §3.

**Стингеры — наборами.** Один трек с несколькими короткими сигналами подряд: разметка в Lyrics
(`[Sting 1: …] [Silence] [Sting 2: …]`), потом нарезать. Suno не всегда держит паузы и порядок —
что-то придётся вырезать на слух.

| Набор | Что внутри (по порядку) | Вариант A | Вариант B |
|---|---|---|---|
| `stingers_joy` | slime_born, skill_mastered, milestone, victory, flee_ok, build_done, coins, tutorial_step, notification | [0:44](https://suno.com/song/5d183d8f-6d64-41e1-8761-92074439d94c) | [0:14](https://suno.com/song/7ad75e84-56f8-4573-a727-a56caa08877e) |
| `stingers_sad` | defeat, slime_died, resurrected (+ вариации) ⚠️ в Lyrics попал хвост набора joy — повторить, если вышло плохо | [0:30](https://suno.com/song/2a8a5d26-8365-498c-a20f-1edfd51f9fb8) | [1:14](https://suno.com/song/32116045-d11f-4df0-bab0-1da544253b5e) |
| `stingers_world` | build_started, season_change, weather_storm, title_granted, war_declared | [1:29](https://suno.com/song/a0f778e0-a6d1-4c06-9a12-f6f42c1db453) | [0:55](https://suno.com/song/a1ec0fee-8aa9-4c9f-93ba-7b4b86dfe219) |
