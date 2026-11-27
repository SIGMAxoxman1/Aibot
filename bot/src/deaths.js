'use strict';
/**
 * DeathTracker: يعرف «من/ما الذي قتل البوت».
 * المصادر (بترتيب الموثوقية):
 *   1) رسالة الموت التي يبثها السيرفر (مثل: "AIPlayer was slain by Zombie")
 *   2) آخر ضرر تلقّاه البوت: من ضربه (entitySwingArm) أو أقرب وحش/سهم/لاعب
 *   3) حالة البقاء (حمم/غرق/نار) أو السقوط
 */
const { MOBS } = require('./knowledge/mobs');

const AR_CAUSE = {
  fall: 'سقطت من مكان مرتفع',
  lava: 'احترقت في الحمم',
  fire: 'احترقت بالنار',
  drown: 'غرقت في الماء',
  starve: 'متّ من الجوع',
  suffocate: 'اختنقت داخل بلوك',
  explosion: 'انفجار',
  cactus: 'شوك الصبار',
  void: 'سقطت في الفراغ',
  magic: 'سحر/جرعة',
  wither: 'تأثير الويذر',
  freeze: 'تجمّدت من البرد',
  lightning: 'صاعقة',
  unknown: 'سبب غير معروف',
};

// أنماط رسائل الموت الإنجليزية (بعد اسم اللاعب)
const PATTERNS = [
  [/^was (?:slain|killed|pummeled|squashed|impaled|skewered|stung|mauled|speared) (?:to death )?by (.+?)(?: using .+)?$/i, 'melee'],
  [/^was shot by (.+?)(?: using .+)?$/i, 'ranged'],
  [/^was fireballed by (.+?)(?: using .+)?$/i, 'ranged'],
  [/^was blown up by (.+?)(?: using .+)?$/i, 'explosion'],
  [/^was burned to a crisp whilst fighting (.+)$/i, 'fire'],
  [/^walked into (?:fire|a cactus) whilst (?:trying to escape|fighting) (.+)$/i, 'fire'],
  [/^was doomed to fall by (.+)$/i, 'fall'],
  [/^was struck by lightning/i, 'lightning'],
  [/^was killed by magic/i, 'magic'],
  [/^tried to swim in lava/i, 'lava'],
  [/^fell from a high place|^hit the ground too hard|^fell off|^fell out of the water|^was doomed to fall|^fell while climbing/i, 'fall'],
  [/^fell out of the world|^didn't want to live in the same world/i, 'void'],
  [/^drowned/i, 'drown'],
  [/^starved to death/i, 'starve'],
  [/^suffocated in a wall/i, 'suffocate'],
  [/^burned to death|^went up in flames|^walked into fire/i, 'fire'],
  [/^was pricked to death|^walked into a cactus/i, 'cactus'],
  [/^blew up|^was blown up/i, 'explosion'],
  [/^withered away/i, 'wither'],
  [/^froze to death/i, 'freeze'],
];

function textOf(c) {
  if (!c) return '';
  if (typeof c === 'string') return c;
  let out = c.text || '';
  if (c.translate && !out) out = String(c.translate).split('.').pop();
  for (const e of c.extra || []) out += textOf(e);
  return out;
}

class DeathTracker {
  constructor(brain) {
    this.brain = brain;
    this.bot = null;
    this.swings = new Map(); // entity id -> time
    this.lastHurt = null;
    this.deathMsg = null;
    this.handlers = [];
  }

  attach(bot) {
    this.detach();
    this.bot = bot;
    const on = (ev, fn) => {
      bot.on(ev, fn);
      this.handlers.push([ev, fn]);
    };
    on('entitySwingArm', (e) => {
      if (!e) return;
      this.swings.set(e.id, Date.now());
      if (this.swings.size > 200) {
        const now = Date.now();
        for (const [id, t] of this.swings) if (now - t > 5000) this.swings.delete(id);
      }
    });
    on('entityHurt', (e) => {
      if (e === bot.entity) this.recordHurt();
    });
    on('messagestr', (msg, _pos, json) => this.onMessage(msg, json));
  }

  detach() {
    if (this.bot) for (const [ev, fn] of this.handlers) this.bot.removeListener(ev, fn);
    this.handlers = [];
    this.bot = null;
  }

  name(e) {
    if (!e) return null;
    if (e.type === 'player') return e.username || e.name;
    return e.displayName || e.name || null;
  }

  arName(raw) {
    if (!raw) return null;
    const key = String(raw).toLowerCase().replace(/\s+/g, '_').replace(/^entity\.minecraft\./, '');
    return MOBS[key]?.ar || raw;
  }

  recordHurt() {
    const bot = this.bot;
    if (!bot?.entity) return;
    const me = bot.entity.position;
    const now = Date.now();
    let best = null;
    let bestScore = Infinity;
    for (const e of Object.values(bot.entities)) {
      if (e === bot.entity || !e.position) continue;
      const d = me.distanceTo(e.position);
      if (d > 28) continue;
      const nm = String(e.name || '').toLowerCase();
      const prof = MOBS[nm];
      const isPlayer = e.type === 'player';
      const hostile = isPlayer || !!(prof && (prof.hostile || prof.tactic === 'avoid'));
      if (!hostile) continue;
      const swung = now - (this.swings.get(e.id) || 0) < 1000;
      let score = d;
      if (swung && d <= 6) score -= 20; // ضربني الآن
      else if (prof?.tactic === 'ranged' && d <= 24) score -= 4;
      else if (nm === 'creeper' && d <= 7) score -= 8;
      else if (d > 8) continue;
      if (score < bestScore) {
        bestScore = score;
        best = { e, d, swung, prof };
      }
    }
    const h = { t: now, hp: bot.health, killer: null, kind: null, entityName: null };
    if (best) {
      h.entityName = this.name(best.e);
      h.kind = best.e.type === 'player' ? 'player' : best.prof?.tactic === 'ranged' ? 'ranged' : best.e.name === 'creeper' ? 'explosion' : 'melee';
      h.killer = h.entityName;
      h.dist = Math.round(best.d * 10) / 10;
    }
    this.lastHurt = h;
  }

  onMessage(msg, json) {
    const bot = this.bot;
    if (!bot) return;
    const me = bot.username;
    let line = String(msg || '').trim();
    if (!line) return;
    const tr = json?.translate || json?.json?.translate;
    if (tr && String(tr).startsWith('death.')) {
      const w = json.with || json.json?.with || [];
      if (textOf(w[0]) === me) {
        const killer = w[1] ? textOf(w[1]) : null;
        const kind = /attack\.(mob|player)/.test(tr) ? 'melee' : /arrow|trident|fireball|thrown/.test(tr) ? 'ranged' : /explosion/.test(tr) ? 'explosion' : /fall/.test(tr) ? 'fall' : /lava/.test(tr) ? 'lava' : /drown/.test(tr) ? 'drown' : /starve/.test(tr) ? 'starve' : /onFire|inFire/.test(tr) ? 'fire' : 'unknown';
        this.deathMsg = { t: Date.now(), text: line, killer, kind };
        return;
      }
    }
    // نص إنجليزي صريح يبدأ باسم البوت
    if (!line.toLowerCase().startsWith(me.toLowerCase() + ' ')) {
      const m = line.match(/^(?:\[[^\]]*\]\s*)*(.+)$/);
      line = m ? m[1] : line;
      if (!line.toLowerCase().startsWith(me.toLowerCase() + ' ')) return;
    }
    const rest = line.slice(me.length).trim();
    for (const [re, kind] of PATTERNS) {
      const m = rest.match(re);
      if (m) {
        this.deathMsg = { t: Date.now(), text: line, killer: m[1] || null, kind };
        return;
      }
    }
  }

  /** يُستدعى بعد حدث الموت بقليل ليجمع كل الأدلة */
  explain() {
    const now = Date.now();
    const bot = this.bot;
    const dm = this.deathMsg && now - this.deathMsg.t < 8000 ? this.deathMsg : null;
    const hurt = this.lastHurt && now - this.lastHurt.t < 8000 ? this.lastHurt : null;
    const surv = this.brain.survival;
    let killer = null;
    let kind = 'unknown';
    let source = 'guess';
    if (dm) {
      killer = dm.killer || null;
      kind = dm.kind;
      source = 'server';
      if (!killer && hurt?.killer && ['melee', 'ranged', 'explosion', 'unknown'].includes(kind)) {
        killer = hurt.killer;
        if (kind === 'unknown') kind = hurt.kind || kind;
      }
    } else if (hurt?.killer) {
      killer = hurt.killer;
      kind = hurt.kind;
      source = 'damage';
    } else if (surv?.mode === 'hazard' && surv.reason) {
      kind = surv.reason === 'drown' ? 'drown' : surv.reason;
      source = 'hazard';
    } else if (bot?.entity && bot.entity.velocity.y < -0.8) {
      kind = 'fall';
    }
    const killerAr = killer ? this.arName(killer) : null;
    let ar;
    if (killerAr && ['melee', 'ranged', 'player', 'unknown'].includes(kind)) ar = kind === 'ranged' ? `قتلني ${killerAr} بالسهام` : `قتلني ${killerAr}`;
    else if (killerAr && kind === 'explosion') ar = `انفجر بي ${killerAr}`;
    else if (killerAr) ar = `${AR_CAUSE[kind] || 'مت'} (بسبب ${killerAr})`;
    else ar = AR_CAUSE[kind] || AR_CAUSE.unknown;
    const res = { cause: ar, killer: killer || null, killerAr: killerAr || null, kind, source, raw: dm?.text || null, at: now, dist: hurt?.dist };
    this.deathMsg = null;
    this.lastHurt = null;
    return res;
  }
}

module.exports = { DeathTracker, AR_CAUSE };
