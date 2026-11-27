'use strict';
/** الصنع والصهر ووضع المحطات (طاولة صنع / فرن) مع تذكّر أماكنها. */
const { Vec3 } = require('vec3');
const { SkillError, AbortError, sleepMs } = require('../ctx');

/** يضع بلوكاً قرب البوت في مكان مناسب ويعيد موضعه */
async function placeNear(ctx, itemName, { radius = 2 } = {}) {
  const bot = ctx.bot;
  const item = ctx.findItem(itemName);
  if (!item) throw new SkillError('E_NO_ITEM', `لا أملك ${itemName}`);
  const me = bot.entity.position.floored();
  const cands = [];
  for (let dx = -radius; dx <= radius; dx++) {
    for (let dz = -radius; dz <= radius; dz++) {
      for (let dy = -1; dy <= 1; dy++) {
        if (dx === 0 && dz === 0) continue;
        const p = me.offset(dx, dy, dz);
        const here = bot.blockAt(p);
        const below = bot.blockAt(p.offset(0, -1, 0));
        const above = bot.blockAt(p.offset(0, 1, 0));
        if (!here || !below || !above) continue;
        if (!ctx.isAir(here) || !ctx.isSolid(below) || !ctx.isAir(above)) continue;
        if (ctx.isLiquid(below)) continue;
        cands.push({ p, d: Math.abs(dx) + Math.abs(dz) + Math.abs(dy) });
      }
    }
  }
  cands.sort((a, b) => a.d - b.d);
  await bot.equip(item, 'hand');
  for (const c of cands.slice(0, 8)) {
    try {
      const ref = bot.blockAt(c.p.offset(0, -1, 0));
      await bot.lookAt(c.p.offset(0.5, 0.5, 0.5), true);
      await bot.placeBlock(ref, new Vec3(0, 1, 0));
      await sleepMs(150);
      const placed = bot.blockAt(c.p);
      if (placed && !ctx.isAir(placed)) return placed;
    } catch (e) {
      ctx.log.debug(`place ${itemName} failed at ${c.p}: ${e.message}`);
    }
  }
  throw new SkillError('E_NO_SPACE', `لا مكان لوضع ${itemName}`);
}

/** يضمن وجود محطة قريبة (crafting_table / furnace) ويقف بجانبها */
async function ensureStation(ctx, name) {
  const bot = ctx.bot;
  const id = ctx.kb.block(name)?.id;
  if (id === undefined) throw new SkillError('E_UNKNOWN_BLOCK', name);
  let block = bot.findBlock({ matching: id, maxDistance: 5 });
  if (!block) {
    block = bot.findBlock({ matching: id, maxDistance: 40 });
    if (block) {
      try {
        await ctx.gotoNear(block.position, 2, { timeout: 30000 });
      } catch (e) {
        if (e instanceof AbortError) throw e;
        block = null;
      }
    }
  }
  if (!block) {
    if (!ctx.findItem(name)) {
      const { acquire } = require('./acquire');
      await acquire(ctx, { item: name, count: 1 });
    }
    block = await placeNear(ctx, name);
    ctx.mem.setLocation(name, block.position, ctx.dim);
  }
  if (ctx.dist(block.position) > 4) await ctx.gotoNear(block.position, 2);
  return block;
}

/** أقصى عدد مرات صنع ممكنة من المخزون */
function maxTimes(ctx, recipe) {
  let m = Infinity;
  const inv = ctx.bot.inventory;
  for (const d of recipe.delta) {
    if (d.count < 0) {
      const have = inv.count(d.id, d.metadata ?? null);
      m = Math.min(m, Math.floor(have / -d.count));
    }
  }
  return m === Infinity ? 0 : m;
}

/** يصنع عنصراً (المكونات يجب أن تكون متوفرة) */
async function craftItem(ctx, { item, count = 1 }) {
  const bot = ctx.bot;
  const it = ctx.kb.item(item);
  if (!it) throw new SkillError('E_UNKNOWN_ITEM', item);
  const before = ctx.count(item);
  const want = count;
  let guard = 0;
  while (ctx.count(item) - before < want && guard++ < 6) {
    await ctx.check();
    let table = null;
    let recipes = bot.recipesFor(it.id, null, 1, null);
    if (!recipes.length) {
      // قد تحتاج طاولة
      const all = bot.recipesAll(it.id, null, true);
      if (!all.length) throw new SkillError('E_NO_RECIPE', `لا توجد وصفة لـ ${item}`);
      table = await ensureStation(ctx, 'crafting_table');
      recipes = bot.recipesFor(it.id, null, 1, table);
    }
    if (!recipes.length) {
      throw new SkillError('E_NO_MATERIALS', `مكونات ${item} غير كافية`, { item });
    }
    // أفضل وصفة: الأكثر مرات صنع ممكنة
    recipes.sort((a, b) => maxTimes(ctx, b) - maxTimes(ctx, a));
    const recipe = recipes[0];
    const perCraft = recipe.result.count || 1;
    const need = Math.ceil((want - (ctx.count(item) - before)) / perCraft);
    const times = Math.max(1, Math.min(need, maxTimes(ctx, recipe)));
    try {
      await bot.craft(recipe, times, table || undefined);
      ctx.mem.inc('itemsCrafted', times * perCraft);
      ctx.progress(`صنعت ${item}`);
    } catch (e) {
      throw new SkillError('E_CRAFT_FAILED', `فشل صنع ${item}: ${e.message}`);
    }
  }
  if (ctx.count(item) - before < want) throw new SkillError('E_NO_MATERIALS', `لم أستطع صنع ${item} كاملاً`);
  return true;
}

/** يصهر عنصراً في فرن */
async function smeltItem(ctx, { item, count = 1 }) {
  const bot = ctx.bot;
  const kb = ctx.kb;
  const out = kb.smelt[item];
  if (!out) throw new SkillError('E_NOT_SMELTABLE', `لا يمكن صهر ${item}`);
  const inItem = ctx.findItem(item);
  if (!inItem) throw new SkillError('E_NO_ITEM', `لا أملك ${item}`);
  const n = Math.min(count, ctx.count(item), 64);
  const outBefore = ctx.count(out);

  // وقود
  const fuelPer = { charcoal: 8, coal: 8, coal_block: 80, blaze_rod: 12, stick: 0.5 };
  const pickFuel = () => {
    for (const f of kb.fuels) {
      if (f === item) continue;
      if (f.endsWith('_log') && ctx.count(f) < 2) continue;
      const have = ctx.findItem(f);
      if (have) return have;
    }
    return null;
  };
  let fuel = pickFuel();
  if (!fuel) {
    const { acquire, ensurePlanks } = require('./acquire');
    try {
      await acquire(ctx, { item: 'coal', count: Math.ceil(n / 8) });
    } catch (e) {
      if (e instanceof AbortError) throw e;
      await ensurePlanks(ctx, Math.ceil(n / 1.5) + 1);
    }
    fuel = pickFuel();
    if (!fuel) throw new SkillError('E_NO_FUEL', 'لا وقود للفرن');
  }

  const furnaceBlock = await ensureStation(ctx, 'furnace');
  const fuelCount = Math.min(fuel.count, Math.ceil(n / (fuelPer[fuel.name] || (fuel.name.endsWith('_planks') ? 1.5 : 1.5))));

  let furnace = await bot.openFurnace(furnaceBlock);
  try {
    await furnace.putFuel(fuel.type, null, Math.max(1, fuelCount));
    await furnace.putInput(inItem.type, null, n);
  } finally {
    furnace.close();
  }

  const deadline = Date.now() + n * 11000 + 15000;
  while (ctx.count(out) - outBefore < n && Date.now() < deadline) {
    await ctx.sleep(4000);
    ctx.progress('أصهر');
    furnace = await bot.openFurnace(bot.blockAt(furnaceBlock.position));
    try {
      if (furnace.outputItem()) await furnace.takeOutput();
    } catch (e) {
      ctx.log.debug(`takeOutput: ${e.message}`);
    } finally {
      furnace.close();
    }
  }
  const got = ctx.count(out) - outBefore;
  if (got <= 0) throw new SkillError('E_SMELT_FAILED', `لم يخرج ${out} من الفرن`);
  return got;
}

module.exports = { placeNear, ensureStation, craftItem, smeltItem, maxTimes };
