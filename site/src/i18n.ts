/** Тексты лендинга RU/EN. Термины — из docs/gdd/00-glossary.md (род, слайм, АФК, сводка, Летопись мира). */
export type Lang = 'ru' | 'en';
export const HOME: Record<Lang, string> = { ru: '/', en: '/en/' };

export interface Step { title: string; text: string; alt: string }
export interface Feature { title: string; text: string; alt?: string; wide?: boolean }

export const T = {
    ru: {
        htmlLang: 'ru', ogLocale: 'ru_RU',
        title: 'AFK Slime — слаймы играют за тебя в Telegram',
        description: 'MMO-песочница в Telegram про род слаймов: научи слайма ремеслу и бою — и отпусти жить самому. Мир без NPC, сводки с шутками, веб-версия. Идёт альфа-тест.',
        nav: { how: 'Как играть', world: 'Мир', alpha: 'Альфа', reports: 'Отчёты', news: 'Новости' },
        newsPath: '/novosti/', newsTitle: 'Новости', newsAll: 'Все новости', dateLocale: 'ru-RU',
        langSwitch: 'EN', langTitle: 'English version',
        badge: 'Идёт альфа-тест · бесплатно',
        h1: 'Твои слаймы работают,', h1Accent: 'пока ты спишь',
        lead: 'MMO-песочница в Telegram. Научи слайма рубить лес, жарить мясо и драться — и отпусти жить самому. Утром придёт сводка: что добыл, кого победил, во что вляпался.',
        playTg: 'Играть в Telegram', playWeb: 'Играть в браузере',
        heroAlt: 'Деревня слаймов: один спит в гамаке, остальные рубят дрова, жарят мясо, рыбачат и катят тележку с рудой',
        howTitle: 'Сначала научи — потом доверь',
        howLead: 'Автоматизацию здесь зарабатывают. Слайм умеет в АФК только то, чему ты научил его руками.',
        steps: [
            { title: 'Научи вручную', text: 'Веди слайма сам: руби, копай, готовь, сражайся. Каждое дело — практика навыка.', alt: 'Слайм в ведре вместо шлема лупит соломенное чучело' },
            { title: 'Доверь АФК', text: 'Освоил навык — настрой поведение, и слайм пойдёт по делам без тебя.', alt: 'Слайм с рюкзаком уходит по тропинке в лес' },
            { title: 'Читай сводки', text: 'Бот сам пишет, как прошёл день. С цифрами, трофеями и шутками.', alt: 'Слайм хохочет над длинным свитком-сводкой' }
        ] as Step[],
        worldTitle: 'Мир делают игроки',
        worldLead: 'В игре нет NPC. Лавки, заказы, стройки и войны — это другие роды.',
        features: [
            { title: 'Боссы', text: 'Монетный голем, лесные чудища и вылазки родом. С голема впервые выбили медь.', alt: 'Слаймы атакуют каменного голема, из которого сыплются медные монеты', wide: true },
            { title: 'Ремесло и навыки', text: 'Лесозаготовка, горное дело, кулинария, бой — навыки растут от занятий.' },
            { title: 'Стройка', text: 'Лесничества, рудники и усадьбы рода на гексах общего мира.' },
            { title: 'Торговля без NPC', text: 'Цены ставят игроки. Товар надо довезти.' },
            { title: 'Летопись мира', text: 'Первые в мире, боссы и войны — в группе, с шутками.' },
            { title: 'Бот + сайт', text: 'Сводки в Telegram, большая карта в браузере. Аккаунт один.' }
        ] as Feature[],
        alphaTitle: 'Альфа-тест идёт прямо сейчас',
        alphaLead: 'Мир живёт с 12 декабря. Мы каждый день правим баги и выкатываем механики — по отзывам игроков.',
        alphaNote: (date: string) => `Цифры из отчёта за ${date}`,
        alphaFacts: [
            'Играть бесплатно, вход — через Telegram.',
            'Что-то может сломаться, баланс ещё меняется.',
            'Нашли баг или есть идея — пишите в чат, читаем всё.'
        ],
        chat: 'Чат альфы', bot: 'Открыть бота',
        reportsTitle: 'Дневник альфы',
        reportsLead: 'После каждого дня — отчёт: что построили, кого победили, что поменялось в игре.',
        reportsLang: '',
        open: 'Читать',
        finalTitle: 'Заведи свой род сегодня',
        finalText: 'Нажми «Старт» в боте — и первый слайм уже твой. Дальше он справится сам.',
        finalAlt: 'Слайм радостно машет',
        footer: 'Игра про слаймов в Telegram',
        madeBy: 'Сайт сделан', studioUrl: 'https://kurlak.cy/',
        imgAlt: { alpha: 'Слайм с флажком' }
    },
    en: {
        htmlLang: 'en', ogLocale: 'en_US',
        title: 'AFK Slime — slimes that play for you in Telegram',
        description: 'A sandbox MMO in Telegram about a clan of slimes: teach a slime to craft and fight, then let it live on its own. No NPCs, daily digests. Free alpha test.',
        nav: { how: 'How to play', world: 'World', alpha: 'Alpha', reports: 'Reports', news: 'News' },
        newsPath: '/en/news/', newsTitle: 'News', newsAll: 'All news', dateLocale: 'en-US',
        langSwitch: 'RU', langTitle: 'Русская версия',
        badge: 'Alpha test is live · free',
        h1: 'Your slimes work', h1Accent: 'while you sleep',
        lead: 'A sandbox MMO in Telegram. Teach a slime to chop wood, fry meat and fight — then let it live on its own. In the morning you get a digest: what it gathered, whom it beat, what it got into.',
        playTg: 'Play in Telegram', playWeb: 'Play in browser',
        heroAlt: 'A slime village: one slime sleeps in a hammock while the others chop wood, cook, fish and push a mine cart',
        howTitle: 'Teach first, then trust',
        howLead: 'Automation is earned here. A slime can only do in AFK what you taught it by hand.',
        steps: [
            { title: 'Teach by hand', text: 'Lead your slime yourself: chop, mine, cook, fight. Every task is skill practice.', alt: 'A slime with a bucket helmet whacks a straw dummy' },
            { title: 'Trust it to AFK', text: 'Once a skill is mastered, set up a behaviour and the slime goes about its business.', alt: 'A slime with a backpack walks off into the forest' },
            { title: 'Read the digests', text: 'The bot tells you how the day went. With numbers, loot and jokes.', alt: 'A slime laughing at a long digest scroll' }
        ] as Step[],
        worldTitle: 'The world is made by players',
        worldLead: 'There are no NPCs. Shops, orders, construction and wars are other clans.',
        features: [
            { title: 'Bosses', text: 'The Coin Golem, forest beasts and clan raids. The first copper came out of the golem.', alt: 'Slimes attack a stone golem spilling copper coins', wide: true },
            { title: 'Crafts and skills', text: 'Logging, mining, cooking, combat — skills grow with practice.' },
            { title: 'Building', text: 'Forestries, mines and clan estates on the shared hex world.' },
            { title: 'Trade without NPCs', text: 'Players set the prices. Goods have to be carried.' },
            { title: 'World chronicle', text: 'World firsts, bosses and wars — posted in the group, with jokes.' },
            { title: 'Bot + website', text: 'Digests in Telegram, a big map in the browser. One account.' }
        ] as Feature[],
        alphaTitle: 'The alpha test is live',
        alphaLead: 'The world has been running since December 12. We fix bugs and ship mechanics every day, based on player feedback.',
        alphaNote: (date: string) => `Numbers from the report of ${date}`,
        alphaFacts: [
            'Free to play, sign in with Telegram.',
            'Things may break, and the balance is still changing.',
            'Found a bug or have an idea — tell us in the chat, we read everything.'
        ],
        chat: 'Alpha chat', bot: 'Open the bot',
        reportsTitle: 'Alpha diary',
        reportsLead: 'A report after every day: what got built, who got beaten, what changed in the game.',
        reportsLang: 'Reports are in Russian.',
        open: 'Read',
        finalTitle: 'Start your clan today',
        finalText: 'Press Start in the bot and your first slime is yours. After that, it manages on its own.',
        finalAlt: 'A slime waving happily',
        footer: 'A slime game in Telegram',
        madeBy: 'Website by', studioUrl: 'https://kurlak.cy/en/',
        imgAlt: { alpha: 'A slime with a flag' }
    }
} as const;
