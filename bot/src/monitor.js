'use strict';
/**
 * المراقب الذاتي: يراقب التقدم والتعثر وتجمّد المهام وصحة الحلقة الرئيسية،
 * ويعالج المشاكل تلقائياً (تحرير التعثر بمستويات متدرجة)، ويجري مراجعة دورية
 * يتعلم منها دروساً تُحفظ في الذاكرة.
 */
const { Vec3 } = require('vec3');
const { goals } = require('mineflayer-pathfinder');
const { sleepMs } = require('./ctx');
const llm = require('./llm');

class Monitor {
  constructor(brain) {
    this.brain = brain;
    this.samples = [];
    this.timer = null;
    this.reviewTimer = null;
    this.startedAt = Date.now();
    this.lag = 0;
    this._lastTick = Date.now();
    this.stuckEvents = 0;
    this.stalls = 0;
    this.lastReview = null;
  }

  start() {
    this.timer = setInterval(() => this.tick(), 1000);
    this.reviewTimer = setInterval(() => this.review().catch(() => {}), 5 * 60e3);
    this.timer.unref?.();
    this.reviewTimer.unref?.();
  }

  tick() {
    const now = Date.now();
    this.lag = Math.max(0, now - this._lastTick - 1000);
    this._lastTick = now;
    const b = this.brain;
    if (!b.connected || !b.bot?.entity) {
      this.samples = [];
      return;
    }
    if (b.mem) b.mem.data.stats.playtimeMs += 1000;
    const ctx = b.currentCtx;
    const pos = b.bot.entity.position;
    this.samples.push({ t: now, pos: pos.clone() });
    if (this.samples.length > 12) this.samples.shift();
    if (!ctx || ctx.cancelled || b.reflex.active) return;

    // ---- تعثر أثناء التنقل
    const pf = b.bot.pathfinder;
    const moving = pf.isMoving?.() && !pf.isMining?.() && !pf.isBuilding?.();
    if (moving && this.samples.length >= 5) {
      const old = this.samples[this.samples.length - 5];
      const moved = old.pos.distanceTo(pos);
      if (moved < 0.6 && now - old.t >= 4000) {
        ctx.stuckLevel = (ctx.stuckLevel || 0) + 1;
        this.stuckEvents++;
        b.log.warn(`⚠️ أنا عالق (مستوى ${ctx.stuckLevel}) — أحاول التحرر`);
        this.samples = [];
        ctx._stuckRej?.(Object.assign(new Error('stuck'), { name: 'Stuck' }));
      }
    }

    // ---- مهمة متجمدة بلا تقدم
    if (now - ctx.lastProgress > 150000) {
      this.stalls++;
      b.log.warn(`⏱️ المهمة "${ctx.task.name}" بلا تقدم منذ ${Math.round((now - ctx.lastProgress) / 1000)}ث — أوقفها`);
      b.mem.addLesson('monitor', `مهمة ${ctx.task.name} توقفت بلا تقدم (${ctx.note})`);
      ctx.cancel('stalled');
    }
  }

  /** تحرير التعثر بمستويات متصاعدة */
  async unstuck(ctx, level = 1) {
    const bot = this.brain.bot;
    if (!bot?.entity) return;
    const mem = this.brain.mem;
    mem.addLesson('stuck', `تعثرت قرب ${Math.floor(bot.entity.position.x)},${Math.floor(bot.entity.position.y)},${Math.floor(bot.entity.position.z)} (مستوى ${level})`);
    try {
      bot.pathfinder.stop();
      const mob = this.brain.mobility;
      switch (Math.min(level, 5)) {
        case 0:
        case 1: {
          // قفزة بسيطة مع خطوة جانبية لتجاوز حافة/بلوك
          bot.setControlState('jump', true);
          bot.setControlState('forward', true);
          bot.setControlState(['left', 'right'][Math.floor(Math.random() * 2)], true);
          await sleepMs(600);
          break;
        }
        case 2: {
          // قفزة ركض (باركور) باتجاه الهدف إن وُجد وإلا للأمام
          const g = bot.pathfinder.goal;
          if (g && typeof g.x === 'number' && typeof g.z === 'number') await bot.lookAt(new Vec3(g.x + 0.5, bot.entity.position.y + 1.6, g.z + 0.5), true).catch(() => {});
          if (mob) await mob.gapJump(ctx);
          else {
            bot.setControlState('sprint', true);
            bot.setControlState('forward', true);
            bot.setControlState('jump', true);
            await sleepMs(700);
          }
          break;
        }
        case 3: {
          // اكسر ما أمامك (بلوكان: القدمين والرأس)
          const dir = new Vec3(-Math.sin(bot.entity.yaw), 0, -Math.cos(bot.entity.yaw));
          const base = bot.entity.position.floored();
          for (const dy of [1, 0]) {
            const b = bot.blockAt(base.offset(Math.round(dir.x), dy, Math.round(dir.z)));
            if (b && b.diggable && b.boundingBox === 'block') await bot.dig(b, true).catch(() => {});
          }
          bot.setControlState('forward', true);
          bot.setControlState('jump', true);
          await sleepMs(500);
          break;
        }
        case 4: {
          // اخرج من الحفرة: عمود بلوكات أو درج حفر
          bot.clearControlStates();
          if (mob) await mob.climbOut(ctx).catch(() => {});
          break;
        }
        default: {
          // آخر الحلول: اتجاه عشوائي بالكامل
          bot.look(Math.random() * Math.PI * 2, 0, true);
          bot.setControlState('forward', true);
          bot.setControlState('sprint', true);
          bot.setControlState('jump', true);
          await sleepMs(1200);
          break;
        }
      }
    } finally {
      bot.clearControlStates();
    }
    if (level >= 3) ctx.mem?.addDangerZone?.(bot.entity.position, ctx.dim, 3, 'stuck');
  }

  metrics() {
    const m = this.brain.mem.data.stats;
    return {
      uptimeSec: Math.round((Date.now() - this.startedAt) / 1000),
      lagMs: this.lag,
      stuckEvents: this.stuckEvents,
      stalls: this.stalls,
      ...m,
      lastReview: this.lastReview,
    };
  }

  /** مراجعة ذاتية: يحلل الإخفاقات ويستخلص دروساً (بالنموذج المحلي إن وُجد) */
  async review() {
    const b = this.brain;
    const hist = b.history.slice(-30);
    const failed = hist.filter((h) => h.status === 'failed');
    if (!hist.length) return;
    const byCode = {};
    for (const f of failed) byCode[f.errorCode || 'unknown'] = (byCode[f.errorCode || 'unknown'] || 0) + 1;
    const summary = `tasks=${hist.length} failed=${failed.length} codes=${JSON.stringify(byCode)} deaths=${b.mem.data.stats.deaths} stuck=${this.stuckEvents}. Recent failures: ${failed
      .slice(-4)
      .map((f) => `${f.name}:${f.error}`)
      .join(' | ')}`;
    let lesson = null;
    if (failed.length >= 2 && llm.ready()) {
      lesson = await llm.reflect(summary).catch(() => null);
    }
    if (!lesson && failed.length >= 3) {
      const top = Object.entries(byCode).sort((a, c) => c[1] - a[1])[0];
      lesson = `أكثر خطأ تكراراً: ${top[0]} (${top[1]}×) — سأغيّر الاستراتيجية عند تكراره`;
    }
    this.lastReview = { ts: Date.now(), summary: summary.slice(0, 300), lesson };
    if (lesson) {
      b.mem.addLesson('review', lesson);
      b.log.info(`🧠 درس مستفاد: ${lesson}`);
    }
  }
}

module.exports = { Monitor, goals };
