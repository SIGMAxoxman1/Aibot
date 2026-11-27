'use strict';
/**
 * نقطة تشغيل البوت:  node bot/index.js
 * يشغّل: العقل (Brain) + واجهة HTTP للتحكم. لوحة التحكم (Next.js) تتصل بهذه الواجهة.
 */
const { config } = require('./src/config');
const log = require('./src/logger');
const { Brain } = require('./src/brain');
const { startServer } = require('./src/server');

process.on('uncaughtException', (e) => log.error(`uncaughtException: ${e.stack || e.message}`));
process.on('unhandledRejection', (e) => log.error(`unhandledRejection: ${e && e.stack ? e.stack : e}`));

const brain = new Brain();
startServer(brain);

if (config.autoConnect && config.host) {
  log.info(`↪️ اتصال تلقائي بالسيرفر المحفوظ ${config.host}:${config.port}`);
  brain.connect().catch((e) => log.error(e.message));
} else {
  log.info('⏳ بانتظار الأمر: افتح لوحة التحكم أو أرسل POST /api/connect أو /api/command {"text":"ادخل سيرفر IP:PORT"}');
}

const shutdown = async () => {
  log.info('إيقاف البوت...');
  await brain.disconnect(true).catch(() => {});
  brain.mem.save(true);
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
