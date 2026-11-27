'use strict';
/**
 * skillForge: يسمح للبوت بتطوير نفسه — يكتب النموذج المحلي مهارات جديدة بـ JavaScript،
 * تُنفَّذ داخل صندوق رملي (vm) بواجهة api محدودة وآمنة، وتُحفظ إن نجحت وتُحذف إن فشلت.
 */
const vm = require('vm');
const { Vec3 } = require('vec3');
const llm = require('./llm');
const skills = require('./skills');
const { SkillError } = require('./ctx');
const acquireMod = require('./skills/acquire');
const gather = require('./skills/gather');
const combat = require('./skills/combat');
const craft = require('./skills/craft');
const movement = require('./skills/movement');

const FORBIDDEN = /\b(require|process|import|eval|Function|constructor|__proto__|prototype|globalThis|global|child_process|fs|net|http|https|fetch|XMLHttpRequest|WebSocket|setInterval|setImmediate|Buffer|Reflect|Proxy|Atomics|WebAssembly)\b/;

const API_DOC = `api.say(text)                 // chat message
await api.check()             // call inside loops (handles cancel/danger pauses)
await api.sleep(ms)
api.pos() -> {x,y,z}
api.inventory() -> {itemName: count}
await api.goto(x,y,z)
await api.acquire(item, count)   // total count wanted in inventory; crafts/mines automatically
await api.collect(blockName, count)
await api.craft(item, count)
await api.attack(mobName)        // e.g. "zombie"
await api.place(itemName)        // place a block near the bot
api.blockAt(x,y,z) -> blockName
api.findBlocks(blockName, radius) -> [{x,y,z}]
await api.dig(x,y,z)
api.log(text)`;

function validate(code) {
  if (typeof code !== 'string' || code.length < 5 || code.length > 6000) throw new SkillError('E_BAD_SKILL', 'كود غير صالح');
  if (FORBIDDEN.test(code)) throw new SkillError('E_BAD_SKILL', 'الكود يستخدم دوال ممنوعة');
  new vm.Script(`(async (api,args)=>{${code}\n})`); // يتحقق من القواعد النحوية
}

function makeApi(ctx) {
  const bot = ctx.bot;
  const wrap = (v) => v;
  return {
    say: (t) => ctx.say(String(t).slice(0, 200)),
    check: () => ctx.check(),
    sleep: (ms) => ctx.sleep(Math.min(Number(ms) || 0, 60000)),
    pos: () => ({ x: bot.entity.position.x, y: bot.entity.position.y, z: bot.entity.position.z }),
    inventory: () => ctx.inv(),
    goto: (x, y, z) => movement.goTo(ctx, { x: Number(x), y: Number(y), z: Number(z) }),
    acquire: (item, count = 1) => acquireMod.acquire(ctx, { item: String(item), count: Number(count) }),
    collect: (block, count = 1) => {
      const target = ctx.count(block) + Number(count);
      return gather.collectBlocks(ctx, { blocks: [String(block)], until: () => ctx.count(block) >= target, desc: String(block) });
    },
    craft: (item, count = 1) => acquireMod.acquire(ctx, { item: String(item), count: Number(count) }),
    attack: (mob) => combat.attack(ctx, { mob: String(mob), count: 1 }),
    place: (item) => craft.placeNear(ctx, String(item)).then((b) => wrap({ x: b.position.x, y: b.position.y, z: b.position.z })),
    blockAt: (x, y, z) => ctx.blockAt(x, y, z)?.name || 'air',
    findBlocks: (name, radius = 16) => {
      const id = ctx.kb.block(String(name))?.id;
      if (id === undefined) return [];
      return bot.findBlocks({ matching: id, maxDistance: Math.min(Number(radius) || 16, 64), count: 20 }).map((p) => ({ x: p.x, y: p.y, z: p.z }));
    },
    dig: async (x, y, z) => {
      const b = ctx.blockAt(x, y, z);
      if (!b || !b.diggable) return false;
      if (ctx.isLiquid(b) || ctx.hazardAround(new Vec3(x, y, z), { water: false })) return false;
      await bot.dig(b, true);
      return true;
    },
    log: (t) => ctx.log.info(`[skill] ${String(t).slice(0, 200)}`),
  };
}

function compile(name, code) {
  validate(code);
  const script = new vm.Script(`(async (api,args)=>{${code}\n})`, { filename: `skill:${name}` });
  return async (ctx, args = {}) => {
    const fn = script.runInNewContext(Object.create(null), { timeout: 1000 });
    const result = await Promise.race([
      fn(makeApi(ctx), args),
      new Promise((_, rej) => setTimeout(() => rej(new SkillError('E_TIMEOUT', 'المهارة المولدة استغرقت أكثر من 10 دقائق')), 10 * 60e3)),
    ]);
    return result;
  };
}

/** يحمّل المهارات المحفوظة عند التشغيل */
function loadAll(mem) {
  for (const [name, rec] of Object.entries(mem.data.learnedSkills)) {
    try {
      skills.register(name, compile(name, rec.code), rec.description);
    } catch {
      delete mem.data.learnedSkills[name];
    }
  }
}

async function forge(brain, description) {
  if (!llm.ready()) throw new SkillError('E_NO_LLM', 'يلزم النموذج اللغوي المحلي (Ollama) لتعلم مهارات جديدة');
  let lastErr = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const out = await llm.writeSkill(description + (lastErr ? `\n(previous attempt was rejected: ${lastErr.message})` : ''), API_DOC);
      const name = String(out.name || 'skill').toLowerCase().replace(/[^a-z0-9_]/g, '_').slice(0, 40) || `skill_${Date.now() % 1000}`;
      const fn = compile(name, out.code);
      skills.register(name, fn, out.description || description);
      brain.mem.saveLearnedSkill(name, { description: out.description || description, code: out.code, ok: 0, fail: 0 });
      brain.log.info(`🧬 تعلمت مهارة جديدة: ${name}`);
      return name;
    } catch (e) {
      lastErr = e;
    }
  }
  throw lastErr;
}

function recordResult(mem, skillName, ok) {
  if (!skillName.startsWith('custom:')) return;
  const name = skillName.slice(7);
  const rec = mem.data.learnedSkills[name];
  if (!rec) return;
  if (ok) rec.ok++;
  else rec.fail++;
  if (rec.fail >= 3 && rec.ok === 0) {
    delete mem.data.learnedSkills[name];
    mem.addLesson('forge', `حذفت المهارة ${name} لأنها فشلت 3 مرات`);
  }
  mem.save();
}

module.exports = { forge, loadAll, recordResult, compile, validate, API_DOC };
