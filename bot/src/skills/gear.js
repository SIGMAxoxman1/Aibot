'use strict';
/** مهارات المخزون والعتاد: الأكل، لبس الدروع، اختيار السلاح، التخلص من القمامة، الصناديق. */
const { SkillError } = require('../ctx');

const JUNK = ['rotten_flesh', 'spider_eye', 'poisonous_potato', 'andesite', 'diorite', 'granite', 'tuff', 'gravel', 'flint', 'pufferfish', 'dripstone_block', 'cobbled_deepslate', 'calcite', 'netherrack'];
const KEEP_CAPS = { dirt: 64, cobblestone: 192, sand: 64 };

async function eat(ctx, { force = false, allowGolden = false } = {}) {
  const bot = ctx.bot;
  if (bot.food >= 20 && !force) return false;
  const missing = 20 - bot.food;
  let foods = ctx.findItems((i) => ctx.kb.isFood(i.name) && !ctx.kb.isBadFood(i.name));
  if (!allowGolden && bot.health > 10) foods = foods.filter((i) => !i.name.includes('golden_apple') && i.name !== 'golden_carrot' ? true : i.name === 'golden_carrot');
  if (!foods.length && bot.food <= 6) foods = ctx.findItems((i) => ['rotten_flesh', 'chicken', 'spider_eye', 'poisonous_potato'].includes(i.name));
  if (!foods.length) return false;
  const pts = (i) => ctx.kb.mc.foodsByName[i.name]?.foodPoints || 1;
  foods.sort((a, b) => pts(a) - pts(b));
  const pick = foods.find((i) => pts(i) >= missing) || foods[foods.length - 1];
  try {
    await bot.equip(pick, 'hand');
    await bot.consume();
    ctx.progress('أكل');
    return true;
  } catch (e) {
    ctx.log.debug(`eat failed: ${e.message}`);
    return false;
  }
}

/** يلبس أفضل دروع + توتم/درع في اليد الثانية */
async function equipBestGear(ctx) {
  const bot = ctx.bot;
  const slots = [
    ['head', 'helmet', 5],
    ['torso', 'chestplate', 6],
    ['legs', 'leggings', 7],
    ['feet', 'boots', 8],
  ];
  let changed = 0;
  for (const [dest, type, idx] of slots) {
    const cur = bot.inventory.slots[idx];
    const curPts = cur ? ctx.kb.armorPoints(cur.name) : 0;
    const cands = ctx.findItems((i) => i.name.endsWith(`_${type}`));
    cands.sort((a, b) => ctx.kb.armorPoints(b.name) - ctx.kb.armorPoints(a.name));
    if (cands[0] && ctx.kb.armorPoints(cands[0].name) > curPts) {
      try {
        await bot.equip(cands[0], dest);
        changed++;
      } catch {
        /* تجاهل */
      }
    }
  }
  const off = bot.inventory.slots[45];
  const totem = ctx.findItem('totem_of_undying');
  const shield = ctx.findItem('shield');
  try {
    if (totem && (!off || off.name !== 'totem_of_undying')) await bot.equip(totem, 'off-hand');
    else if (!totem && shield && (!off || off.name !== 'shield')) await bot.equip(shield, 'off-hand');
  } catch {
    /* بعض الإصدارات القديمة بلا يد ثانية */
  }
  return changed;
}

function bestWeapon(ctx) {
  const items = ctx.bot.inventory.items();
  let best = null;
  let bs = 0;
  for (const i of items) {
    if (!/_(sword|axe)$/.test(i.name) && i.name !== 'trident') continue;
    let s = ctx.kb.weaponDamage(i.name);
    if (i.name.endsWith('_sword')) s += 0.5; // السيف أسرع
    if (s > bs) {
      bs = s;
      best = i;
    }
  }
  return best;
}

async function equipBestWeapon(ctx) {
  const w = bestWeapon(ctx);
  if (w) return ctx.equip(w);
  return false;
}

async function dropJunk(ctx) {
  let dropped = 0;
  const bot = ctx.bot;
  for (const it of bot.inventory.items()) {
    let n = 0;
    if (JUNK.includes(it.name)) n = it.count;
    else if (KEEP_CAPS[it.name] && ctx.count(it.name) > KEEP_CAPS[it.name]) n = ctx.count(it.name) - KEEP_CAPS[it.name];
    if (n > 0) {
      try {
        await bot.toss(it.type, null, Math.min(n, it.count));
        dropped += n;
      } catch {
        /* تجاهل */
      }
    }
  }
  return dropped;
}

async function dropItem(ctx, { item, count }) {
  const name = item;
  const have = ctx.count(name);
  if (!have) throw new SkillError('E_NO_ITEM', `لا أملك ${name}`);
  const n = Math.min(count || have, have);
  const id = ctx.kb.item(name).id;
  await ctx.bot.toss(id, null, n);
  return n;
}

async function deposit(ctx) {
  const bot = ctx.bot;
  const ids = ['chest', 'barrel', 'trapped_chest'].map((n) => ctx.kb.block(n)?.id).filter(Boolean);
  const chestBlock = bot.findBlock({ matching: ids, maxDistance: 48 });
  if (!chestBlock) throw new SkillError('E_NOT_FOUND', 'لا يوجد صندوق قريب');
  await ctx.gotoNear(chestBlock.position, 3);
  const chest = await bot.openContainer(chestBlock);
  let moved = 0;
  try {
    for (const it of bot.inventory.items()) {
      if (/_(sword|axe|pickaxe|shovel|hoe|helmet|chestplate|leggings|boots)$/.test(it.name)) continue;
      if (['shield', 'bow', 'crossbow', 'arrow', 'torch', 'bucket', 'water_bucket', 'crafting_table', 'furnace', 'totem_of_undying', 'fishing_rod', 'shears', 'flint_and_steel'].includes(it.name)) continue;
      if (ctx.kb.isFood(it.name) && !ctx.kb.isBadFood(it.name) && ctx.count(it.name) <= 16) continue;
      if (['cobblestone', 'dirt'].includes(it.name) && ctx.count(it.name) <= 64) continue;
      if (it.name.endsWith('_planks') && ctx.count(it.name) <= 8) continue;
      try {
        await chest.deposit(it.type, null, it.count);
        moved += it.count;
      } catch {
        break; // الصندوق ممتلئ
      }
    }
  } finally {
    chest.close();
  }
  ctx.mem.setLocation('storage', chestBlock.position, ctx.dim);
  return moved;
}

async function withdraw(ctx, { item, count = 1 }) {
  const bot = ctx.bot;
  const ids = ['chest', 'barrel', 'trapped_chest'].map((n) => ctx.kb.block(n)?.id).filter(Boolean);
  const blocks = bot.findBlocks({ matching: ids, maxDistance: 64, count: 6 });
  const it = ctx.kb.item(item);
  if (!it) throw new SkillError('E_UNKNOWN_ITEM', item);
  for (const p of blocks) {
    await ctx.gotoNear(p, 3);
    const chest = await bot.openContainer(bot.blockAt(p));
    try {
      const have = chest.containerCount(it.id, null);
      if (have > 0) {
        await chest.withdraw(it.id, null, Math.min(count, have));
        return Math.min(count, have);
      }
    } finally {
      chest.close();
    }
  }
  return 0;
}

module.exports = { eat, equipBestGear, equipBestWeapon, bestWeapon, dropJunk, dropItem, deposit, withdraw };
