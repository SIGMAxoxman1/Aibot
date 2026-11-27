'use strict';
/**
 * acquire: قلب المخطط. يحصل على أي عنصر في اللعبة بالتحليل التلقائي للمصادر:
 * صنع (وصفات) ← صهر ← تعدين بلوك ← صيد وحوش. يعالج المكونات بشكل تكراري،
 * يختار أرخص طريق، ويجرّب البدائل عند الفشل.
 */
const { SkillError, AbortError } = require('../ctx');
const gather = require('./gather');
const craft = require('./craft');

const CROPS = new Set(['wheat', 'carrots', 'potatoes', 'beetroots', 'nether_wart', 'melon_stem', 'pumpkin_stem', 'sweet_berry_bush', 'cocoa', 'torchflower_crop', 'pitcher_crop']);

const isLog = (n) => /_log$/.test(n) && !n.startsWith('stripped_');
const WOODS = ['oak', 'spruce', 'birch', 'jungle', 'acacia', 'dark_oak', 'mangrove', 'cherry', 'pale_oak'];

function logBlockNames(ctx) {
  return ctx.kb.mc.blocksArray.filter((b) => isLog(b.name) && WOODS.some((w) => b.name === `${w}_log`)).map((b) => b.name);
}
function countLogs(ctx) {
  const inv = ctx.inv();
  return WOODS.reduce((s, w) => s + (inv[`${w}_log`] || 0), 0);
}

async function collectLogs(ctx, target) {
  await gather.collectBlocks(ctx, {
    blocks: logBlockNames(ctx),
    until: () => countLogs(ctx) >= target,
    desc: 'خشب',
  });
}

/** يضمن ألواحاً من نوع واحد (يعيد نوع الخشب) */
async function ensurePlanks(ctx, n) {
  for (let iter = 0; iter < 7; iter++) {
    await ctx.check();
    const inv = ctx.inv();
    const kinds = WOODS.filter((w) => ctx.kb.item(`${w}_planks`)).map((w) => ({
      w,
      planks: inv[`${w}_planks`] || 0,
      logs: inv[`${w}_log`] || 0,
    }));
    kinds.sort((a, b) => b.planks + b.logs * 4 - (a.planks + a.logs * 4));
    const best = kinds[0];
    if (best.planks >= n) return best.w;
    const missing = n - best.planks;
    const logsNeeded = Math.ceil(missing / 4);
    if (best.logs >= logsNeeded) {
      await craft.craftItem(ctx, { item: `${best.w}_planks`, count: logsNeeded * 4 });
      continue;
    }
    // نحتاج خشباً أكثر
    await collectLogs(ctx, countLogs(ctx) + (logsNeeded - best.logs));
  }
  throw new SkillError('E_NO_MATERIALS', 'تعذر تجهيز الألواح');
}

function countOf(ctx, item) {
  if (isLog(item)) return countLogs(ctx);
  return ctx.count(item);
}

function enumerateOptions(ctx, item) {
  const kb = ctx.kb;
  const inv = ctx.inv();
  const opts = [];
  const path = ctx._path || [];
  for (const r of kb.recipesFor(item)) {
    const ingNames = Object.keys(r.ingredients);
    // ✂️ منع الحلقات: لا نستعمل وصفة مكوّناتها هي نفس العنصر أو شيء نمرّ به حالياً في سلسلة المتطلبات
    if (ingNames.some((ing) => ing === item || path.includes(ing))) continue;
    // ✂️ وصفات «فك الضغط» (كتلة نحاس → 9 سبائك) تسبب دوراناً لا نهاية له؛ نحصل على الخام ونصهره بدلاً من ذلك
    if (ingNames.length === 1 && /_block$/.test(ingNames[0]) && r.yields >= 4 && !/^(hay_block)$/.test(ingNames[0])) continue;
    let c = 1 + (r.table ? 0.5 : 0);
    let feasible = true;
    for (const [ing, k] of Object.entries(r.ingredients)) {
      const miss = Math.max(0, k - (inv[ing] || 0));
      const ic = kb.cost(ing);
      if (!isFinite(ic) && miss > 0) feasible = false;
      c += miss * (isFinite(ic) ? ic : 0);
    }
    if (feasible) opts.push({ type: 'craft', recipe: r, cost: c / r.yields });
  }
  for (const input of kb.smeltInputFor(item)) {
    const ic = kb.cost(input);
    if (isFinite(ic)) opts.push({ type: 'smelt', input, cost: 4 + ic });
  }
  const srcs = kb.blockSourcesFor(item).filter((s) => !CROPS.has(s.block));
  if (srcs.length) {
    srcs.sort((a, b) => b.rate - a.rate);
    const top = srcs.filter((s) => s.rate >= srcs[0].rate * 0.4).slice(0, 5);
    const req = kb.requiredTools(top[0].block);
    opts.push({ type: 'block', blocks: top.map((s) => s.block), cost: 2 / top[0].rate + (req ? 1 + kb.tierOf(req[0]) * 2 : 0) });
  }
  const msrc = kb.mobSourcesFor(item);
  if (msrc.length) {
    msrc.sort((a, b) => b.rate - a.rate);
    opts.push({ type: 'mob', mobs: msrc.slice(0, 4).map((m) => m.mob), cost: 8 / msrc[0].rate });
  }
  opts.sort((a, b) => a.cost - b.cost);
  return opts;
}

async function execOption(ctx, item, count, opt) {
  const kb = ctx.kb;
  const need = count - countOf(ctx, item);
  if (need <= 0) return;
  switch (opt.type) {
    case 'craft': {
      const r = opt.recipe;
      const times = Math.ceil(need / r.yields);
      for (let pass = 0; pass < 4; pass++) {
        let allOk = true;
        for (const [ing, k] of Object.entries(r.ingredients)) {
          if (countOf(ctx, ing) < k * times) {
            allOk = false;
            await acquire(ctx, { item: ing, count: k * times });
          }
        }
        if (allOk) break;
      }
      await craft.craftItem(ctx, { item, count: need });
      return;
    }
    case 'smelt': {
      const sm = Math.min(need, 64);
      await acquire(ctx, { item: opt.input, count: Math.max(ctx.count(opt.input), sm) });
      await craft.smeltItem(ctx, { item: opt.input, count: sm });
      return;
    }
    case 'block': {
      await gather.collectBlocks(ctx, {
        blocks: opt.blocks,
        until: () => countOf(ctx, item) >= count,
        desc: kb.display(item),
      });
      return;
    }
    case 'mob': {
      await gather.huntMobs(ctx, { mobs: opt.mobs, until: () => countOf(ctx, item) >= count });
      return;
    }
    default:
      throw new SkillError('E_UNOBTAINABLE', item);
  }
}

/** يحصل على count (الإجمالي في الحقيبة) من العنصر */
async function acquire(ctx, { item, count = 1 }) {
  const kb = ctx.kb;
  if (!item || !kb.item(item)) throw new SkillError('E_UNKNOWN_ITEM', `عنصر غير معروف: ${item}`);
  ctx._depth = (ctx._depth || 0) + 1;
  ctx._path = ctx._path || [];
  const cyc = ctx._path.includes(item);
  ctx._path.push(item);
  try {
    if (cyc) throw new SkillError('E_CYCLE', `حلقة متطلبات: ${ctx._path.join(' ← ')}`);
    if (ctx._depth > 12) throw new SkillError('E_CYCLE', 'تسلسل متطلبات أعمق من اللازم');
    await ctx.check();
    if (countOf(ctx, item) >= count) return countOf(ctx, item);

    if (isLog(item)) {
      await collectLogs(ctx, count);
      return countOf(ctx, item);
    }
    if (/_planks$/.test(item)) {
      await ensurePlanks(ctx, count);
      return count;
    }

    const options = enumerateOptions(ctx, item);
    if (!options.length) throw new SkillError('E_UNOBTAINABLE', `لا أعرف طريقة للحصول على ${kb.display(item)}`);
    let lastErr = null;
    for (const opt of options.slice(0, 4)) {
      try {
        ctx.progress(`أحصل على ${kb.display(item)} (${opt.type})`);
        await execOption(ctx, item, count, opt);
        if (countOf(ctx, item) >= count) return countOf(ctx, item);
      } catch (e) {
        if (e instanceof AbortError) throw e;
        lastErr = e;
        ctx.log.warn(`طريقة ${opt.type} لـ ${item} فشلت: ${e.message}`);
        ctx.mem.addLesson('acquire', `${item} via ${opt.type} failed: ${e.code || e.message}`);
        // أخطاء لا ينفع معها تغيير الطريقة
        if (['E_INV_FULL', 'E_STUCK'].includes(e.code)) throw e;
        if (e.code === 'E_CYCLE' && ctx._depth > 1) throw e; // حلقة في العمق: ارجع فوراً بدل تجربة بدائل لا فائدة منها
      }
    }
    throw lastErr || new SkillError('E_UNOBTAINABLE', `تعذر الحصول على ${item}`);
  } finally {
    ctx._depth--;
    ctx._path.pop();
  }
}

async function giveTo(ctx, { player, item, count = 1 }) {
  const name = player || ctx.task.requester;
  const bot = ctx.bot;
  if (!kbHas(ctx, item)) throw new SkillError('E_UNKNOWN_ITEM', item);
  if (ctx.count(item) < count) {
    await acquire(ctx, { item, count });
  }
  const p = ctx.findPlayer(name);
  if (!p) throw new SkillError('E_NOT_FOUND', `لا أرى اللاعب ${name}`);
  await ctx.gotoNear(p.position, 2.5);
  await bot.lookAt(p.position.offset(0, 1.6, 0), true);
  const n = Math.min(count, ctx.count(item));
  await bot.toss(ctx.kb.item(item).id, null, n);
  return n;
}
const kbHas = (ctx, item) => !!ctx.kb.item(item);

module.exports = { acquire, ensurePlanks, giveTo, countLogs, collectLogs, enumerateOptions };
