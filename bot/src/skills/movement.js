'use strict';
/** التنقل: الذهاب، المتابعة، العودة، البحث عن مواد. */
const { goals } = require('mineflayer-pathfinder');
const { SkillError } = require('../ctx');
const gather = require('./gather');

async function goTo(ctx, { x, y, z, player, location }) {
  const bot = ctx.bot;
  if (location) {
    const loc = ctx.mem.getLocation(location);
    if (!loc) throw new SkillError('E_UNKNOWN_LOCATION', `لا أعرف مكاناً اسمه ${location}`);
    ({ x, y, z } = loc);
  }
  if (player) {
    const p = ctx.findPlayer(player);
    if (!p) throw new SkillError('E_NOT_FOUND', `لا أرى اللاعب ${player}`);
    await ctx.gotoNear(p.position, 2, { timeout: 90000 });
    return true;
  }
  if (x === undefined || z === undefined) throw new SkillError('E_BAD_ARGS', 'إحداثيات ناقصة');
  // رحلات طويلة: خطوات متتالية
  let guard = 0;
  while (guard++ < 60) {
    await ctx.check();
    const me = bot.entity.position;
    const d = Math.hypot(me.x - x, me.z - z);
    const reachedXZ = d < 3 && (y === undefined || Math.abs(me.y - y) < 3);
    if (reachedXZ) return true;
    const step = Math.min(d, 48);
    const tx = me.x + ((x - me.x) / (d || 1)) * step;
    const tz = me.z + ((z - me.z) / (d || 1)) * step;
    const last = d <= 48;
    const goal = last && y !== undefined ? new goals.GoalNear(x, y, z, 1.5) : new goals.GoalNearXZ(tx, tz, last ? 2 : 4);
    await ctx.goto(goal, { timeout: 60000, tolerateNoPath: !last });
    ctx.progress(`في الطريق إلى ${Math.round(x)},${Math.round(z)}`);
    if (last) return true;
  }
  throw new SkillError('E_TIMEOUT', 'الرحلة أطول من اللازم');
}

async function follow(ctx, { player } = {}) {
  const bot = ctx.bot;
  const name = player || ctx.task.requester;
  if (!name) throw new SkillError('E_NO_TARGET', 'من أتبع؟');
  ctx.say(`👣 سأتبع ${name}`);
  for (;;) {
    await ctx.check();
    const p = ctx.findPlayer(name);
    if (!p) {
      await ctx.sleep(1000);
      continue;
    }
    const goal = new goals.GoalFollow(p, 3);
    if (!bot.pathfinder.goal || bot.pathfinder.goal.entity !== p) bot.pathfinder.setGoal(goal, true);
    ctx.progress('أتبع');
    await ctx.sleep(400);
  }
}

async function come(ctx, { player } = {}) {
  const name = player || ctx.task.requester;
  const p = ctx.findPlayer(name);
  if (!p) throw new SkillError('E_NOT_FOUND', `لا أرى اللاعب ${name} (خارج نطاق الرؤية)`);
  await ctx.gotoNear(p.position, 2, { timeout: 90000 });
  return true;
}

async function stay(ctx) {
  ctx.bot.pathfinder.setGoal(null);
  ctx.say('✋ سأبقى هنا');
  for (;;) {
    await ctx.sleep(1000);
    ctx.progress('أنتظر');
  }
}

async function goHome(ctx) {
  const home = ctx.mem.getLocation('home') || ctx.mem.getLocation('bed') || ctx.mem.getLocation('shelter');
  if (!home) throw new SkillError('E_UNKNOWN_LOCATION', 'لم أحفظ بيتاً بعد. قل لي "هذا بيتك".');
  return goTo(ctx, { x: home.x, y: home.y, z: home.z });
}

/** يبحث عن أقرب مصدر (بلوك) لعنصر ضمن الشانكات المحمّلة */
async function locate(ctx, { item, goto: doGoto = false }) {
  const bot = ctx.bot;
  const kb = ctx.kb;
  let names = kb.blockSourcesFor(item).map((s) => s.block);
  if (kb.block(item)) names.unshift(item);
  names = [...new Set(names)];
  const ids = names.map((n) => kb.block(n)?.id).filter((x) => x !== undefined);
  if (!ids.length) throw new SkillError('E_NOT_FOUND', `لا أعرف أين يُوجد ${item} كبلوك`);
  const found = bot.findBlock({ matching: ids, maxDistance: 128 });
  if (!found) throw new SkillError('E_NOT_FOUND', `لا أرى ${kb.display(item)} في المنطقة المحمّلة`);
  const p = found.position;
  ctx.say(`📍 ${kb.display(item)}: ${p.x} ${p.y} ${p.z} (${Math.round(ctx.dist(p))} بلوك)`);
  if (doGoto) await ctx.gotoNear(p, 3, { timeout: 90000 });
  return p;
}

async function exploreSkill(ctx, { distance = 48, times = 3 } = {}) {
  for (let i = 0; i < times; i++) await gather.explore(ctx, distance);
  return true;
}

module.exports = { goTo, follow, come, stay, goHome, locate, exploreSkill };
