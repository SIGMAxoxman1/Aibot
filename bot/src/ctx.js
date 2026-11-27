'use strict';
/**
 * Ctx: سياق تنفيذ المهمة. يوفّر للمهارات أدوات آمنة: إلغاء، إيقاف مؤقت أثناء ردود
 * الفعل الدفاعية، تنقّل متين مع إعادة المحاولة، اكتشاف التعثّر، وتعلّم الاستراتيجيات.
 */
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');

class SkillError extends Error {
  constructor(code, message, data = {}) {
    super(message || code);
    this.code = code;
    this.data = data;
  }
}
class AbortError extends Error {
  constructor(reason = 'cancelled') {
    super(reason);
    this.name = 'AbortError';
    this.code = 'E_ABORT';
  }
}

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));

class Ctx {
  constructor(brain, task = {}, opts = {}) {
    this.brain = brain;
    this.task = task;
    this.cancelled = false;
    this.cancelReason = null;
    this.isReflex = !!opts.reflex; // سياق ردود الفعل لا يتوقف أثناء الطوارئ
    this.lastProgress = Date.now();
    this.stuckLevel = 0;
    this.note = '';
  }

  get bot() {
    return this.brain.bot;
  }
  get kb() {
    return this.brain.kb;
  }
  get mem() {
    return this.brain.mem;
  }
  get log() {
    return this.brain.log;
  }
  get mc() {
    return this.brain.kb.mc;
  }
  get dim() {
    return this.bot?.game?.dimension || 'overworld';
  }

  // ------------------------------------------------------------- تحكم
  cancel(reason = 'cancelled') {
    this.cancelled = true;
    this.cancelReason = reason;
    try {
      this.bot?.pathfinder?.stop();
      this.bot?.stopDigging?.();
      this.bot?.clearControlStates?.();
    } catch {
      /* تجاهل */
    }
  }

  async check() {
    if (this.cancelled) throw new AbortError(this.cancelReason || 'cancelled');
    if (!this.bot || !this.brain.connected) throw new AbortError('disconnected');
    while (!this.isReflex && this.brain.reflex?.active) {
      await sleepMs(150);
      if (this.cancelled) throw new AbortError(this.cancelReason || 'cancelled');
      if (!this.brain.connected) throw new AbortError('disconnected');
    }
  }

  async sleep(ms) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      await this.check();
      await sleepMs(Math.min(100, end - Date.now()));
    }
  }

  progress(note) {
    this.lastProgress = Date.now();
    if (note) this.note = note;
    this.stuckLevel = 0;
  }

  say(msg) {
    this.brain.say(msg);
  }

  // ------------------------------------------------------------- مخزون
  inv() {
    const out = {};
    for (const it of this.bot.inventory.items()) out[it.name] = (out[it.name] || 0) + it.count;
    // قطع الدرع/اليد الثانية تُحتسب أيضاً
    for (const slot of [5, 6, 7, 8, 45]) {
      const it = this.bot.inventory.slots[slot];
      if (it) out[it.name] = (out[it.name] || 0) + it.count;
    }
    return out;
  }
  count(name) {
    const it = this.kb.item(name);
    if (!it) return 0;
    return this.inv()[name] || 0;
  }
  has(name, n = 1) {
    return this.count(name) >= n;
  }
  findItem(name) {
    return this.bot.inventory.items().find((i) => i.name === name) || null;
  }
  findItems(pred) {
    return this.bot.inventory.items().filter(pred);
  }
  freeSlots() {
    return this.bot.inventory.emptySlotCount();
  }
  async equip(name, dest = 'hand') {
    const it = typeof name === 'string' ? this.findItem(name) || (dest === 'hand' ? null : null) : name;
    if (!it) return false;
    try {
      const held = this.bot.heldItem;
      if (dest === 'hand' && held && held.name === it.name) return true;
      await this.bot.equip(it, dest);
      return true;
    } catch (e) {
      this.log.debug(`equip ${it.name} failed: ${e.message}`);
      return false;
    }
  }
  /** أفضل أداة موجودة لنوع معيّن (pickaxe/axe/shovel/sword/hoe) */
  bestOfType(type) {
    const items = this.findItems((i) => i.name.endsWith(`_${type}`));
    items.sort((a, b) => this.kb.tierOf(b.name) - this.kb.tierOf(a.name) || (b.name.startsWith('golden') ? -1 : 0));
    // الذهب أضعف من الحجر في المتانة؛ نفضل غير الذهبي
    return items.find((i) => !i.name.startsWith('golden')) || items[0] || null;
  }

  // ------------------------------------------------------------- كيانات
  dist(pos) {
    return this.bot.entity.position.distanceTo(pos);
  }
  nearestEntity(pred, maxDist = 32) {
    let best = null;
    let bd = maxDist;
    for (const e of Object.values(this.bot.entities)) {
      if (e === this.bot.entity || !e.position) continue;
      let okPred = false;
      try {
        okPred = pred(e);
      } catch {
        okPred = false;
      }
      if (!okPred) continue;
      const d = this.bot.entity.position.distanceTo(e.position);
      if (d < bd) {
        bd = d;
        best = e;
      }
    }
    return best;
  }
  findPlayer(name) {
    if (!name) return null;
    const p = this.bot.players[name] || Object.values(this.bot.players).find((x) => x.username.toLowerCase() === String(name).toLowerCase());
    return p?.entity || null;
  }

  // ------------------------------------------------------------- تنقل
  /**
   * تنقل متين: يعيد المحاولة عند المقاطعة بسبب ردود الفعل الدفاعية، يكتشف التعثر
   * عبر المراقب، ويحوّل أخطاء المسار إلى SkillError موحّدة.
   */
  async goto(goal, { timeout = 60000, tolerateNoPath = false } = {}) {
    const bot = this.bot;
    let attempts = 0;
    const started = Date.now();
    for (;;) {
      await this.check();
      if (++attempts > 10) throw new SkillError('E_NO_PATH', 'تعذر الوصول بعد عدة محاولات');
      if (Date.now() - started > timeout * 1.5) throw new SkillError('E_TIMEOUT', 'انتهى وقت الانتقال');
      // ملاحظة: لا نصفّر stuckLevel هنا — كان هذا يمنع تصاعد حلول التحرر (القفز ← الحفر ← بناء عمود) فيبقى البوت عالقاً
      let timer;
      try {
        await Promise.race([
          bot.pathfinder.goto(goal),
          new Promise((_, rej) => {
            timer = setTimeout(() => rej(Object.assign(new Error('path timeout'), { name: 'PathTimeout' })), timeout);
          }),
          new Promise((_, rej) => {
            this._stuckRej = (e) => rej(e);
          }),
        ]);
        clearTimeout(timer);
        this._stuckRej = null;
        this.progress();
        return true;
      } catch (e) {
        clearTimeout(timer);
        this._stuckRej = null;
        if (this.cancelled) throw new AbortError(this.cancelReason);
        try {
          bot.pathfinder.stop();
        } catch {
          /* تجاهل */
        }
        await sleepMs(60);
        switch (e.name) {
          case 'NoPath':
            if (tolerateNoPath) return false;
            throw new SkillError('E_NO_PATH', 'لا يوجد مسار');
          case 'Timeout':
            await this.sleep(300);
            continue;
          case 'GoalChanged':
          case 'PathStopped':
            await sleepMs(150);
            continue;
          case 'PathTimeout':
            if (tolerateNoPath) return false;
            await this.brain.monitor.unstuck(this, 2);
            continue;
          case 'Stuck':
            if (this.stuckLevel >= 6) throw new SkillError('E_STUCK', 'عالق ولا أستطيع التحرر');
            await this.brain.monitor.unstuck(this, this.stuckLevel);
            continue;
          case 'AbortError':
            throw e;
          default:
            if (e instanceof SkillError) throw e;
            this.log.debug(`goto error ${e.name}: ${e.message}`);
            await sleepMs(200);
        }
      }
    }
  }
  gotoNear(pos, range = 2, opts) {
    return this.goto(new goals.GoalNear(pos.x, pos.y, pos.z, range), opts);
  }
  gotoBlock(pos, opts) {
    return this.goto(new goals.GoalGetToBlock(pos.x, pos.y, pos.z), opts);
  }

  // ------------------------------------------------------------- استراتيجية متعلَّمة
  /** يشغّل دالة بحسب أفضل متغيّر متعلَّم ويسجّل النتيجة */
  async withStrategy(skill, variants, fn) {
    const variant = this.mem.chooseVariant(skill, variants);
    const t0 = Date.now();
    try {
      const r = await fn(variant);
      this.mem.recordOutcome(skill, variant, true, Date.now() - t0);
      return r;
    } catch (e) {
      if (!(e instanceof AbortError)) this.mem.recordOutcome(skill, variant, false, Date.now() - t0);
      throw e;
    }
  }

  // ------------------------------------------------------------- أدوات بلوكات
  blockAt(x, y, z) {
    return this.bot.blockAt(new Vec3(Math.floor(x), Math.floor(y), Math.floor(z)));
  }
  isLiquid(b) {
    return !!b && (b.name === 'lava' || b.name === 'water' || b.name === 'flowing_lava' || b.name === 'flowing_water');
  }
  isLava(b) {
    return !!b && (b.name === 'lava' || b.name === 'flowing_lava');
  }
  isSolid(b) {
    return !!b && b.boundingBox === 'block';
  }
  isAir(b) {
    return !b || b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air';
  }
  /** هل يوجد حمم/ماء متدفق بجوار هذا البلوك (يمنع الحفر لتفادي الفيضان)؟ */
  hazardAround(pos, { water = true } = {}) {
    const offs = [[0, 1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [0, -1, 0]];
    for (const [dx, dy, dz] of offs) {
      const b = this.bot.blockAt(pos.offset(dx, dy, dz));
      if (!b) continue;
      if (this.isLava(b)) return 'lava';
      if (water && (b.name === 'water') && dy >= 0) return 'water';
    }
    return null;
  }
}

module.exports = { Ctx, SkillError, AbortError, sleepMs, Vec3 };
