/** Адреса игры. Бот и группа — те же, что в GDD §8.2 (Летопись мира, @AFKSlime). */
export const SITE_NAME = 'AFK Slime';
export const BOT_USERNAME = 'Gloopabot';
export const BOT_URL = `https://t.me/${BOT_USERNAME}`;
/**
 * Ссылка «Играть» с источником: бот запишет новому игроку acq_source='site', acq_slug=<slug> (GDD §12.1,
 * src/services/acquisition.js). slug — латиница, цифры, _ и -: «ru_hero», «en_final».
 */
export const botLink = (slug: string) => `${BOT_URL}?start=site_${slug}`;
/** Группа альфы: темы RU 4034 и EN 4037 (GDD §8.2.2) */
export const CHAT = { ru: 'https://t.me/AFKSlime/4034', en: 'https://t.me/AFKSlime/4037' } as const;
export const CHAT_HANDLE = '@AFKSlime';
export const CHAT_URL = 'https://t.me/AFKSlime';
/** Веб-клиент игры (GDD §1.5): пока на тестовом адресе */
export const WEB_CLIENT_URL = 'https://test.afkslime.com';
