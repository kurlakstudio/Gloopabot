/**
 * Тексты «Как играть» (/how-to-play/, /en/how-to-play/). Факты: GDD §7.1.2, §8.1, §9.0, §9.2, §9.4, locales start/tutorial/inspiration
 * (сверено 28.12.2026). Названия кнопок — как в боте: EN берём из en.json. Кончится тест — поправить про вдохновение.
 */
import type { Lang } from './i18n';

export const HOWTO_PATH: Record<Lang, string> = { ru: '/how-to-play/', en: '/en/how-to-play/' };

interface Block { h: string; p: string[] }
export interface HowTo {
    title: string; description: string; h1: string; lead: string; link: string;
    rule: Block; stepsTitle: string; stepsLead: string; steps: { t: string; d: string }[];
    blocks: Block[]; faqTitle: string; faq: { q: string; a: string }[]; reports: string;
}

export const HOWTO: Record<Lang, HowTo> = {
    ru: {
        title: 'Как играть в AFK Slime: первые шаги и АФК',
        description: 'Как начать в AFK Slime: собрать ягоды, накормить слайма, освоить навык, включить АФК и дождаться первой сводки. Путь новичка из 8 шагов.',
        h1: 'Как играть в AFK Slime',
        lead: 'Открой бота @Gloopabot и нажми «Старт» — первый слайм уже твой. Научи его одному делу руками, собери сценарий и включи АФК. Дальше он работает сам и присылает сводки.',
        link: 'Подробно: первые 8 шагов',
        rule: { h: 'Главное правило: сначала научи, потом доверь', p: ['В АФК слайм умеет только то, чему ты научил его вручную. Собираешь ягоды сам — растёт навык. Навык освоен — дело можно отдать слайму.'] },
        stepsTitle: 'Первые 8 шагов',
        stepsLead: 'Игра ведёт новичка сама: на экране «🟢 Слайм» есть строка «🪄 Шаг …». Хочешь открыть всё сразу — нажми «⏭ Пропустить».',
        steps: [
            { t: 'Дай слайму имя', d: 'Или оставь то, что досталось при рождении.' },
            { t: 'Собери что-нибудь', d: 'Открой «🔨 Дела» и выбери сбор. Там видно всё, что можно делать на этой клетке.' },
            { t: 'Накорми слайма', d: 'Еда лежит в «🎒 Вещах». Сырыми едят только ягоды: злаки, грибы и рыбу сначала приготовь в «🔨 Ремесле».' },
            { t: 'Освой навык', d: 'Повторяй одно дело вручную. Сколько удач осталось, видно в строке шага.' },
            { t: 'Собери сценарий', d: 'Это список дел для АФК. Проще всего взять готовую заготовку: «🧠 АФК» → «➕».' },
            { t: 'Загляни в «✨ Вдохновение»', d: 'Без него слайм не работает в АФК. Пока идёт тест, оно бесплатное для всех.' },
            { t: 'Включи АФК', d: 'Кнопка «▶️ Включить АФК». Телефон можно убрать.' },
            { t: 'Дождись сводки', d: 'Слайм расскажет, что добыл, кого победил и во что вляпался.' }
        ],
        blocks: [
            { h: 'Почему кнопок так мало?', p: ['Так задумано. Сначала в меню три раздела: «Слайм», «Дела» и «Вещи». Карта появится после первого сбора, «АФК» — когда освоишь навык. Охота, земля, рынок и страны откроются в конце пути.'] },
            { h: 'Слайм ушёл по делам без меня. Это баг?', p: ['Нет, это самоиграйка: слайм заскучал и живёт по своему характеру. Любое твоё действие вернёт его тебе. А если собрать сценарий и включить АФК, он будет делать то, что скажешь ты.'] },
            { h: 'Когда приходят сводки?', p: ['По умолчанию утром и вечером. Частоту можно поменять в «⚙️ Уведомлениях»: до четырёх раз в день или только по запросу.'] },
            { h: 'Что делать дальше?', p: ['NPC в игре нет: лавки, стройки и войны — это другие игроки. Можно вместе ходить на боссов, построить усадьбу, торговать или вступить в страну.'] }
        ],
        faqTitle: 'Частые вопросы',
        faq: [
            { q: 'Игра бесплатная?', a: 'Сейчас да. Идёт альфа-тест: вдохновение для АФК бесплатно для всех, покупка выключена. После теста первому слайму дают пробное вдохновение на 7 дней, а играть вручную можно и без него.' },
            { q: 'Можно играть в браузере?', a: 'Да, у игры есть веб-версия с большой картой. Аккаунт общий с ботом.' },
            { q: 'На новичка могут напасть?', a: 'В стартовой зоне — нет, нападать на слаймов там нельзя.' },
            { q: 'Где все правила?', a: 'В боте по команде /help. Вопросы и баги — в чат альфы @AFKSlime.' }
        ],
        reports: 'Что происходит в мире сейчас — в дневнике альфы'
    },
    en: {
        title: 'How to Play AFK Slime: First Steps and AFK Mode',
        description: 'How to start in AFK Slime: gather berries, feed your slime, master a skill, turn on AFK and get your first digest. The newcomer path in 8 steps.',
        h1: 'How to play AFK Slime',
        lead: 'Open @Gloopabot and press Start: your first slime is already yours. Teach it one job by hand, build a scenario and turn on AFK. From then on it works on its own and sends you digests.',
        link: 'In detail: your first 8 steps',
        rule: { h: 'The main rule: teach first, then trust', p: ['In AFK a slime can only do what you taught it by hand. Gather berries yourself and the skill grows. Once the skill is mastered, you can hand the job over.'] },
        stepsTitle: 'Your first 8 steps',
        stepsLead: 'The game guides you: look for the “🪄 Step …” line on the “🟢 Slime” screen. To open everything at once, press “⏭ Skip”.',
        steps: [
            { t: 'Name your slime', d: 'Or keep the name it was born with.' },
            { t: 'Gather something', d: 'Open “🔨 Work” and choose gathering. It shows everything you can do on this cell.' },
            { t: 'Feed your slime', d: 'Food is in “🎒 Items”. Only berries can be eaten raw: cook grain, mushrooms and fish in “🔨 Crafting” first.' },
            { t: 'Master a skill', d: 'Repeat one job by hand. The step line shows how many successes you still need.' },
            { t: 'Build a scenario', d: 'This is the to-do list for AFK. A preset is the easiest start: “🧠 AFK” → “➕”.' },
            { t: 'Look at “✨ Inspiration”', d: 'A slime does not work in AFK without it. During the test it is free for everyone.' },
            { t: 'Turn on AFK', d: 'Press “▶️ Turn on AFK” and put your phone away.' },
            { t: 'Wait for the digest', d: 'Your slime tells you what it gathered, whom it beat and what it got into.' }
        ],
        blocks: [
            { h: 'Why are there so few buttons?', p: ['That is on purpose. The menu starts with three sections: Slime, Work and Items. The map appears after your first gathering, and AFK once you master a skill. Hunting, land, the market and realms open at the end of the path.'] },
            { h: 'My slime wandered off without me. Is it a bug?', p: ['No. It got bored and is living by its own temperament. Anything you do with it brings it back to you. Build a scenario and turn on AFK, and it will do what you say instead.'] },
            { h: 'When do digests arrive?', p: ['In the morning and in the evening by default. You can change that in “⚙️ Notifications”: up to four times a day, or only on request.'] },
            { h: 'What next?', p: ['There are no NPCs: shops, construction and wars are other players. Fight bosses together, build a manor, trade or join a realm.'] }
        ],
        faqTitle: 'FAQ',
        faq: [
            { q: 'Is the game free?', a: 'Right now, yes. The game is in alpha: the inspiration that powers AFK is free for everyone and purchases are off. After the test, your first slime gets a 7-day inspiration trial, and you can always play by hand without it.' },
            { q: 'Can I play in a browser?', a: 'Yes, there is a web version with a big map. It uses the same account as the bot.' },
            { q: 'Can other players attack a newcomer?', a: 'Not in the starter zone: attacking slimes is not allowed there.' },
            { q: 'Where are the full rules?', a: 'In the bot, with the /help command. Questions and bugs go to the alpha chat, @AFKSlime.' }
        ],
        reports: 'See what is happening in the world: alpha diary (in Russian)'
    }
};
