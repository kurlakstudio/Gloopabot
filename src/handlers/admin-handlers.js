'use strict';

// Админ-команды для проверки на стенде. Действуют только на аккаунт того, кто вызвал.
// Доступ — по ADMIN_IDS (src/utils/admin.js); остальным команды молча не отвечают.

const players = require('../repositories/players');
const { rerollSlimeName } = require('../services/playerService');
const { normalizeLanguage } = require('../locales');
const { isAdmin } = require('../utils/admin');
const { escapeHtml } = require('../utils/html');

function adminOnly(handler) {
  return async (ctx) => {
    if (!ctx.from || !isAdmin(ctx.from.id)) return undefined;
    return handler(ctx);
  };
}

function logAdminAction(ctx, action, details) {
  console.log(`[ADMIN] ${ctx.from.id} ${action}`, JSON.stringify(details));
}

/**
 * Аргумент языка: пусто — язык клиента Telegram; «ru»/«en» — явно.
 * @returns {'ru'|'en'|null} null — неверный аргумент
 */
function parseNameLanguage(arg, clientLanguage) {
  const a = String(arg || '').trim().toLowerCase();
  if (!a) return normalizeLanguage(clientLanguage);
  return a === 'ru' || a === 'en' ? a : null;
}

function registerAdminHandlers(bot, { database }) {
  // /admin_reroll_name [ru|en] — выбранному слайму новое случайное стартовое имя.
  bot.command('admin_reroll_name', adminOnly(async (ctx) => {
    const language = parseNameLanguage(ctx.match, ctx.from.language_code);
    if (!language) {
      await ctx.reply(ctx.t('admin.reroll_name_usage'));
      return;
    }
    const user = await players.getUser(database, ctx.from.id);
    if (!user?.selected_slime_id) {
      await ctx.reply(ctx.t('admin.no_slime'));
      return;
    }
    const name = await rerollSlimeName(database, user.selected_slime_id, language);
    logAdminAction(ctx, 'reroll_name', { slimeId: user.selected_slime_id, language, name });
    await ctx.reply(ctx.t('admin.reroll_name_done', { name: escapeHtml(name), language }), { parse_mode: 'HTML' });
  }));
}

module.exports = { registerAdminHandlers, parseNameLanguage, adminOnly };
