'use strict';
/**
 * نقطة تشغيل البوت:  node bot/index.js   (أو الموصى به: node bot/supervisor.js)
 * يشغّل: العقل (Brain) + واجهة HTTP/ويب للتحكم. لوحة التحكم (Next.js) أو صفحة / المدمجة تتصل بهذه الواجهة.
 */

// ⚠️ مكتبة prismarine-entity تطبع console.trace مع كل قراءة لـ entity.objectType المهجورة (آلاف المرات)،
// فتُغرق السجل. نكتم هذا التحذير تحديداً ونُبقي بقية السجلات.
const _trace = console.trace.bind(console);
console.trace = (...a) => {
  if (typeof a[0] === 'string' && a[0].includes('is deprecated')) return;
  _trace(...a);
};
const _warn = console.warn.bind(console);
console.warn = (...a) => {
  if (typeof a[0] === 'string' && a[0].includes('objectType is deprecated')) return;
  _warn(...a);
};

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

let stopping = false;
const shutdown = async (code = 0) => {
  if (stopping) return;
  stopping = true;
  log.info('إيقاف البوت...');
  await brain.disconnect(true).catch(() => {});
  brain.mem.save(true);
  process.exit(code);
};
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

// ---------------------------------------------------------------- مراقب الذاكرة
// إن تجاوز الـ heap الحد الآمن نعيد تشغيل العملية بهدوء (يعيد المشرف تشغيلها فوراً وتبقى الذاكرة محفوظة)
// بدلاً من الانهيار بـ "JavaScript heap out of memory" بعد ساعات.
const LIMIT_MB = Number(process.env.BOT_MEM_LIMIT_MB) || 2200;
let hot = 0;
const memTimer = setInterval(() => {
  const mb = process.memoryUsage().heapUsed / 1048576;
  if (mb > LIMIT_MB) hot++;
  else hot = 0;
  if (mb > LIMIT_MB * 0.8) log.warn(`🧠 استهلاك الذاكرة مرتفع: ${Math.round(mb)}MB (الحد ${LIMIT_MB}MB)`);
  if (hot >= 2) {
    log.warn('♻️ سأعيد تشغيل البوت لتفريغ الذاكرة (سيعود تلقائياً).');
    shutdown(75);
  }
}, 15000);
memTimer.unref?.();
