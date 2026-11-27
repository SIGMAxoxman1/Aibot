'use strict';
/**
 * الطيار الآلي: عندما يكون البوت بلا مهام وفي وضع "العب بنفسك"، يختار هدفه التالي
 * بنفسه حسب مسار تقدم اللعبة (خشب → حجر → حديد → ألماس) مع مراعاة الطعام والليل،
 * ويتجنب الأهداف التي فشلت مؤخراً.
 */
const { Ctx } = require('./ctx');

const TOOL_TIERS = { wooden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };

const PROGRESSION = [
  { id: 'wooden_pickaxe', item: 'wooden_pickaxe' },
  { id: 'food5', food: 5 },
  { id: 'wooden_sword', item: 'wooden_sword' },
  { id: 'stone_pickaxe', item: 'stone_pickaxe' },
  { id: 'stone_sword', item: 'stone_sword' },
  { id: 'stone_axe', item: 'stone_axe' },
  { id: 'furnace', item: 'furnace' },
  { id: 'torches', item: 'torch', count: 16 },
  { id: 'iron_pickaxe', item: 'iron_pickaxe' },
  { id: 'iron_sword', item: 'iron_sword' },
  { id: 'shield', item: 'shield' },
  { id: 'iron_chestplate', item: 'iron_chestplate' },
  { id: 'iron_leggings', item: 'iron_leggings' },
  { id: 'iron_helmet', item: 'iron_helmet' },
  { id: 'iron_boots', item: 'iron_boots' },
  { id: 'bucket', item: 'bucket' },
  { id: 'food16', food: 16 },
  { id: 'diamond_pickaxe', item: 'diamond_pickaxe' },
  { id: 'diamond_sword', item: 'diamond_sword' },
  { id: 'diamond_chestplate', item: 'diamond_chestplate' },
  { id: 'diamond_leggings', item: 'diamond_leggings' },
  { id: 'diamond_helmet', item: 'diamond_helmet' },
  { id: 'diamond_boots', item: 'diamond_boots' },
];

function satisfied(goal, inv, kb, foodCount) {
  if (goal.food) return foodCount >= goal.food;
  const name = goal.item;
  if (goal.count) return (inv[name] || 0) >= goal.count;
  const [mat, type] = name.split('_');
  if (TOOL_TIERS[mat] && type) {
    const want = TOOL_TIERS[mat];
    return Object.keys(inv).some((n) => n.endsWith(`_${type}`) && (TOOL_TIERS[n.split('_')[0]] || 0) >= want);
  }
  return (inv[name] || 0) >= 1;
}

class Autopilot {
  constructor(brain) {
    this.brain = brain;
    this.failures = new Map(); // goalId -> {n, until}
    this.current = null;
    this.lastPick = 0;
  }

  fail(id) {
    const f = this.failures.get(id) || { n: 0, until: 0 };
    f.n++;
    f.until = Date.now() + Math.min(30, 3 * f.n) * 60e3;
    this.failures.set(id, f);
  }

  /** يعيد مهمة جديدة أو null */
  next() {
    const b = this.brain;
    const bot = b.bot;
    if (!bot?.entity || !b.connected) return null;
    const ctx = new Ctx(b, { name: 'autopilot' });
    const inv = ctx.inv();
    const kb = b.kb;
    const foodCount = require('./skills').foodCount(ctx);
    const t = bot.time?.timeOfDay ?? 0;
    const night = t > 12600 && t < 23000;

    // 1) أولوية الليل: النوم إن أمكن وإلا ملجأ
    if (night && !bot.isSleeping && !ctx.dim.includes('nether') && !ctx.dim.includes('end')) {
      const f = this.failures.get('night');
      if (!f || f.until < Date.now()) {
        const hasBed = bot.findBlock({ matching: kb.mc.blocksArray.filter((x) => x.name.endsWith('_bed')).map((x) => x.id), maxDistance: 48 }) || Object.keys(inv).some((n) => n.endsWith('_bed'));
        return { name: hasBed ? 'sleep' : 'shelter', args: {}, label: hasBed ? 'نوم الليل' : 'ملجأ الليل', goalId: 'night' };
      }
    }
    // 2) جوع بلا طعام
    if (bot.food <= 12 && foodCount === 0) {
      const f = this.failures.get('food-now');
      if (!f || f.until < Date.now()) return { name: 'hunt', args: { count: 4 }, label: 'البحث عن طعام', goalId: 'food-now' };
    }
    // 3) مسار التقدم
    for (const g of PROGRESSION) {
      if (satisfied(g, inv, kb, foodCount)) continue;
      const f = this.failures.get(g.id);
      if (f && f.until > Date.now()) continue;
      if (g.food) return { name: 'hunt', args: { count: g.food - foodCount }, label: `جمع طعام (${g.food})`, goalId: g.id };
      return { name: 'acquire', args: { item: g.item, count: g.count || 1 }, label: `هدف: ${kb.display(g.item)}`, goalId: g.id };
    }
    // 4) لا شيء: استكشاف وتعدين
    return { name: 'explore', args: { distance: 60, times: 2 }, label: 'استكشاف', goalId: 'explore' };
  }
}

module.exports = { Autopilot, PROGRESSION };
