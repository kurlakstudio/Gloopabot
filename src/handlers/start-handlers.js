'use strict';

function registerStartHandlers(bot) {
  bot.command('start', (ctx) =>
    ctx.reply(ctx.t('start.welcome', { name: ctx.from?.first_name || '' })));
}

module.exports = { registerStartHandlers };
