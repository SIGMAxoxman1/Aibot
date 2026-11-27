'use strict';
/** القتال: مواجهة، هروب، حراسة، إنقاذ من السقوط (water clutch). */
const { goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { SkillError, AbortError, sleepMs } = require('../ctx');
const gear = require('./gear');

function cooldownFor(name) {
  if (!name) return 520;
  if (name.endsWith('_sword')) return 640;
  if (name.endsWith('_axe')) return name.startsWith('wooden') || name.startsWith('stone') ? 1250 : 1000;
  if (name.endsWith('_pickaxe')) return 850;
  if (name.endsWith('_shovel')) return 1000;
  if (name === 'trident') return 1150;
  return 520;
}

function isHostileEntity(ctx, e) {
  const p = ctx.kb.mobs.threatProfile(e);
  return !!(p && p.hostile && p.tactic !== 'flee' && p.tactic !== 'avoid');
}

function entityAlive(ctx, target) {
  const e = ctx.bot.entities[target.id];
  if (!e) return false;
  if (e.health !== undefined && e.health <= 0) return false;
  if (e.metadata && e.metadata[9] !== undefined && typeof e.metadata[9] === 'number' && e.metadata[9] <= 0) return false;
  return true;
}

/**
 * يقاتل كياناً حتى يموت/يضيع/ينتهي الوقت. يتضمن اختيار السلاح، التوقيت، الضربات
 * الحرجة، وتكتيك الكريبر (اضرب وتراجع).
 */
async function fight(ctx, target, { maxMs = 30000, hunt = false, shouldAbort = null } = {}) {
  const bot = ctx.bot;
  const prof = ctx.kb.mobs.threatProfile(target) || {};
  await gear.equipBestWeapon(ctx);
  const weapon = bot.heldItem?.name;
  const cd = cooldownFor(weapon);
  const start = Date.now();
  let lastHit = 0;
  let retreatUntil = 0;
  const follow = new goals.GoalFollow(target, 1.6);
  bot.pathfinder.setGoal(follow, true);
  try {
    while (Date.now() - start < maxMs) {
      await ctx.check();
      if (!entityAlive(ctx, target)) return 'killed';
      const tp = target.position;
      const d = bot.entity.position.distanceTo(tp);
      if (d > 36) return 'lost';
      if (shouldAbort && shouldAbort()) return 'abort';
      const now = Date.now();

      if (now < retreatUntil) {
        bot.setControlState('back', true);
        bot.setControlState('sprint', false);
        await sleepMs(80);
        continue;
      }
      bot.setControlState('back', false);
      if (bot.pathfinder.goal !== follow) bot.pathfinder.setGoal(follow, true);

      const reach = prof.tactic === 'kite' ? 3.0 : 3.2;
      if (d <= reach && now - lastHit >= cd) {
        try {
          await bot.lookAt(tp.offset(0, (target.height || 1.6) * 0.85, 0), true);
          // ضربة حرجة: القفز قبل الضرب عندما نكون على الأرض
          if (bot.entity.onGround && d > 1.6 && cd >= 600) {
            bot.setControlState('jump', true);
            await sleepMs(110);
            bot.setControlState('jump', false);
          }
          bot.setControlState('sprint', true);
          bot.attack(target);
          lastHit = Date.now();
        } catch {
          /* الكيان اختفى */
        }
        if (prof.tactic === 'kite') retreatUntil = Date.now() + 650;
      }
      // هيكل عظمي: تعرّج أثناء الاقتراب
      if (prof.tactic === 'ranged' && d > 4) {
        bot.setControlState(Math.random() < 0.5 ? 'left' : 'right', true);
        await sleepMs(120);
        bot.setControlState('left', false);
        bot.setControlState('right', false);
      }
      await sleepMs(50);
    }
    return 'timeout';
  } finally {
    try {
      bot.pathfinder.setGoal(null);
      bot.clearControlStates();
    } catch {
      /* تجاهل */
    }
  }
}

/** يهرب مبتعداً عن مواقع التهديد */
async function fleeFrom(ctx, positions, { distance = 24, maxMs = 9000 } = {}) {
  const bot = ctx.bot;
  if (!positions.length) return false;
  const comp = new goals.GoalCompositeAny(positions.map((p) => new goals.GoalNear(p.x, p.y, p.z, distance)));
  const goal = new goals.GoalInvert(comp);
  bot.pathfinder.setGoal(goal, false);
  bot.setControlState('sprint', true);
  const start = Date.now();
  try {
    while (Date.now() - start < maxMs) {
      await ctx.check();
      const near = positions.some((p) => bot.entity.position.distanceTo(p) < distance);
      if (!near) return true;
      await sleepMs(200);
    }
  } finally {
    bot.pathfinder.setGoal(null);
    bot.setControlState('sprint', false);
  }
  return false;
}

/** حراسة لاعب: يتبعه ويهاجم أي عدو يقترب منه */
async function guard(ctx, { player } = {}) {
  const name = player || ctx.task.requester;
  if (!name) throw new SkillError('E_NO_TARGET', 'من أحرس؟');
  ctx.say(`🛡️ أحرس ${name}`);
  await gear.equipBestGear(ctx);
  for (;;) {
    await ctx.check();
    const p = ctx.findPlayer(name);
    if (!p) {
      await ctx.sleep(1500);
      continue;
    }
    const threat = ctx.nearestEntity((e) => isHostileEntity(ctx, e) && e.position.distanceTo(p.position) < 14, 26);
    if (threat) {
      const r = await fight(ctx, threat, { maxMs: 20000, hunt: false });
      if (r === 'killed') {
        ctx.mem.inc('mobsKilled');
        const { pickupDrops } = require('./gather');
        await pickupDrops(ctx, threat.position, 6, 4);
      }
      continue;
    }
    const d = ctx.dist(p.position);
    if (d > 5) ctx.bot.pathfinder.setGoal(new goals.GoalFollow(p, 3), true);
    else if (d < 3) ctx.bot.pathfinder.setGoal(null);
    ctx.progress('أحرس');
    await ctx.sleep(350);
  }
}

/** مهاجمة نوع معيّن/أقرب عدو/لاعب محدد */
async function attack(ctx, { mob, player, hostile, all, count } = {}) {
  let killed = 0;
  const limit = count || (all || hostile ? 99 : 1);
  const t0 = Date.now();
  while (killed < limit && Date.now() - t0 < 10 * 60e3) {
    await ctx.check();
    let e = null;
    if (player) e = ctx.findPlayer(player);
    else if (mob) e = ctx.nearestEntity((x) => x.name === mob, 48);
    else e = ctx.nearestEntity((x) => isHostileEntity(ctx, x), 32);
    if (!e) {
      if (killed === 0 && !all) throw new SkillError('E_NOT_FOUND', 'لم أجد الهدف');
      break;
    }
    const r = await fight(ctx, e, { maxMs: 30000, hunt: true });
    if (r === 'killed') {
      killed++;
      ctx.mem.inc('mobsKilled');
      const { pickupDrops } = require('./gather');
      await pickupDrops(ctx, e.position, 7, 6);
    } else if (r === 'lost' || r === 'timeout') {
      break;
    }
  }
  return killed;
}

// ------------------------------------------------------------------ السقوط
/** يحاول إنقاذ نفسه بسقوط في الماء (water bucket clutch) */
async function waterClutch(ctx) {
  const bot = ctx.bot;
  const bucket = ctx.findItem('water_bucket');
  if (!bucket) return false;
  try {
    await bot.equip(bucket, 'hand');
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    bot.activateItem();
    await sleepMs(350);
    // بعد الهبوط: التقط الماء
    for (let i = 0; i < 20 && !bot.entity.onGround; i++) await sleepMs(50);
    await sleepMs(250);
    await bot.look(bot.entity.yaw, -Math.PI / 2, true);
    const empty = ctx.findItem('bucket');
    if (empty) {
      await bot.equip(empty, 'hand');
      bot.activateItem();
    }
    return true;
  } catch (e) {
    ctx.log.debug(`clutch failed: ${e.message}`);
    return false;
  }
}

/** مسافة الأرض الصلبة أسفل اللاعب (حتى max) */
function groundDistance(bot, max = 40) {
  const p = bot.entity.position;
  for (let i = 0; i <= max; i++) {
    const b = bot.blockAt(p.offset(0, -i - 0.1, 0));
    if (!b) return max;
    if (b.boundingBox === 'block' || b.name === 'water' || b.name === 'lava') return i;
  }
  return max;
}

module.exports = { fight, fleeFrom, guard, attack, waterClutch, groundDistance, isHostileEntity, cooldownFor, entityAlive, Vec3, AbortError };
