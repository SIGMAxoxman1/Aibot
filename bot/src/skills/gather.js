'use strict';
/** جمع الموارد: قطع/تعدين بأمان، التقاط الأغراض، تعدين الأنفاق، الصيد، الاستكشاف. */
const { goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { SkillError, AbortError, sleepMs } = require('../ctx');
const gear = require('./gear');

const lazy = (m) => require(m);

// ملاحظة: لا نستخدم entity.objectType أبداً — هو getter مهجور يطبع console.trace مع كل استدعاء
// (وكان يغرق السجل ويستهلك المعالج/الذاكرة). نكتفي بـ name/displayName/entityType.
function isItemEntity(e) {
  if (!e) return false;
  return e.name === 'item' || e.name === 'item_entity' || e.displayName === 'Item' || e.displayName === 'Dropped Item';
}

/** يلتقط الأغراض الساقطة القريبة (مع تذكّر ما عجز عن الوصول إليه كي لا يدور في حلقة) */
const unreachableItems = new Map(); // entity id -> until
async function pickupDrops(ctx, center = null, radius = 7, maxItems = 8) {
  const bot = ctx.bot;
  const c = center || bot.entity.position;
  let picked = 0;
  const now0 = Date.now();
  for (const [id, until] of unreachableItems) if (until < now0) unreachableItems.delete(id);
  const tried = new Set();
  for (let i = 0; i < maxItems; i++) {
    await ctx.check();
    const e = ctx.nearestEntity(
      (x) => isItemEntity(x) && !tried.has(x.id) && !unreachableItems.has(x.id) && x.position.distanceTo(c) <= radius && ctx.dist(x.position) <= radius + 3,
      radius + 3,
    );
    if (!e) break;
    tried.add(e.id);
    const p = e.position;
    // لا نلتقط من الحمم
    const under = bot.blockAt(p.offset(0, -0.5, 0));
    if (under && ctx.isLava(under)) {
      unreachableItems.set(e.id, Date.now() + 120000);
      continue;
    }
    try {
      const ok = await ctx.goto(new goals.GoalNear(p.x, p.y, p.z, 0.8), { timeout: 8000, tolerateNoPath: true });
      if (ok === false) unreachableItems.set(e.id, Date.now() + 60000);
    } catch (err) {
      if (err instanceof AbortError) throw err;
      unreachableItems.set(e.id, Date.now() + 60000);
    }
    await sleepMs(250);
    picked++;
  }
  return picked;
}

/** يجهّز أداة مناسبة للبلوك (يصنعها إن لزم) ويمسكها */
async function ensureToolFor(ctx, blockName, { acquire = true } = {}) {
  const kb = ctx.kb;
  const req = kb.requiredTools(blockName);
  if (req) {
    let have = req.find((t) => ctx.findItem(t));
    // نفضل الأفضل المتاح
    const owned = req.filter((t) => ctx.findItem(t)).sort((a, b) => kb.tierOf(b) - kb.tierOf(a));
    if (owned.length) have = owned[0];
    if (!have && acquire) {
      const { acquire: acq } = lazy('./acquire');
      await acq(ctx, { item: req.find((t) => !t.startsWith('golden')) || req[0], count: 1 });
      have = req.find((t) => ctx.findItem(t));
    }
    if (!have) throw new SkillError('E_NO_TOOL', `أحتاج ${req[0]} لتعدين ${blockName}`);
    await ctx.equip(have);
    return have;
  }
  const type = kb.toolTypeFor(blockName);
  if (type && ['pickaxe', 'axe', 'shovel'].includes(type)) {
    const t = ctx.bestOfType(type);
    if (t) await ctx.equip(t);
  }
  return null;
}

function findTargets(ctx, ids, radius, count = 30) {
  const bot = ctx.bot;
  const me = bot.entity.position;
  const found = bot.findBlocks({ matching: ids, maxDistance: radius, count });
  const out = [];
  for (const p of found) {
    if (ctx.mem.isBlacklisted(p, ctx.dim)) continue;
    if (ctx.mem.inDangerZone(p, ctx.dim)) continue;
    const hz = ctx.hazardAround(p, { water: false });
    if (hz === 'lava') continue;
    out.push({ p, score: p.distanceTo(me) + Math.abs(p.y - me.y) * 1.5 });
  }
  out.sort((a, b) => a.score - b.score);
  return out.map((o) => o.p);
}

async function mineOne(ctx, pos, ids) {
  const bot = ctx.bot;
  const block = bot.blockAt(pos);
  if (!block || !ids.includes(block.type)) return true;
  try {
    await ctx.goto(new goals.GoalLookAtBlock(pos, bot.world), { timeout: 35000 });
  } catch (e) {
    if (e instanceof AbortError) throw e;
    ctx.mem.blacklistBlock(pos, ctx.dim);
    ctx.log.debug(`لا أصل إلى ${block.name}@${pos}: ${e.code || e.message}`);
    return false;
  }
  const fresh = bot.blockAt(pos);
  if (!fresh || !ids.includes(fresh.type)) return true;
  if (ctx.hazardAround(pos, { water: false }) === 'lava') {
    ctx.mem.blacklistBlock(pos, ctx.dim, 30 * 60e3);
    return false;
  }
  await ensureToolFor(ctx, fresh.name, { acquire: false });
  try {
    await bot.dig(fresh, true);
    ctx.mem.inc('blocksMined');
    ctx.progress(`عدّنت ${fresh.name}`);
    return true;
  } catch (e) {
    if (ctx.cancelled) throw new AbortError();
    ctx.log.debug(`dig failed ${fresh.name}: ${e.message}`);
    ctx.mem.blacklistBlock(pos, ctx.dim, 60e3);
    return false;
  }
}

/**
 * يجمع بلوكات من الأنواع blocks حتى يتحقق until().
 * عند عدم العثور يستخدم استراتيجيات بحث متعلَّمة (نفق / استكشاف).
 */
async function collectBlocks(ctx, { blocks, until, desc = '', maxBlocks = 300 }) {
  const kb = ctx.kb;
  const ids = blocks.map((n) => kb.block(n)?.id).filter((x) => x !== undefined);
  if (!ids.length) throw new SkillError('E_UNKNOWN_BLOCK', `بلوك غير معروف: ${blocks.join(',')}`);
  const underground = blocks.some((b) => /_ore$|ancient_debris|^stone$|^deepslate$|^cobblestone$|netherrack|obsidian|^granite$|^diorite$|^andesite$/.test(b));
  let mined = 0;
  let fails = 0;
  let searchRounds = 0;
  while (!until()) {
    await ctx.check();
    if (mined >= maxBlocks) throw new SkillError('E_LIMIT', 'وصلت لحد التعدين الأقصى');
    await ensureToolFor(ctx, blocks[0]);
    if (ctx.freeSlots() < 2) {
      await gear.dropJunk(ctx);
      if (ctx.freeSlots() < 1) throw new SkillError('E_INV_FULL', 'حقيبتي ممتلئة');
    }
    const radius = ctx.mem.chooseVariant('search_radius:' + (underground ? 'u' : 's'), [24, 48, 80], 0.1);
    let targets = findTargets(ctx, ids, Number(radius));
    if (!targets.length && Number(radius) < 80) targets = findTargets(ctx, ids, 80);
    if (!targets.length) {
      searchRounds++;
      if (searchRounds > 7) throw new SkillError('E_NOT_FOUND', `لم أجد ${desc || blocks[0]} في هذه المنطقة`);
      ctx.progress(`أبحث عن ${desc || blocks[0]}`);
      await searchFor(ctx, blocks, ids, underground, searchRounds);
      continue;
    }
    searchRounds = 0;
    const ok = await mineOne(ctx, targets[0], ids);
    if (ok) {
      mined++;
      fails = 0;
      await pickupDrops(ctx, targets[0], 6, 5);
    } else if (++fails > 8) {
      throw new SkillError('E_NO_PATH', `لا أستطيع الوصول إلى ${desc || blocks[0]}`);
    }
  }
  return mined;
}

// -------------------------------------------------------------- البحث
async function searchFor(ctx, blocks, ids, underground, round) {
  const variants = underground ? ['tunnel', 'explore'] : ['explore'];
  await ctx.withStrategy('search:' + (underground ? 'ore' : 'surface'), variants, async (variant) => {
    if (variant === 'tunnel') {
      const y = bestY(ctx, blocks[0]);
      try {
        await descendTo(ctx, y);
        await tunnel(ctx, { length: 24, ids });
      } catch (e) {
        if (e.code !== 'E_DANGER') throw e;
        // خطر (حمم/فراغ): ندور ونكمل في اتجاه آخر بدلاً من الفشل
        ctx.mem.addLesson('mining', `تجنبت خطراً أثناء التعدين: ${e.message}`);
        ctx.bot.look(ctx.bot.entity.yaw + Math.PI / 2 + Math.random(), 0, true);
      }
    } else {
      await explore(ctx, 36 + round * 8);
    }
  });
}

/** أفضل ارتفاع للخام (1.18+) */
function bestY(ctx, block) {
  const newer = ctx.kb.mc.isNewerOrEqualTo('1.18');
  const dimN = ctx.dim.includes('nether');
  if (dimN) return /ancient_debris/.test(block) ? 15 : 40;
  const t = {
    coal: newer ? 45 : 40, iron: newer ? 16 : 30, copper: 40, gold: newer ? -16 : 15, redstone: newer ? -58 : 12,
    lapis: 0, diamond: newer ? -58 : 11, emerald: 100, cobblestone: 50, stone: 50,
  };
  for (const [k, y] of Object.entries(t)) if (block.includes(k)) return y;
  return newer ? 40 : 30;
}

function cardinal(bot) {
  const yaw = bot.entity.yaw;
  const dx = -Math.sin(yaw);
  const dz = -Math.cos(yaw);
  if (Math.abs(dx) > Math.abs(dz)) return new Vec3(Math.sign(dx), 0, 0);
  return new Vec3(0, 0, Math.sign(dz) || 1);
}

/** يحفر كتلة بأمان؛ يرجع false إذا كان خطراً (حمم/تدفق/رمل معلق) */
async function safeDig(ctx, pos) {
  const bot = ctx.bot;
  const b = bot.blockAt(pos);
  if (!b || ctx.isAir(b)) return true;
  if (ctx.isLiquid(b)) return false;
  if (b.name === 'bedrock' || b.diggable === false) return false;
  const hz = ctx.hazardAround(pos);
  if (hz) {
    // نسدّ بدلاً من الفتح
    return false;
  }
  const above = bot.blockAt(pos.offset(0, 1, 0));
  if (above && ['gravel', 'sand', 'red_sand'].includes(above.name)) {
    // نتجنب انهيار الحصى على الرأس: نحفرها أولاً من بعيد
    try {
      await bot.dig(above, true);
      await sleepMs(300);
    } catch {
      /* تجاهل */
    }
  }
  const t = ctx.kb.toolTypeFor(b.name);
  if (t) {
    const tool = ctx.bestOfType(t);
    if (tool) await ctx.equip(tool);
  }
  try {
    await bot.dig(b, true);
    return true;
  } catch {
    return false;
  }
}

/** ينزل بسلالم قطرية آمنة حتى الارتفاع المطلوب */
async function descendTo(ctx, targetY, maxSteps = 120) {
  const bot = ctx.bot;
  let steps = 0;
  const pic = ctx.bestOfType('pickaxe');
  if (pic) await ctx.equip(pic);
  while (Math.abs(bot.entity.position.y - targetY) > 1.5 && steps++ < maxSteps) {
    await ctx.check();
    const here = bot.entity.position.floored();
    const dy = targetY < here.y ? -1 : 1;
    const dir = cardinal(bot);
    const front = here.plus(dir);
    const cells = dy < 0 ? [front.offset(0, 1, 0), front, front.offset(0, -1, 0)] : [front.offset(0, 2, 0), front.offset(0, 1, 0), front];
    for (const c of cells) {
      const ok = await safeDig(ctx, c);
      if (!ok && !ctx.isAir(bot.blockAt(c))) {
        // خطر: غيّر الاتجاه
        bot.look(bot.entity.yaw + Math.PI / 2, 0, true);
        await sleepMs(100);
        throw new SkillError('E_DANGER', 'خطر أثناء الحفر، سأغير الاتجاه');
      }
    }
    const dest = front.offset(0, dy, 0);
    // تأكد أن تحت الوجهة صلب وليس سائلاً
    const floor = bot.blockAt(dest.offset(0, -1, 0));
    if (!floor || ctx.isLiquid(floor) || ctx.isAir(floor)) {
      const d2 = bot.blockAt(dest.offset(0, -2, 0));
      if (!d2 || ctx.isLiquid(d2)) throw new SkillError('E_DANGER', 'فراغ أو سائل أسفل النفق');
    }
    await ctx.goto(new goals.GoalBlock(dest.x, dest.y, dest.z), { timeout: 15000 });
    ctx.progress(`أنزل إلى Y=${targetY}`);
  }
  return true;
}

/** نفق أفقي 1×2 مع مسح الخامات المرئية */
async function tunnel(ctx, { length = 20, ids = [] }) {
  const bot = ctx.bot;
  const pic = ctx.bestOfType('pickaxe');
  if (pic) await ctx.equip(pic);
  const dir = cardinal(bot);
  for (let i = 0; i < length; i++) {
    await ctx.check();
    const here = bot.entity.position.floored();
    const front = here.plus(dir);
    for (const c of [front, front.offset(0, 1, 0)]) {
      const ok = await safeDig(ctx, c);
      if (!ok && !ctx.isAir(bot.blockAt(c))) {
        throw new SkillError('E_DANGER', 'خطر أمام النفق (سائل/حمم)');
      }
    }
    const floor = bot.blockAt(front.offset(0, -1, 0));
    if (!floor || ctx.isLiquid(floor)) throw new SkillError('E_DANGER', 'سائل أو فراغ أسفل النفق');
    if (ctx.isAir(floor)) {
      // ردم الفجوة إن أمكن
      const blk = bot.inventory.items().find((it) => ['cobblestone', 'dirt', 'stone', 'netherrack', 'cobbled_deepslate'].includes(it.name));
      if (!blk) throw new SkillError('E_DANGER', 'فجوة أسفل النفق بلا بلوكات للردم');
      await ctx.goto(new goals.GoalBlock(here.x, here.y, here.z), { timeout: 5000, tolerateNoPath: true });
      const refB = bot.blockAt(front.offset(0, -2, 0));
      if (refB && ctx.isSolid(refB)) {
        try {
          await bot.equip(blk, 'hand');
          await bot.placeBlock(refB, new Vec3(0, 1, 0));
        } catch {
          /* تجاهل */
        }
      }
    }
    await ctx.goto(new goals.GoalBlock(front.x, front.y, front.z), { timeout: 12000 });
    ctx.progress('أحفر نفقاً');
    if (ids.length && i % 2 === 1) {
      const seen = bot.findBlock({ matching: ids, maxDistance: 7 });
      if (seen && !ctx.mem.isBlacklisted(seen.position, ctx.dim)) return true;
    }
  }
  return false;
}

/** استكشاف أفقي نحو منطقة لم تُزَر */
async function explore(ctx, distance = 40) {
  const bot = ctx.bot;
  const me = bot.entity.position;
  ctx.mem.markExplored(me.x, me.z, ctx.dim);
  let best = null;
  for (let i = 0; i < 10; i++) {
    const ang = Math.random() * Math.PI * 2;
    const x = me.x + Math.cos(ang) * distance;
    const z = me.z + Math.sin(ang) * distance;
    const visited = ctx.mem.wasExplored(x, z, ctx.dim);
    const danger = ctx.mem.inDangerZone(new Vec3(x, me.y, z), ctx.dim);
    if (!visited && !danger) {
      best = { x, z };
      break;
    }
    best = best || { x, z };
  }
  ctx.progress('أستكشف');
  // خطوات قصيرة لأن الشانكات غير المحمّلة لا تُخطَّط
  const steps = Math.ceil(distance / 16);
  for (let s = 1; s <= steps; s++) {
    const x = me.x + ((best.x - me.x) * s) / steps;
    const z = me.z + ((best.z - me.z) * s) / steps;
    await ctx.goto(new goals.GoalNearXZ(x, z, 4), { timeout: 25000, tolerateNoPath: true });
    ctx.mem.markExplored(bot.entity.position.x, bot.entity.position.z, ctx.dim);
    await ctx.check();
  }
  return true;
}

// -------------------------------------------------------------- صيد
async function huntMobs(ctx, { mobs, until, maxMs = 5 * 60e3 }) {
  const combat = lazy('./combat');
  const start = Date.now();
  let misses = 0;
  while (!until()) {
    await ctx.check();
    if (Date.now() - start > maxMs) throw new SkillError('E_TIMEOUT', 'انتهى وقت الصيد');
    const e = ctx.nearestEntity((x) => mobs.includes(x.name) && !ctx.brain.survival.isFleeTarget(x), 64);
    if (!e) {
      if (++misses > 6) throw new SkillError('E_NOT_FOUND', `لم أجد ${mobs.join('/')}`);
      await explore(ctx, 40);
      continue;
    }
    misses = 0;
    const res = await combat.fight(ctx, e, { maxMs: 40000, hunt: true });
    if (res === 'killed') ctx.mem.inc('mobsKilled');
    await pickupDrops(ctx, e.position, 7, 6);
  }
  return true;
}

module.exports = { collectBlocks, pickupDrops, ensureToolFor, descendTo, tunnel, explore, huntMobs, bestY, safeDig, isItemEntity };
