import type { APIRoute } from 'astro';
import { SITE_NAME, BOT_URL, CHAT_URL, WEB_CLIENT_URL } from '../config';
import { T } from '../i18n';
import { loadReports } from '../lib/reports';

// /llms.txt — короткая справка об игре для нейросетей (ChatGPT, Perplexity, Алиса). Собирается из тех же
// текстов, что и лендинг (i18n.ts), и списка отчётов альфы: правим тексты — меняется и здесь.
export const GET: APIRoute = ({ site }) => {
    const ru = T.ru, en = T.en;
    const abs = (p: string) => new URL(p, site).href;
    const lines = [
        `# ${SITE_NAME}`,
        '',
        `> ${en.description}`,
        `> ${ru.description}`,
        '',
        `${SITE_NAME} — игра в Telegram, бот ${BOT_URL} (@Gloopabot). Языки: русский, английский. Бесплатно, вход через Telegram.`,
        '',
        `## ${ru.howTitle}`,
        ru.howLead,
        ...ru.steps.map(s => `- ${s.title}: ${s.text}`),
        '',
        `## ${ru.worldTitle}`,
        ru.worldLead,
        ...ru.features.map(f => `- ${f.title}: ${f.text}`),
        '',
        `## ${ru.alphaTitle}`,
        ru.alphaLead,
        ...ru.alphaFacts.map(f => `- ${f}`),
        '',
        '## Ссылки / Links',
        `- [Играть в Telegram / Play in Telegram](${BOT_URL})`,
        `- [Играть в браузере / Play in browser](${WEB_CLIENT_URL})`,
        `- [Чат альфы / Alpha chat @AFKSlime](${CHAT_URL})`,
        `- [Сайт (RU)](${abs('/')}), [Site (EN)](${abs('/en/')})`,
        '',
        '## Отчёты альфы / Alpha reports (RU)',
        ...loadReports().map(r => `- [${r.date}: ${r.headline}](${abs(`/alpha/${r.date}/`)})`),
        ''
    ];
    return new Response(lines.join('\n'), { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
