'use strict';
/**
 * مشرف التشغيل: يشغّل البوت ويعيد تشغيله تلقائياً إن انهار أو استهلك ذاكرة كثيرة،
 * حتى انتهاء المدة (BOT_RUN_MINUTES) أو وصول إشارة إيقاف. مناسب جداً لـ GitHub Actions.
 */
const { spawn } = require('child_process');
const path = require('path');

const minutes = Number(process.env.BOT_RUN_MINUTES) || 0;
const deadline = minutes ? Date.now() + minutes * 60e3 : Infinity;
const heapMb = Number(process.env.BOT_HEAP_MB) || 3072;
let child = null;
let stopping = false;
let restarts = 0;

function start() {
  if (stopping || Date.now() >= deadline) return process.exit(0);
  const args = [`--max-old-space-size=${heapMb}`, path.join(__dirname, 'index.js')];
  console.log(`[supervisor] ▶️ تشغيل البوت (محاولة ${++restarts})`);
  const t0 = Date.now();
  child = spawn(process.execPath, args, { stdio: 'inherit', env: process.env });
  child.on('exit', (code, sig) => {
    child = null;
    if (stopping) return process.exit(0);
    const ranFor = Date.now() - t0;
    console.log(`[supervisor] البوت توقف (code=${code} sig=${sig}) بعد ${Math.round(ranFor / 1000)}ث`);
    // انهيار سريع متكرر → تأخير أطول لتجنب الحلقة السريعة
    const delay = ranFor < 20000 ? Math.min(30000, 2000 * restarts) : 2000;
    setTimeout(start, delay);
  });
}

const stop = (sig) => {
  stopping = true;
  if (child) child.kill(sig);
  else process.exit(0);
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on('SIGINT', () => stop('SIGINT'));
process.on('SIGTERM', () => stop('SIGTERM'));
if (Number.isFinite(deadline)) {
  setTimeout(() => stop('SIGTERM'), Math.max(1000, deadline - Date.now())).unref?.();
}
start();
