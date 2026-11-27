'use strict';
/**
 * الذاكرة الدائمة للبوت: الأماكن، الدروس المستفادة، الوفيات، إحصاءات نجاح
 * الاستراتيجيات (تعلّم بالتجربة)، والمهارات التي ولّدها البوت بنفسه.
 */
const fs = require('fs');
const path = require('path');
const { DATA_DIR } = require('./config');

const FILE = path.join(DATA_DIR, 'memory.json');

const blank = () => ({
  locations: {}, // name -> {x,y,z,dim,ts}
  strategies: {}, // skill -> { variant -> {ok, fail, ms} }
  lessons: [], // {ts, kind, text}
  deaths: [], // {ts, cause, pos, dim}
  dangerZones: [], // {x,y,z,dim,r,ts,why}
  facts: {}, // معلومات عامة يتعلمها
  players: {}, // اسم -> {firstSeen, lastSeen, trusted}
  learnedSkills: {}, // name -> {description, code, ok, fail, createdAt}
  stats: { tasksDone: 0, tasksFailed: 0, deaths: 0, blocksMined: 0, mobsKilled: 0, itemsCrafted: 0, sessions: 0, playtimeMs: 0 },
  explored: {}, // "cx,cz,dim" -> ts
  blacklist: [], // مواقع بلوكات يصعب الوصول إليها {x,y,z,dim,until}
});

let data = blank();
try {
  data = { ...blank(), ...JSON.parse(fs.readFileSync(FILE, 'utf8')) };
  data.stats = { ...blank().stats, ...data.stats };
} catch {
  /* ذاكرة جديدة */
}

let timer = null;
function save(now = false) {
  clearTimeout(timer);
  const doSave = () => {
    try {
      const tmp = FILE + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, FILE);
    } catch (e) {
      console.error('memory save failed', e.message);
    }
  };
  if (now) doSave();
  else timer = setTimeout(doSave, 1500);
}

const memory = {
  data,
  save,

  // ---------- أماكن ----------
  setLocation(name, pos, dim = 'overworld') {
    data.locations[name.toLowerCase()] = { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), dim, ts: Date.now() };
    save();
  },
  getLocation(name) {
    return data.locations[String(name).toLowerCase()] || null;
  },
  removeLocation(name) {
    delete data.locations[String(name).toLowerCase()];
    save();
  },

  // ---------- دروس ----------
  addLesson(kind, text) {
    const last = data.lessons[data.lessons.length - 1];
    if (last && last.text === text) {
      last.count = (last.count || 1) + 1;
      last.ts = Date.now();
    } else {
      data.lessons.push({ ts: Date.now(), kind, text, count: 1 });
    }
    if (data.lessons.length > 200) data.lessons.splice(0, data.lessons.length - 200);
    save();
  },
  recentLessons(n = 6) {
    return data.lessons.slice(-n);
  },

  // ---------- وفيات ومناطق خطرة ----------
  addDeath(cause, pos, dim) {
    data.deaths.push({ ts: Date.now(), cause, pos: pos ? { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) } : null, dim });
    if (data.deaths.length > 100) data.deaths.shift();
    data.stats.deaths++;
    if (pos) this.addDangerZone(pos, dim, 12, cause);
    save();
  },
  addDangerZone(pos, dim, r, why) {
    data.dangerZones.push({ x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z), dim, r, why, ts: Date.now() });
    if (data.dangerZones.length > 60) data.dangerZones.shift();
    save();
  },
  inDangerZone(pos, dim) {
    const now = Date.now();
    return data.dangerZones.find(
      (z) => z.dim === dim && now - z.ts < 6 * 3600e3 && Math.hypot(z.x - pos.x, z.y - pos.y, z.z - pos.z) < z.r,
    );
  },

  // ---------- قائمة سوداء للبلوكات ----------
  blacklistBlock(pos, dim, ms = 5 * 60e3) {
    data.blacklist.push({ x: pos.x, y: pos.y, z: pos.z, dim, until: Date.now() + ms });
    if (data.blacklist.length > 300) data.blacklist.shift();
  },
  isBlacklisted(pos, dim) {
    const now = Date.now();
    data.blacklist = data.blacklist.filter((b) => b.until > now);
    return data.blacklist.some((b) => b.dim === dim && b.x === pos.x && b.y === pos.y && b.z === pos.z);
  },

  // ---------- تعلّم الاستراتيجيات (epsilon-greedy) ----------
  recordOutcome(skill, variant, ok, ms = 0) {
    const s = (data.strategies[skill] ||= {});
    const v = (s[variant] ||= { ok: 0, fail: 0, ms: 0 });
    if (ok) v.ok++;
    else v.fail++;
    v.ms = v.ms ? v.ms * 0.8 + ms * 0.2 : ms;
    save();
  },
  chooseVariant(skill, variants, epsilon = 0.15) {
    const s = data.strategies[skill] || {};
    if (Math.random() < epsilon) return variants[Math.floor(Math.random() * variants.length)];
    let best = variants[0];
    let bestScore = -Infinity;
    for (const v of variants) {
      const st = s[v] || { ok: 0, fail: 0, ms: 0 };
      // نسبة نجاح مع تفاؤل للمجهول (Laplace smoothing) وعقوبة زمن صغيرة
      const score = (st.ok + 1) / (st.ok + st.fail + 2) - Math.min(st.ms / 600000, 0.2);
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    }
    return best;
  },

  // ---------- مهارات مولّدة ----------
  saveLearnedSkill(name, rec) {
    data.learnedSkills[name] = { ...(data.learnedSkills[name] || { ok: 0, fail: 0, createdAt: Date.now() }), ...rec };
    save();
  },

  // ---------- استكشاف ----------
  markExplored(x, z, dim) {
    data.explored[`${Math.floor(x / 32)},${Math.floor(z / 32)},${dim}`] = Date.now();
  },
  wasExplored(x, z, dim) {
    return !!data.explored[`${Math.floor(x / 32)},${Math.floor(z / 32)},${dim}`];
  },

  inc(stat, n = 1) {
    data.stats[stat] = (data.stats[stat] || 0) + n;
    save();
  },
  setFact(k, v) {
    data.facts[k] = v;
    save();
  },
};

process.on('exit', () => save(true));
module.exports = memory;
