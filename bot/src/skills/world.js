'use strict';
/** مهارات العالم: بناء ملجأ، نوم، زراعة، صيد سمك، صعود بالأبراج. */
const { goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { SkillError, AbortError, sleepMs } = require('../ctx');
const craft = require('./craft');
const gather = require('./gather');

const FACES = [new Vec3(0, -1, 0), new Vec3(1, 0, 0), new Vec3(-1, 0, 0), new Vec3(0, 0, 1), new Vec3(0, 0, -1), new Vec3(0, 1, 0)];
const BUILD_MATERIALS = ['cobblestone', 'dirt', 'stone', 'cobbled_deepslate', 'netherrack', 'oak_planks', 'spruce_planks', 'birch_planks', 'sand', 'andesite', 'diorite', 'granite', 'tuff', 'blackstone', 'deepslate'];

function buildMaterial(ctx) {
  const inv = ctx.inv();
  let best = null;
  for (const m of BUILD_MATERIALS) if ((inv[m] || 0) > (best ? inv[best] : 0)) best = m;
  return best;
}
function countBuildBlocks(ctx) {
  const inv = ctx.inv();
  return BUILD_MATERIALS.reduce((s, m) => s + (inv[m] || 0), 0);
}

/** يضع بلوكاً في pos مستنداً إلى أي جار صلب */
async function placeAt(ctx, pos, itemName) {
  const bot = ctx.bot;
  const cur = bot.blockAt(pos);
  if (cur && !ctx.isAir(cur) && !ctx.isLiquid(cur)) return true;
  const item = ctx.findItem(itemName);
  if (!item) return false;
  for (const off of FACES) {
    const ref = bot.blockAt(pos.plus(off));
    if (!ref || !ctx.isSolid(ref)) continue;
    try {
      await bot.equip(item, 'hand');
      await bot.lookAt(ref.position.offset(0.5, 0.5, 0.5).plus(off.scaled(-0.5)), true);
      await bot.placeBlock(ref, off.scaled(-1));
      await sleepMs(80);
      return true;
    } catch (e) {
      ctx.log.debug(`placeAt ${pos} failed: ${e.message}`);
    }
  }
  return false;
}

/** يبني غرفة 1×1×2 مغلقة حول البوت (ملجأ طوارئ) */
async function shelter(ctx, { sleepAfter = false, emergency = false } = {}) {
  const bot = ctx.bot;
  if (countBuildBlocks(ctx) < 10) {
    if (emergency) throw new SkillError('E_NO_MATERIALS', 'لا بلوكات كافية للملجأ');
    const { acquire } = require('./acquire');
    try {
      await acquire(ctx, { item: 'cobblestone', count: 12 });
    } catch (e) {
      if (e instanceof AbortError) throw e;
      await gather.collectBlocks(ctx, { blocks: ['dirt', 'grass_block', 'sand'], until: () => countBuildBlocks(ctx) >= 12, desc: 'تراب' });
    }
  }
  const mat = buildMaterial(ctx);
  if (!mat) throw new SkillError('E_NO_MATERIALS', 'لا بلوكات للبناء');
  const base = bot.entity.position.floored();
  const order = [
    [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1],
    [1, 1, 0], [-1, 1, 0], [0, 1, 1], [0, 1, -1],
    [1, 2, 0], [0, 2, 0],
  ];
  // الأرضية
  const below = bot.blockAt(base.offset(0, -1, 0));
  if (below && ctx.isAir(below)) await placeAt(ctx, base.offset(0, -1, 0), mat);
  let placed = 0;
  for (let pass = 0; pass < 3 && placed < order.length; pass++) {
    placed = 0;
    for (const [dx, dy, dz] of order) {
      await ctx.check();
      const ok = await placeAt(ctx, base.offset(dx, dy, dz), mat);
      if (ok) placed++;
    }
  }
  ctx.progress('بنيت ملجأ');
  ctx.mem.setLocation('shelter', base, ctx.dim);
  // إضاءة داخلية
  const torch = ctx.findItem('torch');
  if (torch) {
    try {
      await bot.equip(torch, 'hand');
      const wall = bot.blockAt(base.offset(1, 1, 0));
      if (wall && ctx.isSolid(wall)) await bot.placeBlock(wall, new Vec3(-1, 0, 0));
    } catch {
      /* تجاهل */
    }
  }
  if (sleepAfter) await sleepInBed(ctx).catch(() => {});
  return placed;
}

/** يفتح الملجأ (يحفر جدار) للخروج */
async function leaveShelter(ctx) {
  const bot = ctx.bot;
  const base = bot.entity.position.floored();
  for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
    for (const dy of [1, 0]) {
      const b = bot.blockAt(base.offset(dx, dy, dz));
      if (b && ctx.isSolid(b)) {
        try {
          await bot.dig(b, true);
        } catch {
          /* تجاهل */
        }
      }
    }
    return;
  }
}

function bedIds(ctx) {
  return ctx.kb.mc.blocksArray.filter((b) => b.name.endsWith('_bed')).map((b) => b.id);
}

async function sleepInBed(ctx) {
  const bot = ctx.bot;
  if (ctx.dim.includes('nether') || ctx.dim.includes('end')) throw new SkillError('E_BAD_DIM', 'النوم هنا خطر (ينفجر السرير)');
  if (bot.time.isDay && !bot.isRaining) throw new SkillError('E_NOT_NIGHT', 'الوقت نهار، لا يمكن النوم');
  let bed = bot.findBlock({ matching: bedIds(ctx), maxDistance: 48 });
  if (!bed) {
    const have = bot.inventory.items().find((i) => i.name.endsWith('_bed'));
    if (!have) {
      const { acquire } = require('./acquire');
      await acquire(ctx, { item: 'white_bed', count: 1 }).catch((e) => {
        if (e instanceof AbortError) throw e;
        throw new SkillError('E_NO_BED', 'لا يوجد سرير ولا أستطيع صنع واحد');
      });
    }
    const item = bot.inventory.items().find((i) => i.name.endsWith('_bed'));
    if (!item) throw new SkillError('E_NO_BED', 'لا سرير');
    const placed = await craft.placeNear(ctx, item.name, { radius: 2 });
    bed = placed;
  }
  await ctx.gotoNear(bed.position, 2);
  try {
    await bot.sleep(bed);
  } catch (e) {
    throw new SkillError('E_SLEEP_FAILED', `لا أستطيع النوم: ${e.message}`);
  }
  ctx.mem.setLocation('bed', bed.position, ctx.dim);
  ctx.say('😴 نمت');
  const t0 = Date.now();
  while (bot.isSleeping && Date.now() - t0 < 60000) await ctx.sleep(500);
  return true;
}

// ------------------------------------------------------------------ زراعة
const CROP_INFO = { wheat: { seed: 'wheat_seeds', max: 7 }, carrots: { seed: 'carrot', max: 7 }, potatoes: { seed: 'potato', max: 7 }, beetroots: { seed: 'beetroot_seeds', max: 3 } };

async function farm(ctx) {
  const bot = ctx.bot;
  let harvested = 0;
  for (const [crop, info] of Object.entries(CROP_INFO)) {
    const id = ctx.kb.block(crop)?.id;
    if (id === undefined) continue;
    const mature = bot.findBlocks({
      matching: id,
      maxDistance: 40,
      count: 60,
    }).filter((p) => {
      const b = bot.blockAt(p);
      const age = b?.getProperties?.().age ?? b?.metadata;
      return age >= info.max;
    });
    for (const p of mature) {
      await ctx.check();
      try {
        await ctx.goto(new goals.GoalNear(p.x, p.y, p.z, 2), { timeout: 15000 });
        const b = bot.blockAt(p);
        if (!b || b.type !== id) continue;
        await bot.dig(b, true);
        harvested++;
        ctx.progress(`حصدت ${crop}`);
        const seed = ctx.findItem(info.seed);
        const soil = bot.blockAt(p.offset(0, -1, 0));
        if (seed && soil && soil.name === 'farmland') {
          await bot.equip(seed, 'hand');
          await bot.placeBlock(soil, new Vec3(0, 1, 0)).catch(() => {});
        }
      } catch (e) {
        if (e instanceof AbortError) throw e;
      }
    }
  }
  if (harvested) await gather.pickupDrops(ctx, null, 10, 12);
  return harvested;
}

// ------------------------------------------------------------------ صيد سمك
async function fish(ctx, { count = 3 } = {}) {
  const bot = ctx.bot;
  if (!ctx.findItem('fishing_rod')) {
    const { acquire } = require('./acquire');
    await acquire(ctx, { item: 'fishing_rod', count: 1 });
  }
  const waterId = ctx.kb.block('water').id;
  const spot = bot.findBlock({
    matching: waterId,
    maxDistance: 40,
    useExtraInfo: (b) => {
      const up = bot.blockAt(b.position.offset(0, 1, 0));
      return up && ctx.isAir(up);
    },
  });
  if (!spot) throw new SkillError('E_NOT_FOUND', 'لم أجد ماءً للصيد');
  await ctx.gotoNear(spot.position, 4);
  let caught = 0;
  for (let i = 0; i < count; i++) {
    await ctx.check();
    await bot.equip(ctx.findItem('fishing_rod'), 'hand');
    await bot.lookAt(spot.position.offset(0.5, 0.5, 0.5), true);
    let timer;
    const abort = new Promise((_, rej) => {
      timer = setInterval(() => {
        if (ctx.cancelled || ctx.brain.reflex.active) rej(new AbortError('fish aborted'));
      }, 300);
    });
    try {
      await Promise.race([bot.fish(), abort, new Promise((_, rej) => setTimeout(() => rej(new SkillError('E_TIMEOUT', 'لا سمك')), 60000))]);
      caught++;
      ctx.progress('اصطدت');
    } catch (e) {
      try {
        bot.activateItem();
      } catch {
        /* تجاهل */
      }
      if (e instanceof AbortError) throw e;
    } finally {
      clearInterval(timer);
    }
  }
  return caught;
}

// ------------------------------------------------------------------ أبراج
async function pillarUp(ctx, n = 3) {
  const bot = ctx.bot;
  const mat = buildMaterial(ctx);
  if (!mat) throw new SkillError('E_NO_MATERIALS', 'لا بلوكات للبرج');
  await bot.equip(ctx.findItem(mat), 'hand');
  for (let i = 0; i < n; i++) {
    const startY = bot.entity.position.y;
    const ref = bot.blockAt(bot.entity.position.offset(0, -1, 0));
    bot.setControlState('jump', true);
    for (let k = 0; k < 12 && bot.entity.position.y < startY + 0.7; k++) await sleepMs(50);
    try {
      if (ref) await bot.placeBlock(ref, new Vec3(0, 1, 0));
    } catch {
      /* تجاهل */
    }
    bot.setControlState('jump', false);
    await sleepMs(200);
  }
}

module.exports = { shelter, leaveShelter, sleepInBed, farm, fish, pillarUp, placeAt, buildMaterial, countBuildBlocks };
