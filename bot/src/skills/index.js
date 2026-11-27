'use strict';
/**
 * سجل المهارات: اسم → {fn, desc, args}. يُستخدم من المنفّذ ومن النموذج اللغوي
 * (الكتالوج النصي) ومن المهارات المولَّدة ذاتياً.
 */
const { SkillError } = require('../ctx');
const movement = require('./movement');
const gather = require('./gather');
const craft = require('./craft');
const acquireMod = require('./acquire');
const combat = require('./combat');
const gear = require('./gear');
const world = require('./world');

const registry = {
  acquire: { fn: acquireMod.acquire, desc: 'get any item by mining/crafting/smelting/hunting automatically', args: '{item, count}' },
  craft: { fn: (ctx, a) => acquireMod.acquire(ctx, { item: a.item, count: a.count || 1 }), desc: 'craft an item (gathers ingredients if needed)', args: '{item, count}' },
  smelt: { fn: craft.smeltItem, desc: 'smelt/cook an item in a furnace', args: '{item, count}' },
  collect_block: {
    fn: async (ctx, a) => {
      const target = ctx.count(a.item || a.block) + (a.count || 1);
      return gather.collectBlocks(ctx, { blocks: [a.block], until: () => ctx.count(a.item || a.block) >= target, desc: a.block });
    },
    desc: 'mine a specific block type',
    args: '{block, count}',
  },
  goto: { fn: movement.goTo, desc: 'walk to coordinates, a player, or a saved location', args: '{x,y,z} | {player} | {location}' },
  follow: { fn: movement.follow, desc: 'follow a player continuously', args: '{player?}' },
  come: { fn: movement.come, desc: 'walk to the requesting player', args: '{player?}' },
  stay: { fn: movement.stay, desc: 'stand still and wait', args: '{}' },
  go_home: { fn: movement.goHome, desc: 'return to the saved home', args: '{}' },
  locate: { fn: movement.locate, desc: 'find the nearest source of an item and optionally walk there', args: '{item, goto?}' },
  explore: { fn: movement.exploreSkill, desc: 'explore unexplored terrain', args: '{distance?}' },
  attack: { fn: combat.attack, desc: 'attack a mob type, a player, or nearby hostiles', args: '{mob?, player?, hostile?, all?, count?}' },
  guard: { fn: combat.guard, desc: 'protect a player: follow and fight enemies near them', args: '{player?}' },
  hunt: {
    fn: async (ctx, a) => {
      const mobs = a.mob ? [a.mob] : ['cow', 'pig', 'sheep', 'chicken', 'rabbit'];
      const startFood = foodCount(ctx);
      const want = a.count || 3;
      return gather.huntMobs(ctx, { mobs, until: () => foodCount(ctx) >= startFood + want });
    },
    desc: 'hunt animals for food',
    args: '{mob?, count?}',
  },
  eat: { fn: (ctx) => gear.eat(ctx, { force: true }), desc: 'eat food', args: '{}' },
  equip_gear: { fn: gear.equipBestGear, desc: 'wear the best armor/shield/totem', args: '{}' },
  drop: { fn: gear.dropItem, desc: 'drop items from inventory', args: '{item, count?}' },
  give: { fn: acquireMod.giveTo, desc: 'bring an item to a player (acquires it first if needed)', args: '{player?, item, count}' },
  deposit: { fn: gear.deposit, desc: 'store items in a nearby chest', args: '{}' },
  withdraw: { fn: gear.withdraw, desc: 'take items from a nearby chest', args: '{item, count}' },
  shelter: { fn: (ctx, a) => world.shelter(ctx, a), desc: 'build a closed shelter around the bot', args: '{}' },
  sleep: { fn: world.sleepInBed, desc: 'sleep in a bed (night only)', args: '{}' },
  farm: { fn: world.farm, desc: 'harvest and replant mature crops nearby', args: '{}' },
  fish: { fn: world.fish, desc: 'fish with a fishing rod', args: '{count?}' },
  strip_mine: {
    fn: async (ctx, a) => {
      const y = a.y ?? gather.bestY(ctx, a.ore || 'diamond');
      await gather.descendTo(ctx, y);
      return gather.tunnel(ctx, { length: a.length || 30, ids: [] });
    },
    desc: 'dig down to a Y level and tunnel for ores',
    args: '{ore?, y?, length?}',
  },
  wait: { fn: (ctx, a) => ctx.sleep((a.seconds || 1) * 1000), desc: 'wait N seconds', args: '{seconds}' },
};

function foodCount(ctx) {
  return ctx.findItems((i) => ctx.kb.isFood(i.name) && !ctx.kb.isBadFood(i.name)).reduce((s, i) => s + i.count, 0);
}

const learned = {}; // مهارات مولَّدة ذاتياً (name -> fn)

function get(name) {
  if (registry[name]) return registry[name].fn;
  if (name.startsWith('custom:') && learned[name.slice(7)]) return learned[name.slice(7)].fn;
  return null;
}

function register(name, fn, desc) {
  learned[name] = { fn, desc };
}

function catalog() {
  const lines = Object.entries(registry).map(([k, v]) => `- ${k} ${v.args}: ${v.desc}`);
  for (const [k, v] of Object.entries(learned)) lines.push(`- custom:${k} {}: ${v.desc}`);
  return lines.join('\n');
}

function names() {
  return [...Object.keys(registry), ...Object.keys(learned).map((k) => `custom:${k}`)];
}

module.exports = { registry, get, register, catalog, names, SkillError, foodCount };
