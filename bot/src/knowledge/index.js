'use strict';
/**
 * Knowledge: طبقة معرفة شاملة فوق minecraft-data (كل البلوكات، العناصر، الوصفات،
 * الكيانات، الأطعمة، السحر، مخططات الغنائم) + جداول الصهر + حسابات التكلفة.
 */
const minecraftData = require('minecraft-data');
const { ITEMS, MATERIALS, TOOL_TYPES, MOB_ALIASES } = require('./aliases');
const mobs = require('./mobs');
const guide = require('./guide');

const norm = guide.normalize;
const mapNorm = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [norm(k.replace(/_/g, ' ')), v]));
const A_ITEMS = mapNorm(ITEMS);
const A_MATS = mapNorm(MATERIALS);
const A_TOOLS = mapNorm(TOOL_TYPES);
const A_MOBS = mapNorm(MOB_ALIASES);

const SMELT = {
  raw_iron: 'iron_ingot', iron_ore: 'iron_ingot', deepslate_iron_ore: 'iron_ingot',
  raw_gold: 'gold_ingot', gold_ore: 'gold_ingot', deepslate_gold_ore: 'gold_ingot',
  raw_copper: 'copper_ingot', copper_ore: 'copper_ingot', deepslate_copper_ore: 'copper_ingot',
  sand: 'glass', red_sand: 'glass', cobblestone: 'stone', stone: 'smooth_stone', clay_ball: 'brick', netherrack: 'nether_brick',
  cobbled_deepslate: 'deepslate', clay: 'terracotta', quartz: 'smooth_quartz', kelp: 'dried_kelp',
  beef: 'cooked_beef', porkchop: 'cooked_porkchop', chicken: 'cooked_chicken', mutton: 'cooked_mutton', rabbit: 'cooked_rabbit',
  cod: 'cooked_cod', salmon: 'cooked_salmon', potato: 'baked_potato', ancient_debris: 'netherite_scrap',
  coal_ore: 'coal', diamond_ore: 'diamond', lapis_ore: 'lapis_lazuli', redstone_ore: 'redstone', emerald_ore: 'emerald',
  oak_log: 'charcoal', birch_log: 'charcoal', spruce_log: 'charcoal', jungle_log: 'charcoal', acacia_log: 'charcoal', dark_oak_log: 'charcoal', cherry_log: 'charcoal', mangrove_log: 'charcoal',
};
const FUELS = ['charcoal', 'coal', 'coal_block', 'blaze_rod', 'oak_planks', 'spruce_planks', 'birch_planks', 'jungle_planks', 'acacia_planks', 'dark_oak_planks', 'oak_log', 'birch_log', 'spruce_log', 'jungle_log', 'acacia_log', 'dark_oak_log', 'stick'];
const BAD_FOOD = new Set(['rotten_flesh', 'spider_eye', 'pufferfish', 'poisonous_potato', 'chorus_fruit', 'suspicious_stew', 'raw_chicken', 'chicken']);
const TIER = { wooden: 1, golden: 1, stone: 2, iron: 3, diamond: 4, netherite: 5 };

class Knowledge {
  constructor(version) {
    this.setVersion(version);
  }

  setVersion(version) {
    this.version = version;
    this.mc = minecraftData(version);
    this._recipeCache = new Map();
    this._costCache = new Map();
    this._blockSrc = null;
    this._mobSrc = null;
    this.smelt = SMELT;
    this.fuels = FUELS;
    this.mobs = mobs;
  }

  // ------------------------------------------------------------------ أسماء
  item(name) {
    return this.mc.itemsByName[name] || null;
  }
  block(name) {
    return this.mc.blocksByName[name] || null;
  }
  has(name) {
    return !!(this.item(name) || this.block(name));
  }
  display(name) {
    const i = this.item(name) || this.block(name) || this.mc.entitiesByName[name];
    return i ? i.displayName : name;
  }

  /** يحوّل نصاً (عربي/إنجليزي) إلى اسم عنصر صحيح، أو null */
  resolveItem(text) {
    if (!text) return null;
    let t = String(text).trim().toLowerCase();
    const direct = t.replace(/\s+/g, '_');
    if (this.item(direct)) return direct;
    if (this.block(direct) && this.item(direct)) return direct;
    const n = norm(t).replace(/^ال(?=\S{3,})/, '');
    const nFull = norm(t);

    // ارتباط مركب: مادة + نوع أداة (معول حديد / iron pickaxe / pickaxe iron)
    const comp = this._resolveCompound(nFull);
    if (comp) return comp;

    if (A_ITEMS[nFull]) return this._ensureItem(A_ITEMS[nFull]);
    if (A_ITEMS[n]) return this._ensureItem(A_ITEMS[n]);
    for (const w of nFull.split(/\s+/)) {
      const ww = w.replace(/^ال(?=\S{3,})/, '');
      if (A_ITEMS[w]) return this._ensureItem(A_ITEMS[w]);
      if (A_ITEMS[ww]) return this._ensureItem(A_ITEMS[ww]);
    }
    // اسم العرض الإنجليزي
    const lower = t.replace(/_/g, ' ');
    const byDisplay = this.mc.itemsArray.find((i) => i.displayName.toLowerCase() === lower);
    if (byDisplay) return byDisplay.name;
    // جمع إنجليزي بسيط (diamonds, logs)
    const sing = direct.replace(/s$/, '');
    if (this.item(sing)) return sing;
    if (direct === 'wood' || direct === 'logs') return 'oak_log';
    if (direct === 'planks' || direct === 'plank') return 'oak_planks';
    if (direct === 'iron') return 'iron_ingot';
    if (direct === 'gold') return 'gold_ingot';
    if (direct === 'copper') return 'copper_ingot';
    if (direct === 'stone') return 'cobblestone';
    if (direct === 'bed') return 'white_bed';
    if (direct === 'food') return 'cooked_beef';
    if (direct === 'wool') return 'white_wool';
    // بحث جزئي في الاسم
    const partial = this.mc.itemsArray.find((i) => i.name.includes(direct));
    if (partial && direct.length >= 4) return partial.name;
    return null;
  }

  _ensureItem(name) {
    return this.item(name) ? name : null;
  }

  _resolveCompound(nText) {
    const words = nText.split(/\s+/).map((w) => w.replace(/^ال(?=\S{3,})/, ''));
    let mat = null;
    let type = null;
    const eng = nText.replace(/\s+/g, '_');
    // إنجليزي كامل
    for (const m of ['wooden', 'stone', 'iron', 'golden', 'diamond', 'netherite', 'leather', 'chainmail']) {
      if (nText.includes(m) || (m === 'wooden' && /\bwood\b/.test(nText)) || (m === 'golden' && /\bgold\b/.test(nText))) mat = mat || m;
    }
    for (const ty of ['pickaxe', 'axe', 'shovel', 'hoe', 'sword', 'helmet', 'chestplate', 'leggings', 'boots']) {
      if (new RegExp(`\\b${ty}\\b`).test(nText)) type = type || ty;
    }
    for (const w of words) {
      const w0 = nText.split(/\s+/)[words.indexOf(w)] || w;
      if (!mat && (A_MATS[w0] || A_MATS[w])) mat = A_MATS[w0] || A_MATS[w];
      if (!type && (A_TOOLS[w0] || A_TOOLS[w])) type = A_TOOLS[w0] || A_TOOLS[w];
    }
    // عبارات من كلمتين مثل "فاس تعدين"
    if (!type) {
      for (const [k, v] of Object.entries(A_TOOLS)) if (k.includes(' ') && nText.includes(k)) type = v;
    }
    if (type && !mat) {
      // "سيف" وحدها -> سيف حديد أفضل متاح: نترك للمخطط، لكن نعيد iron كافتراضي
      mat = ['helmet', 'chestplate', 'leggings', 'boots'].includes(type) ? 'iron' : 'stone';
      if (type === 'sword' || type === 'pickaxe' || type === 'axe') mat = 'iron';
    }
    if (type && mat) {
      if (mat === 'leather' && !['helmet', 'chestplate', 'leggings', 'boots'].includes(type)) return null;
      if (mat === 'leather') return this.item(`leather_${this._armorName(type)}`) ? `leather_${this._armorName(type)}` : null;
      const nm = `${mat}_${type}`;
      if (this.item(nm)) return nm;
      if (mat === 'chainmail' && this.item(`chainmail_${type}`)) return `chainmail_${type}`;
    }
    void eng;
    return null;
  }
  _armorName(t) {
    return t === 'chestplate' ? 'tunic' : t === 'leggings' ? 'pants' : t;
  }

  resolveMob(text) {
    if (!text) return null;
    const t = String(text).trim().toLowerCase().replace(/\s+/g, '_');
    if (this.mc.entitiesByName[t]) return t;
    const n = norm(text);
    if (A_MOBS[n]) return A_MOBS[n];
    const nn = n.replace(/^ال(?=\S{3,})/, '');
    if (A_MOBS[nn]) return A_MOBS[nn];
    const byAr = mobs.AR_TO_MOB[text.trim()];
    if (byAr) return byAr;
    const sing = t.replace(/s$/, '');
    if (this.mc.entitiesByName[sing]) return sing;
    return null;
  }

  // ------------------------------------------------------------------ وصفات
  /** قائمة وصفات مبسّطة: {ingredients:{name:count}, table:boolean, yields:number} */
  recipesFor(name) {
    if (this._recipeCache.has(name)) return this._recipeCache.get(name);
    const it = this.item(name);
    const out = [];
    if (it) {
      const raw = this.mc.recipes[it.id] || [];
      for (const r of raw) {
        const ing = {};
        let w = 0;
        let h = 0;
        const add = (id) => {
          if (id === null || id === undefined || id < 0) return;
          const nm = this.mc.items[id]?.name;
          if (nm) ing[nm] = (ing[nm] || 0) + 1;
        };
        if (r.inShape) {
          h = r.inShape.length;
          for (const row of r.inShape) {
            w = Math.max(w, row.length);
            row.forEach(add);
          }
        } else if (r.ingredients) {
          r.ingredients.forEach(add);
          w = h = r.ingredients.length > 4 ? 3 : 2;
        }
        const yields = r.result?.count || 1;
        out.push({ ingredients: ing, table: w > 2 || h > 2, yields, itemId: it.id });
      }
    }
    this._recipeCache.set(name, out);
    return out;
  }

  // ------------------------------------------------------------------ مصادر
  _buildSources() {
    this._blockSrc = {};
    this._mobSrc = {};
    for (const bl of this.mc.blockLootArray || []) {
      for (const d of bl.drops || []) {
        if (d.silkTouch) continue; // نحتاج الإسقاط العادي
        // بلوكات يصنعها اللاعب (مثل iron_block) ليست مصدراً طبيعياً
        if (d.item === bl.block && this.recipesFor(d.item).length > 0) continue;
        const avg = ((d.stackSizeRange?.[0] || 1) + (d.stackSizeRange?.[1] || 1)) / 2;
        const rate = (d.dropChance ?? 1) * avg;
        if (rate <= 0) continue;
        (this._blockSrc[d.item] ||= []).push({ block: bl.block, rate });
      }
    }
    for (const el of this.mc.entityLootArray || []) {
      for (const d of el.drops || []) {
        if ((d.dropChance ?? 1) < 0.2) continue;
        const prof = mobs.info(el.entity);
        if (prof && (prof.tactic === 'avoid' || prof.tactic === 'flee' || prof.danger >= 7)) continue;
        (this._mobSrc[d.item] ||= []).push({ mob: el.entity, rate: d.dropChance ?? 1 });
      }
    }
  }
  blockSourcesFor(itemName) {
    if (!this._blockSrc) this._buildSources();
    return (this._blockSrc[itemName] || []).filter((s) => this.block(s.block)?.diggable !== false && s.block !== 'air');
  }
  mobSourcesFor(itemName) {
    if (!this._mobSrc) this._buildSources();
    return this._mobSrc[itemName] || [];
  }
  smeltInputFor(itemName) {
    // أفضل مدخل: الأول في SMELT ينتج هذا العنصر (نفضّل raw_ على ore)
    const inputs = Object.entries(SMELT).filter(([, out]) => out === itemName).map(([i]) => i);
    inputs.sort((a, b) => (a.startsWith('raw_') ? -1 : 0) - (b.startsWith('raw_') ? -1 : 0));
    return inputs;
  }

  // ------------------------------------------------------------------ أدوات
  /** نوع الأداة الأنسب للبلوك */
  toolTypeFor(blockName) {
    const b = this.block(blockName);
    if (!b) return null;
    const m = String(b.material || '');
    if (m.includes('pickaxe') || m === 'rock') return 'pickaxe';
    if (m.includes('axe') || m === 'wood' || m === 'plant;mineable/axe') return 'axe';
    if (m.includes('shovel') || m === 'dirt' || m === 'sand') return 'shovel';
    if (m.includes('hoe')) return 'hoe';
    if (m.includes('sword') || m === 'web') return 'sword';
    if (m.includes('wool') || m === 'leaves') return 'shears';
    return null;
  }
  /** أدنى أداة مطلوبة لجمع البلوك (أسماء بدائل مرتبة بالجودة) أو null إن كان بلا شرط */
  requiredTools(blockName) {
    const b = this.block(blockName);
    if (!b || !b.harvestTools) return null;
    return Object.keys(b.harvestTools)
      .map((id) => this.mc.items[id]?.name)
      .filter(Boolean)
      .sort((x, y) => this.tierOf(x) - this.tierOf(y));
  }
  tierOf(toolName) {
    const p = String(toolName).split('_')[0];
    return TIER[p] || 0;
  }
  weaponDamage(name) {
    if (!name) return 1;
    const it = this.item(name);
    if (!it) return 1;
    const [mat, type] = name.split('_');
    const base = { wooden: 0, golden: 0, stone: 1, iron: 2, diamond: 3, netherite: 4 }[mat];
    if (type === 'sword') return 4 + (base ?? 0);
    if (type === 'axe') return 7 + (base ?? 0) * (mat === 'wooden' || mat === 'golden' ? 0 : 1) + (mat === 'iron' || mat === 'diamond' ? 2 : 0) - (mat === 'iron' ? 2 : mat === 'diamond' ? 2 : 0);
    if (type === 'pickaxe') return 2 + (base ?? 0);
    if (type === 'shovel') return 1.5 + (base ?? 0);
    if (name === 'trident') return 9;
    return 1;
  }
  armorPoints(name) {
    const t = {
      leather: [1, 3, 2, 1], chainmail: [2, 5, 4, 1], iron: [2, 6, 5, 2], golden: [2, 5, 3, 1], diamond: [3, 8, 6, 3], netherite: [3, 8, 6, 3], turtle: [2, 0, 0, 0],
    };
    const [mat, slot] = String(name).split('_');
    const arr = t[mat];
    if (!arr) return 0;
    return arr[['helmet', 'chestplate', 'leggings', 'boots'].indexOf(slot)] || 0;
  }
  isFood(name) {
    return !!this.mc.foodsByName[name];
  }
  isBadFood(name) {
    return BAD_FOOD.has(name);
  }

  // ------------------------------------------------------------------ تكلفة وخطة
  /** تكلفة نسبية للحصول على وحدة واحدة من العنصر (للمقارنة بين طرق الحصول) */
  cost(name, seen = new Set(), depth = 0) {
    if (this._costCache.has(name)) return this._costCache.get(name);
    if (depth > 9 || seen.has(name)) return Infinity;
    seen = new Set(seen).add(name);
    let best = Infinity;
    let how = null;

    for (const s of this.blockSourcesFor(name)) {
      const req = this.requiredTools(s.block);
      let pen = 0;
      if (req) pen = 1 + this.tierOf(req[0]) * 2;
      if (!this.item(name)) continue;
      const c = 2 / s.rate + pen;
      if (c < best) {
        best = c;
        how = { type: 'block', block: s.block };
      }
    }
    for (const m of this.mobSourcesFor(name)) {
      const c = 8 / m.rate;
      if (c < best) {
        best = c;
        how = { type: 'mob', mob: m.mob };
      }
    }
    for (const input of this.smeltInputFor(name)) {
      const c = 4 + this.cost(input, seen, depth + 1);
      if (c < best) {
        best = c;
        how = { type: 'smelt', input };
      }
    }
    for (const r of this.recipesFor(name)) {
      let c = 1 + (r.table ? 0.5 : 0);
      for (const [ing, n] of Object.entries(r.ingredients)) c += n * this.cost(ing, seen, depth + 1);
      c /= r.yields;
      if (c < best) {
        best = c;
        how = { type: 'craft', recipe: r };
      }
    }
    if (seen.size === 1 || best < Infinity) this._costCache.set(name, best);
    this._howCache ||= new Map();
    this._howCache.set(name, how);
    return best;
  }

  howToGet(name) {
    this.cost(name);
    return this._howCache?.get(name) || null;
  }

  /**
   * حساب الاحتياجات الكاملة لصنع عنصر: خطوات + مواد خام، مع خصم ما لدى البوت.
   * inv: {name: count}
   */
  requirements(name, count = 1, inv = {}) {
    const have = { ...inv };
    const raw = {};
    const steps = [];
    const visit = (n, need, depth = 0) => {
      if (depth > 10) return;
      const owned = have[n] || 0;
      const use = Math.min(owned, need);
      have[n] = owned - use;
      need -= use;
      if (need <= 0) return;
      const how = this.howToGet(n);
      if (!how) {
        raw[n] = (raw[n] || 0) + need;
        return;
      }
      if (how.type === 'craft') {
        const times = Math.ceil(need / how.recipe.yields);
        for (const [ing, k] of Object.entries(how.recipe.ingredients)) visit(ing, k * times, depth + 1);
        steps.push({ type: 'craft', item: n, count: times * how.recipe.yields, table: how.recipe.table });
      } else if (how.type === 'smelt') {
        if (!have.furnace) {
          visit('furnace', 1, depth + 1);
          have.furnace = 1;
        }
        visit(how.input, need, depth + 1);
        raw.fuel = (raw.fuel || 0) + Math.ceil(need / 8);
        steps.push({ type: 'smelt', item: n, count: need, from: how.input });
      } else if (how.type === 'block') {
        const req = this.requiredTools(how.block);
        if (req && !req.some((t) => (have[t] || 0) > 0)) {
          visit(req[0], 1, depth + 1);
          have[req[0]] = 1;
        }
        raw[n] = (raw[n] || 0) + need;
        steps.push({ type: 'mine', item: n, count: need, block: how.block, tool: this.requiredTools(how.block)?.[0] || null });
      } else if (how.type === 'mob') {
        raw[n] = (raw[n] || 0) + need;
        steps.push({ type: 'hunt', item: n, count: need, mob: how.mob });
      }
    };
    visit(name, count);
    return { steps, raw };
  }

  describeSteps(plan, lang = 'ar') {
    const L = (ar, en) => (lang === 'ar' ? ar : en);
    if (!plan.steps.length) return L('لديك كل ما يلزم بالفعل.', 'You already have everything.');
    return plan.steps
      .map((s, i) => {
        const nm = this.display(s.item);
        switch (s.type) {
          case 'mine': return `${i + 1}. ${L('عدّن', 'mine')} ${s.count}× ${nm}${s.tool ? ` (${L('بـ', 'with')} ${this.display(s.tool)})` : ''}`;
          case 'hunt': return `${i + 1}. ${L('اصطد', 'hunt')} ${this.mobAr(s.mob)} → ${s.count}× ${nm}`;
          case 'smelt': return `${i + 1}. ${L('اصهر', 'smelt')} ${this.display(s.from)} → ${s.count}× ${nm}`;
          case 'craft': return `${i + 1}. ${L('اصنع', 'craft')} ${s.count}× ${nm}${s.table ? L(' (طاولة صنع)', ' (crafting table)') : ''}`;
          default: return `${i + 1}. ${s.type} ${nm}`;
        }
      })
      .join('\n');
  }

  mobAr(name) {
    return mobs.info(name)?.ar || name;
  }

  // ------------------------------------------------------------------ وصف وأسئلة
  describeItem(name, lang = 'ar') {
    const L = (ar, en) => (lang === 'ar' ? ar : en);
    const it = this.item(name);
    const bl = this.block(name);
    if (!it && !bl) return null;
    const parts = [`${it?.displayName || bl.displayName} (${name})`];
    if (it) parts.push(L(`حجم المكدس ${it.stackSize}`, `stack ${it.stackSize}`));
    const food = this.mc.foodsByName[name];
    if (food) parts.push(L(`طعام: يملأ ${food.foodPoints} نقاط جوع`, `food: restores ${food.foodPoints} hunger`));
    if (bl) {
      parts.push(L(`صلابة ${bl.hardness}`, `hardness ${bl.hardness}`));
      const req = this.requiredTools(name);
      if (req) parts.push(L(`يحتاج ${this.display(req[0])} أو أفضل`, `needs ${this.display(req[0])} or better`));
    }
    const plan = this.requirements(name, 1);
    if (plan.steps.length) parts.push(L('طريقة الحصول:\n', 'How to get:\n') + this.describeSteps(plan, lang));
    return parts.join(' | ').replace('| طريقة', '\nطريقة').replace('| How', '\nHow');
  }

  describeMob(name, lang = 'ar') {
    const m = mobs.info(name);
    const ent = this.mc.entitiesByName[name];
    if (!m && !ent) return null;
    const L = (ar, en) => (lang === 'ar' ? ar : en);
    const out = [`${m?.ar || ent.displayName} (${name})`];
    if (m) {
      out.push(L(`خطورة ${m.danger}/10`, `danger ${m.danger}/10`));
      if (m.hp) out.push(L(`صحة ${m.hp / 2} قلب`, `health ${m.hp / 2} hearts`));
      if (m.dmg) out.push(L(`ضرر ~${m.dmg / 2} قلب`, `damage ~${m.dmg / 2} hearts`));
      out.push(L(`التكتيك: ${m.tactic}`, `tactic: ${m.tactic}`));
      if (m.note) out.push(m.note);
    }
    const drops = this.mc.entityLoot?.[name]?.drops?.map((d) => d.item);
    if (drops?.length) out.push(L('يُسقط: ', 'drops: ') + drops.join(', '));
    return out.join(' | ');
  }

  /** يجيب على سؤال حر دون أي API خارجي. يعيد {text, confidence} */
  answer(question, lang = 'ar') {
    const q = String(question || '').trim();
    const L = (ar, en) => (lang === 'ar' ? ar : en);
    const parts = [];

    const STOP = new Set(['كيف', 'اصنع', 'اعمل', 'how', 'to', 'craft', 'make', 'what', 'is', 'ما', 'هو', 'هي', 'ماذا', 'احتاج', 'need', 'for', 'اين', 'اجد', 'where', 'find', 'can', 'i', 'do', 'the', 'a', 'an', 'من', 'في', 'لصنع', 'عن', 'about', 'kill', 'اقتل', 'يمكنني', 'اجيب', 'احصل', 'على', 'get', 'يوجد', 'وين', 'ايش', 'شنو', 'ازاي', 'طريقه', 'طريقة', 'صنع']);
    const core = q.split(/[\s؟?!.,،]+/).filter((w) => w && !STOP.has(w.toLowerCase())).join(' ');
    const item = this.resolveItem(core);
    const mob = this.resolveMob(core);
    if (mob && !item) {
      const d = this.describeMob(mob, lang);
      if (d) parts.push(d);
    } else if (item) {
      const d = this.describeItem(item, lang);
      if (d) parts.push(d);
      if (mob) {
        const m = this.describeMob(mob, lang);
        if (m) parts.push(m);
      }
    }
    for (const t of guide.search(q, 2)) parts.push(`📖 ${t.title}: ${t.text}`);
    if (!parts.length) return { text: L('لا أملك إجابة دقيقة عن هذا في قاعدة معرفتي.', 'I do not have a precise answer in my knowledge base.'), confidence: 0 };
    return { text: parts.join('\n\n'), confidence: item || mob ? 1 : 0.6 };
  }

  /** سياق نصي مضغوط لتغذية النموذج اللغوي بمعلومات ذات صلة بسؤال */
  contextFor(text, max = 1200) {
    const bits = [];
    const item = this.resolveItem(text);
    if (item) bits.push(this.describeItem(item, 'en') || '');
    const mob = this.resolveMob(text);
    if (mob) bits.push(this.describeMob(mob, 'en') || '');
    for (const t of guide.search(text, 2)) bits.push(`${t.title}: ${t.text}`);
    return bits.join('\n').slice(0, max);
  }
}

module.exports = { Knowledge, norm, SMELT, FUELS, TIER };
