// يشغّل عملية البوت (Node.js + mineflayer) تلقائياً مع خادم Next.js.
// لإيقاف ذلك: BOT_AUTOSTART=false  ثم شغّل البوت يدوياً:  npm run bot
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  if (process.env.BOT_AUTOSTART === "false") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  const { startBotProcess } = await import("./instrumentation-node");
  startBotProcess();
}
