'use strict';
/**
 * نظام البقاء (ردود الفعل): يعمل بالتوازي مع المهام ويتولى السيطرة عند الخطر.
 * يقرر بذكاء: قتال أم هروب أم تجنّب، بناءً على صحة البوت وعتاده وطبيعة كل وحش
 * وعددهم. ويعالج المخاطر البيئية: حمم، نار، غرق، اختناق، سقوط من ارتفاع عالٍ.
 */
const { goals } = require('mineflayer-pathfinder');
const { Vec3 } = require('vec3');
const { Ctx, AbortError, sleepMs } = require('./ctx');
const { config } = require('./config');
const gear = require('./skills/gear');
const combat = require('./skills/combat');
const world = require('./skills/world');

class Survival {
  constructor(brain) {
    this.brain = brain;
    this.mode = 'idle'; // idle | fight | flee | recover | hazard | shelter
    this.reason = '';
    this.active = false;
    this.threats = [];
    this.running = false;
    this.timer = null;
    this.ctx = null;
    this.healthLog = []; // [t, health]
    this.fleeStart = 0;
    this.fleeFails = 0;
    this.lastSeenThreat = 0;
    this.fallStart = null;
    this.clutching = false;
    this.lastUpkeep = 0;
    this.lastGear = 0;
    this.avoid = new Map(); // entity id -> until
    this.stats = { fights: 0, flees: 0, hazards: 0, clutches: 0, shelters: 0, heals: 0 };
    this.lastDecision = null;
  }

  fleeHealth() {
    return config.safety.fleeHealth;
  }
  isFleeTarget(e) {
    const until = this.avoid.get(e.id);
    return !!until && until > Date.now();
  }

  attach(bot) {
    this.detach();
    this.ctx = new Ctx(this.brain, { name: 'reflex' }, { reflex: true });
    this.healthLog = [];
    this._onHealth = () => {
      this.healthLog.push([Date.now(), bot.health]);
      if (this.healthLog.length > 40) this.healthLog.shift();
    };
    this._onPhysics = () => this.trackFall(bot);
    bot.on('health', this._onHealth);
    bot.on('physicsTick', this._onPhysics);
    this._bot = bot;
    this.timer = setInterval(() => this.tick(), 250);
  }

  detach() {
    clearInterval(this.timer);
    if (this._bot) {
      this._bot.removeListener('health', this._onHealth);
      this._bot.removeListener('physicsTick', this._onPhysics);
    }
    this._bot = null;
    this.setMode('idle');
  }

  setMode(mode, reason = '') {
    if (mode === this.mode) {
      this.reason = reason || this.reason;
      return;
    }
    const was = this.mode;
    this.mode = mode;
    this.reason = reason;
    const wasActive = this.active;
    this.active = mode !== 'idle' && mode !== 'recover';
    if (this.active && !wasActive) {
      try {
        this._bot?.pathfinder?.setGoal(null);
        this._bot?.clearControlStates();
      } catch {
        /* تجاهل */
      }
    }
    if (mode !== 'idle') this.brain.log.event(`🛡️ وضع البقاء: ${was} → ${mode} ${reason}`);
  }

  recentDamage(ms = 3000) {
    const now = Date.now();
    const rows = this.healthLog.filter(([t]) => now - t <= ms);
    if (rows.length < 2) return 0;
    return Math.max(0, Math.max(...rows.map((r) => r[1])) - rows[rows.length - 1][1]);
  }

  // ---------------------------------------------------------------- السقوط
  trackFall(bot) {
    if (!bot.entity) return;
    const v = bot.entity.velocity;
    if (bot.entity.onGround || bot.entity.isInWater) {
      this.fallStart = null;
      return;
    }
    if (v.y < -0.1 && this.fallStart === null) this.fallStart = bot.entity.position.y;
    const fallen = this.fallStart !== null ? this.fallStart - bot.entity.position.y : 0;
    if (fallen > 6 && v.y < -0.8 && !this.clutching && this.ctx) {
      const gd = combat.groundDistance(bot, 6);
      if (gd <= 3 && this.ctx.findItem('water_bucket')) {
        this.clutching = true;
        this.stats.clutches++;
        this.brain.log.event('🪣 سقوط خطير! أستخدم دلو الماء');
        combat.waterClutch(this.ctx).finally(() => {
          this.clutching = false;
          this.fallStart = null;
        });
      }
    }
  }

  // ---------------------------------------------------------------- مسح التهديدات
  scan() {
    const bot = this.brain.bot;
    const me = bot.entity.position;
    const out = [];
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position) continue;
      if (e.type === 'player' || e.type === 'object' || e.type === 'orb') continue;
      const prof = this.brain.kb.mobs.threatProfile(e);
      if (!prof || prof.danger <= 0) continue;
      const dist = me.distanceTo(e.position);
      if (dist > 24) continue;
      const hostileNow = prof.hostile || prof.tactic === 'avoid' || prof.tactic === 'flee';
      if (!hostileNow) continue;
      // العناكب محايدة نهاراً
      if ((prof.name === 'spider') && bot.time?.isDay && dist > 3) continue;
      const engage = prof.tactic === 'ranged' ? 18 : prof.tactic === 'kite' ? 9 : prof.tactic === 'flee' ? 20 : prof.tactic === 'avoid' ? 5 : 11;
      out.push({ e, prof, dist, engage });
    }
    out.sort((a, b) => a.dist - b.dist);
    return out;
  }

  selfPower() {
    const bot = this.brain.bot;
    const kb = this.brain.kb;
    const w = gear.bestWeapon(this.ctx);
    const dmg = w ? kb.weaponDamage(w.name) : 1;
    let armor = 0;
    for (const s of [5, 6, 7, 8]) {
      const it = bot.inventory.slots[s];
      if (it) armor += kb.armorPoints(it.name);
    }
    const shield = bot.inventory.slots[45]?.name === 'shield';
    return { dmg, armor, reduction: Math.min(0.8, armor * 0.04) + (shield ? 0.05 : 0), weapon: w?.name || 'hand' };
  }

  estimateDamage(list, me) {
    const cd = combat.cooldownFor(me.weapon === 'hand' ? null : me.weapon) / 1000;
    const dps = Math.max(0.8, (me.dmg / cd) * 0.7);
    const sorted = [...list].sort((a, b) => (a.prof.hp || 20) - (b.prof.hp || 20));
    let elapsed = 0;
    let total = 0;
    for (const t of sorted) {
      const ttk = (t.prof.hp || 20) / dps;
      elapsed += ttk;
      if (t.prof.tactic === 'kite') total += 9 * (1 - me.reduction); // انفجار محتمل
      else total += (t.prof.dmg || 3) * elapsed * (t.prof.tactic === 'ranged' ? 0.35 : 0.5) * (1 - me.reduction);
    }
    return total;
  }

  decide(threats) {
    const bot = this.brain.bot;
    const near = threats.filter((t) => t.dist <= t.engage && !this.isFleeTarget(t.e) || (t.prof.tactic === 'flee' && t.dist <= t.engage));
    if (!near.length) return { action: 'ignore' };
    const hp = bot.health + (bot.entity?.metadata?.[11] > 0 ? 0 : 0);
    const me = this.selfPower();
    const must = near.find((t) => t.prof.tactic === 'flee');
    if (must) return { action: 'flee', why: `${must.prof.name} خطير جداً`, from: near };
    const avoiders = near.filter((t) => t.prof.tactic === 'avoid');
    const fightable = near.filter((t) => ['melee', 'kite', 'ranged'].includes(t.prof.tactic));
    if (!fightable.length) {
      if (avoiders.some((t) => t.dist < 4)) return { action: 'flee', why: 'ابتعد عن ' + avoiders[0].prof.name, from: avoiders, short: true };
      return { action: 'ignore' };
    }
    const dmg = this.estimateDamage(fightable, me);
    const canWin = dmg < hp - 4 && hp > this.fleeHealth();
    const target = fightable.find((t) => t.prof.tactic === 'kite' && t.dist < 8) || fightable[0];
    this.lastDecision = { dmg: Math.round(dmg), hp, canWin, weapon: me.weapon, targets: fightable.length };
    if (!canWin) return { action: 'flee', why: `خسارة متوقعة ${Math.round(dmg)} > صحتي ${hp}`, from: fightable };
    return { action: 'fight', target: target.e, why: `${target.prof.name} (ضرر متوقع ${Math.round(dmg)})` };
  }

  // ---------------------------------------------------------------- المخاطر
  detectHazard() {
    const bot = this.brain.bot;
    const p = bot.entity.position;
    const feet = bot.blockAt(p);
    const head = bot.blockAt(p.offset(0, 1.6, 0));
    const ctx = this.ctx;
    if (ctx.isLava(feet) || ctx.isLava(head)) return 'lava';
    const onFire = typeof bot.entity.metadata?.[0] === 'number' && (bot.entity.metadata[0] & 1) === 1;
    if (onFire && !(feet && feet.name === 'water')) return 'fire';
    if (head && head.name === 'water' && bot.oxygenLevel !== undefined && bot.oxygenLevel <= 7) return 'drown';
    if (head && head.boundingBox === 'block' && !head.transparent && this.recentDamage(1500) > 0) return 'suffocate';
    return null;
  }

  async handleHazard(hz) {
    const bot = this.brain.bot;
    const ctx = this.ctx;
    this.stats.hazards++;
    this.setMode('hazard', hz);
    this.brain.log.warn(`⚠️ خطر بيئي: ${hz}`);
    try {
      if (hz === 'lava') {
        this.brain.mem.addDangerZone(bot.entity.position, ctx.dim, 6, 'lava');
        for (let i = 0; i < 40 && this.detectHazard() === 'lava'; i++) {
          const spot = bot.findBlocks({
            matching: (b) => ctx.isSolid(b) && !ctx.isLiquid(b),
            maxDistance: 8,
            count: 30,
          }).map((p) => p).find((p) => {
            const up1 = bot.blockAt(p.offset(0, 1, 0));
            const up2 = bot.blockAt(p.offset(0, 2, 0));
            return ctx.isAir(up1) && ctx.isAir(up2);
          });
          bot.setControlState('jump', true);
          if (spot) bot.pathfinder.setGoal(new goals.GoalBlock(spot.x, spot.y + 1, spot.z));
          else bot.setControlState('forward', true);
          await sleepMs(150);
        }
        bot.pathfinder.setGoal(null);
        bot.clearControlStates();
      } else if (hz === 'fire') {
        const wb = ctx.findItem('water_bucket');
        if (wb) {
          await bot.equip(wb, 'hand');
          await bot.look(bot.entity.yaw, -Math.PI / 2, true);
          bot.activateItem();
          await sleepMs(500);
          const eb = ctx.findItem('bucket');
          if (eb) {
            await bot.equip(eb, 'hand');
            bot.activateItem();
          }
        } else {
          const water = bot.findBlock({ matching: ctx.kb.block('water').id, maxDistance: 12 });
          if (water) await ctx.goto(new goals.GoalNear(water.position.x, water.position.y, water.position.z, 0), { timeout: 8000, tolerateNoPath: true });
        }
      } else if (hz === 'drown') {
        for (let i = 0; i < 60 && bot.oxygenLevel !== undefined && bot.oxygenLevel < 15; i++) {
          bot.setControlState('jump', true);
          bot.setControlState('forward', i % 10 < 5);
          await sleepMs(150);
          const head = bot.blockAt(bot.entity.position.offset(0, 1.6, 0));
          if (head && head.name !== 'water') break;
        }
        bot.clearControlStates();
      } else if (hz === 'suffocate') {
        const head = bot.blockAt(bot.entity.position.offset(0, 1.6, 0));
        if (head && head.diggable) await bot.dig(head, true);
      }
    } catch (e) {
      this.brain.log.debug(`hazard handler: ${e.message}`);
    }
    this.setMode('idle');
  }

  // ---------------------------------------------------------------- الحلقة الرئيسية
  async tick() {
    if (this.running) return;
    const bot = this.brain.bot;
    if (!this.brain.connected || !bot?.entity || !(bot.health > 0)) {
      if (this.mode !== 'idle') this.setMode('idle');
      return;
    }
    this.running = true;
    try {
      await this.step(bot);
    } catch (e) {
      if (!(e instanceof AbortError)) this.brain.log.debug(`survival step error: ${e.message}`);
    } finally {
      this.running = false;
    }
  }

  async step(bot) {
    const now = Date.now();
    const hz = this.detectHazard();
    if (hz) return this.handleHazard(hz);

    const threats = this.scan();
    this.threats = threats.slice(0, 6).map((t) => ({ name: t.prof.name, dist: Math.round(t.dist), tactic: t.prof.tactic, danger: t.prof.danger }));
    if (threats.length) this.lastSeenThreat = now;
    const d = this.decide(threats);

    // ضرر غامض بدون تهديد مرئي (سهام من بعيد/انفجار)
    if (d.action === 'ignore' && this.recentDamage(1200) >= 3 && !threats.length && this.mode === 'idle') {
      this.brain.mem.addDangerZone(bot.entity.position, this.ctx.dim, 10, 'unknown damage');
      this.setMode('flee', 'ضرر من مصدر غير مرئي');
      await combat.fleeFrom(this.ctx, [bot.entity.position.offset(0, 0, 0)], { distance: 14, maxMs: 3000 });
      this.setMode('idle');
      return;
    }

    if (d.action === 'fight') {
      this.setMode('fight', d.why);
      this.stats.fights++;
      this.fleeStart = 0;
      const res = await combat.fight(this.ctx, d.target, {
        maxMs: 6000,
        hunt: true,
        shouldAbort: () => bot.health <= this.fleeHealth(),
      });
      if (res === 'killed') this.brain.mem.inc('mobsKilled');
      if (res === 'killed') await require('./skills/gather').pickupDrops(this.ctx, d.target.position, 6, 4).catch(() => {});
      return;
    }

    if (d.action === 'flee') {
      if (!this.fleeStart) {
        this.fleeStart = now;
        this.stats.flees++;
      }
      this.setMode('flee', d.why);
      const hp = bot.health;
      // علاج طارئ
      if (hp <= 8) {
        const ga = this.ctx.findItem('golden_apple') || this.ctx.findItem('enchanted_golden_apple');
        if (ga) {
          await bot.equip(ga, 'hand');
          await bot.consume().catch(() => {});
          this.stats.heals++;
          return;
        }
      }
      // محاصَر: هروب طويل بلا فائدة والضرر مستمر
      const cornered = now - this.fleeStart > 10000 && this.recentDamage(4000) >= 4;
      if (cornered) {
        this.brain.log.warn('محاصَر! أبحث عن حل طارئ');
        this.brain.mem.addLesson('survival', `حوصرت من ${d.from?.[0]?.prof?.name || 'عدو'} — يلزم عتاد أفضل`);
        this.fleeStart = 0;
        if (world.countBuildBlocks(this.ctx) >= 10) {
          this.setMode('shelter', 'ملجأ طوارئ');
          this.stats.shelters++;
          try {
            await world.shelter(this.ctx, { emergency: true });
            // انتظر داخل الملجأ حتى يهدأ الوضع أو تتعافى الصحة
            const t0 = Date.now();
            while (Date.now() - t0 < 25000 && (bot.health < 16 || this.scan().some((t) => t.dist < 6))) {
              if (bot.food <= 14) await gear.eat(this.ctx).catch(() => {});
              await sleepMs(500);
            }
            await world.leaveShelter(this.ctx);
          } catch (e) {
            this.brain.log.debug(`emergency shelter failed: ${e.message}`);
          }
          this.setMode('idle');
          return;
        }
        // لا مواد: قاتل حتى النهاية
        const t = d.from?.find((x) => ['melee', 'kite', 'ranged'].includes(x.prof.tactic));
        if (t) {
          await combat.fight(this.ctx, t.e, { maxMs: 8000, hunt: true });
          return;
        }
      }
      const positions = (d.from || []).map((t) => t.e.position);
      const ok = await combat.fleeFrom(this.ctx, positions, { distance: d.short ? 9 : 22, maxMs: d.short ? 2500 : 5000 });
      if (!ok && d.from?.[0]) this.avoid.set(d.from[0].e.id, Date.now() + 15000);
      return;
    }

    // لا تهديد حالياً
    if (this.mode === 'flee' || this.mode === 'fight' || this.mode === 'shelter') {
      if (now - this.lastSeenThreat > 3500) {
        this.fleeStart = 0;
        this.setMode(bot.health < 14 ? 'recover' : 'idle', 'انتهى الخطر');
      }
    }
    if (this.mode === 'recover') {
      if (bot.health >= 14 || now - this.lastSeenThreat > 25000) this.setMode('idle');
    }
    if (this.mode === 'idle' || this.mode === 'recover') await this.upkeep(bot, now);
  }

  async upkeep(bot, now) {
    if (now - this.lastUpkeep < 2000) return;
    this.lastUpkeep = now;
    const ctx = this.ctx;
    if (bot.food <= config.safety.eatBelow || (bot.health < 15 && bot.food < 20)) {
      const ate = await gear.eat(ctx).catch(() => false);
      if (ate) return;
    }
    if (now - this.lastGear > 15000) {
      this.lastGear = now;
      await gear.equipBestGear(ctx).catch(() => {});
    }
  }

  snapshot() {
    return { mode: this.mode, reason: this.reason, threats: this.threats, decision: this.lastDecision, stats: this.stats };
  }
}

module.exports = { Survival, Vec3 };
