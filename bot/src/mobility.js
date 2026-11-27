'use strict';
/**
 * Mobility: طبقة حركة منخفضة المستوى تعمل مع كل «physicsTick» بشكل مستقل عن مخطط المسار.
 * تحل مشاكل:
 *   • التعلّق أمام بلوك دون أن يقفز  → قفز تلقائي عند الاصطدام الأفقي (حتى لو المسار لم يطلب)
 *   • الغرق / عدم معرفة السباحة       → سباحة للأعلى + التوجه لأقرب يابسة
 *   • الحفرة العميقة                   → بناء عمود (pillar) أو حفر درج للخروج
 *   • القفز فوق فجوة (باركور) عند الحاجة
 */
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');

const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
const PILLAR_BLOCKS = ['cobblestone', 'dirt', 'stone', 'netherrack', 'cobbled_deepslate', 'oak_planks', 'andesite', 'diorite', 'granite', 'sand', 'gravel'];

class Mobility {
  constructor(brain) {
    this.brain = brain;
    this.bot = null;
    this._tick = null;
    this.jumpTicks = 0;
    this.inWaterSince = 0;
    this.escaping = false;
    this.lastEscape = 0;
    this.pillaring = false;
    this.stats = { autoJumps: 0, swims: 0, escapes: 0, pillars: 0, gapJumps: 0 };
  }

  attach(bot) {
    this.detach();
    this.bot = bot;
    this._tick = () => {
      try {
        this.onTick();
      } catch (e) {
        this.brain.log.debug(`mobility: ${e.message}`);
      }
    };
    bot.on('physicsTick', this._tick);
  }

  detach() {
    if (this.bot && this._tick) this.bot.removeListener('physicsTick', this._tick);
    this.bot = null;
    this._tick = null;
    this.escaping = false;
    this.pillaring = false;
  }

  // ----------------------------------------------------------------- مساعدات
  solid(b) {
    return !!b && b.boundingBox === 'block';
  }
  liquid(b) {
    return !!b && (b.name === 'water' || b.name === 'lava' || b.name === 'flowing_water' || b.name === 'flowing_lava' || b.name === 'bubble_column');
  }
  free(b) {
    return !b || b.name === 'air' || b.name === 'cave_air' || b.name === 'void_air' || (b.boundingBox === 'empty' && !this.liquid(b));
  }
  forwardVec(bot) {
    const yaw = bot.entity.yaw;
    return new Vec3(-Math.sin(yaw), 0, -Math.cos(yaw));
  }

  // ----------------------------------------------------------------- كل تكّة فيزياء
  onTick() {
    const bot = this.bot;
    const e = bot?.entity;
    if (!bot || !e || !this.brain.connected) return;
    this.handleWater(bot, e);
    this.handleAutoJump(bot, e);
    if (this.jumpTicks > 0) {
      this.jumpTicks--;
      if (this.jumpTicks === 0 && !e.isInWater && !e.isInLava) bot.setControlState('jump', false);
    }
  }

  /** سباحة: ابقَ طافياً وتوجّه لليابسة */
  handleWater(bot, e) {
    const inWater = !!e.isInWater || this.liquid(bot.blockAt(e.position));
    if (!inWater) {
      if (this.inWaterSince) {
        this.inWaterSince = 0;
        if (this.jumpTicks === 0) bot.setControlState('jump', false);
      }
      return;
    }
    const now = Date.now();
    if (!this.inWaterSince) this.inWaterSince = now;
    const head = bot.blockAt(e.position.offset(0, 1.62, 0));
    const headUnder = this.liquid(head);
    const wantsDive = this.brain.currentCtx?.allowDive;
    // «قفز» داخل الماء = اسبح للأعلى (يمنع الغرق ويُبقي البوت طافياً)
    if (!wantsDive && (headUnder || now - this.inWaterSince > 700)) {
      bot.setControlState('jump', true);
      this.stats.swims++;
    }
    // لا يتحرك المسار؟ اسبح نحو أقرب شاطئ
    const idle = !bot.pathfinder?.isMoving?.();
    if (idle && now - this.inWaterSince > 2500 && !this.escaping && now - this.lastEscape > 4000) {
      this.escapeLiquid(bot).catch(() => {});
    }
  }

  async escapeLiquid(bot) {
    this.escaping = true;
    this.lastEscape = Date.now();
    this.stats.escapes++;
    try {
      const shore = bot
        .findBlocks({ matching: (b) => this.solid(b) && !this.liquid(b), maxDistance: 16, count: 60 })
        .find((p) => this.free(bot.blockAt(p.offset(0, 1, 0))) && this.free(bot.blockAt(p.offset(0, 2, 0))));
      if (shore) {
        this.brain.log.event(`🏊 أسبح نحو اليابسة ${shore}`);
        bot.pathfinder.setGoal(new goals.GoalNear(shore.x, shore.y + 1, shore.z, 1));
        for (let i = 0; i < 80 && bot.entity?.isInWater; i++) await sleepMs(250);
        if (!this.brain.current) bot.pathfinder.setGoal(null);
      } else {
        bot.look(Math.random() * Math.PI * 2, 0, true);
        bot.setControlState('forward', true);
        bot.setControlState('sprint', true);
        await sleepMs(2500);
        bot.setControlState('forward', false);
        bot.setControlState('sprint', false);
      }
    } finally {
      this.escaping = false;
    }
  }

  /** قفز تلقائي عند الاصطدام ببلوك أمامي يمكن تخطيه */
  handleAutoJump(bot, e) {
    if (!e.onGround || this.jumpTicks > 0) return;
    if (!(bot.controlState.forward || bot.pathfinder?.isMoving?.())) return;
    if (!e.isCollidedHorizontally) return;
    const f = this.forwardVec(bot);
    const feet = e.position.floored();
    const ahead = feet.offset(Math.round(f.x), 0, Math.round(f.z));
    const b0 = bot.blockAt(ahead);
    const b1 = bot.blockAt(ahead.offset(0, 1, 0));
    const b2 = bot.blockAt(ahead.offset(0, 2, 0));
    const roof = bot.blockAt(feet.offset(0, 2, 0));
    if (this.solid(b0) && this.free(b1) && this.free(b2) && this.free(roof)) {
      bot.setControlState('jump', true);
      this.jumpTicks = 6;
      this.stats.autoJumps++;
    }
  }

  // ----------------------------------------------------------------- مهارات حركة صريحة
  /** قفزة باركور سريعة للأمام (لعبور فجوة بعرض 1-3 بلوكات) */
  async gapJump(ctx) {
    const bot = ctx.bot;
    bot.setControlState('sprint', true);
    bot.setControlState('forward', true);
    await sleepMs(150);
    bot.setControlState('jump', true);
    this.stats.gapJumps++;
    await sleepMs(600);
    bot.clearControlStates();
  }

  /** خروج من حفرة/مكان مغلق: عمود بلوكات إن وُجدت، وإلا درج حفر */
  async climbOut(ctx) {
    const bot = ctx.bot;
    if (this.pillaring) return false;
    this.pillaring = true;
    try {
      const startY = Math.floor(bot.entity.position.y);
      const pick = bot.inventory.items().find((it) => /_pickaxe$/.test(it.name));
      const blk = bot.inventory.items().find((it) => PILLAR_BLOCKS.includes(it.name));
      if (blk) {
        for (let i = 0; i < 6; i++) {
          await ctx.check();
          const here = bot.entity.position.floored();
          const roof = bot.blockAt(here.offset(0, 2, 0));
          if (roof && this.solid(roof) && roof.diggable) {
            if (pick) await bot.equip(pick, 'hand').catch(() => {});
            await bot.dig(roof, true).catch(() => {});
          }
          await bot.equip(blk, 'hand').catch(() => {});
          const under0 = bot.blockAt(here.offset(0, -1, 0));
          bot.setControlState('jump', true);
          await sleepMs(280);
          try {
            if (under0 && this.solid(under0)) await bot.placeBlock(under0, new Vec3(0, 1, 0));
          } catch {
            /* تجاهل */
          }
          bot.setControlState('jump', false);
          await sleepMs(200);
          this.stats.pillars++;
          if (bot.entity.position.y - startY >= 3) break;
        }
        if (bot.entity.position.y - startY >= 1) return true;
      }
      if (pick) await bot.equip(pick, 'hand').catch(() => {});
      const f = this.forwardVec(bot);
      for (let i = 0; i < 6; i++) {
        await ctx.check();
        const base = bot.entity.position.floored();
        const step = base.offset(Math.round(f.x), 0, Math.round(f.z));
        for (const dy of [2, 1, 0]) {
          const b = bot.blockAt(step.offset(0, dy, 0));
          if (b && this.solid(b) && b.diggable) await bot.dig(b, true).catch(() => {});
        }
        bot.setControlState('forward', true);
        bot.setControlState('jump', true);
        await sleepMs(450);
        bot.clearControlStates();
        if (bot.entity.position.y - startY >= 2) return true;
      }
      return bot.entity.position.y - startY >= 1;
    } finally {
      bot.clearControlStates();
      this.pillaring = false;
    }
  }
}

module.exports = { Mobility };
