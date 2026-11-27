'use strict';
/**
 * Brain: العقل المنسّق. يدير الاتصال بالسيرفر، فهم الأوامر (قواعد + LLM محلي)،
 * طابور المهام، التعافي الذاتي من الأخطاء، الطيار الآلي، والتقارير.
 */
const path = require('path');
const mineflayer = require('mineflayer');
const mcProtocol = require('minecraft-protocol');
const minecraftData = require('minecraft-data');
const { pathfinder, Movements } = require('mineflayer-pathfinder');
const { config, update: updateConfig, DATA_DIR } = require('./config');
const log = require('./logger');
const mem = require('./memory');
const llm = require('./llm');
const nlu = require('./nlu');
const skills = require('./skills');
const forge = require('./skillForge');
const { Knowledge } = require('./knowledge');
const { Ctx, AbortError, SkillError, sleepMs } = require('./ctx');
const { Survival } = require('./survival');
const { Monitor } = require('./monitor');
const { Autopilot } = require('./autopilot');
const { Mobility } = require('./mobility');
const { DeathTracker } = require('./deaths');
const gather = require('./skills/gather');
const gear = require('./skills/gear');

const PERSISTENT = new Set(['follow', 'guard', 'stay']);
const OWNER_ONLY = new Set(['connect', 'setName', 'setServer', 'disconnect', 'reconnect', 'addOwner', 'learn']);
const AR = /[\u0600-\u06FF]/;

const PROTECTED_BLOCKS = [
  'chest', 'trapped_chest', 'barrel', 'furnace', 'blast_furnace', 'smoker', 'crafting_table', 'enchanting_table', 'anvil', 'brewing_stand',
  'beacon', 'spawner', 'ender_chest', 'shulker_box', 'lectern', 'bookshelf', 'jukebox', 'note_block', 'hopper', 'dispenser', 'dropper',
];

class Brain {
  constructor() {
    this.bot = null;
    this.connected = false;
    this.connecting = false;
    this.status = 'offline';
    this.kb = new Knowledge('1.20.4');
    this.mem = mem;
    this.log = log;
    this.queue = [];
    this.current = null;
    this.currentCtx = null;
    this.history = [];
    this.running = false;
    this.taskSeq = 0;
    this.manualDisconnect = false;
    this.reconnectTimer = null;
    this.reconnectAttempts = 0;
    this.serverInfo = null; // نتيجة ping للسيرفر
    this.msa = null; // كود تسجيل الدخول بحساب Microsoft
    this.lastKick = null;
    this.retryMode = 'normal'; // normal | waking | auth
    this.chatQueue = [];
    this.chatBusy = false;
    this.seenChat = new Map();
    this.lastReply = [];
    this.survival = new Survival(this);
    this.reflex = this.survival; // اسم بديل يستخدمه Ctx
    this.monitor = new Monitor(this);
    this.autopilot = new Autopilot(this);
    this.autonomous = !!config.autonomous;
    this.deathCause = null;
    this.lastDeath = null;
    this.mobility = new Mobility(this);
    this.deaths = new DeathTracker(this);
    this.chatHistory = new Map(); // اسم اللاعب -> آخر رسائل المحادثة
    this.monitor.start();
    this.idleTimer = setInterval(() => this.onIdleTick(), 4000);
    this.idleTimer.unref?.();
    forge.loadAll(mem);
    llm.startMonitor();
  }

  // =================================================================== اتصال
  /** تفكيك MOTD (نص أو كائن JSON) إلى نص عادي. */
  static flattenMotd(d) {
    if (!d) return '';
    if (typeof d === 'string') return d.replace(/§./g, '');
    let out = d.text || '';
    for (const e of d.extra || []) out += Brain.flattenMotd(e);
    return out.replace(/§./g, '');
  }

  /** أحدث إصدار (release) تدعمه مكتبة البيانات الحالية. */
  static latestSupported() {
    const list = (minecraftData.supportedVersions?.pc || []).filter((v) => /^\d+\.\d+(\.\d+)?$/.test(v));
    return list[list.length - 1];
  }

  /**
   * يحدد إصدار اللعبة: الإصدار اليدوي إن وُجد، وإلا يسأل السيرفر (ping) ويطابق الإصدار/البروتوكول
   * مع ما تدعمه المكتبة، وإن لم يدعمه يستخدم أقرب إصدار مدعوم (السيرفرات الحديثة غالباً تقبله عبر ViaVersion).
   */
  async resolveVersion() {
    if (config.version) return String(config.version);
    let info = null;
    try {
      info = await Promise.race([
        mcProtocol.ping({ host: config.host, port: config.port }),
        new Promise((_, rej) => setTimeout(() => rej(new Error('ping timeout')), 10000)),
      ]);
    } catch (e) {
      log.warn(`تعذر فحص السيرفر (ping): ${e.message} — سأحاول بالاكتشاف التلقائي`);
      return undefined;
    }
    const motd = Brain.flattenMotd(info.description).replace(/\s+/g, ' ').trim();
    const name = info.version?.name || '';
    const protocol = info.version?.protocol;
    this.serverInfo = { motd, versionName: name, protocol, players: info.players?.online, max: info.players?.max, at: Date.now() };
    log.info(`📡 السيرفر: "${motd}" • الإصدار ${name} (بروتوكول ${protocol}) • لاعبون ${info.players?.online}/${info.players?.max}`);
    if (/sleep|wake|hibernat|نائم/i.test(motd)) log.info('😴 السيرفر نائم — دخول البوت سيوقظه، قد يستغرق دقيقة أو أكثر (سأعيد المحاولة تلقائياً).');
    const supported = minecraftData.supportedVersions?.pc || [];
    const m = name.match(/(\d+\.\d+(?:\.\d+)?)/);
    if (m && supported.includes(m[1])) return m[1];
    if (protocol !== undefined) {
      for (let i = supported.length - 1; i >= 0; i--) {
        const d = minecraftData(supported[i]);
        if (d?.version?.version === protocol && d.version.releaseType !== 'snapshot') return supported[i];
      }
    }
    const fb = Brain.latestSupported();
    log.warn(`⚠️ الإصدار ${name} غير مدعوم مباشرة — سأجرب ${fb} (يعمل إن كان السيرفر يدعم ViaVersion)`);
    return fb;
  }

  async connect(overrides = {}) {
    if (Object.keys(overrides).length) updateConfig(overrides);
    if (this.connecting) return false;
    this.manualDisconnect = false;
    clearTimeout(this.reconnectTimer);
    if (this.bot) await this.disconnect(true);
    this.connecting = true;
    this.status = 'connecting';
    this.retryMode = 'normal';
    log.info(`🔌 الاتصال بـ ${config.host}:${config.port} باسم ${config.username} (${config.auth})`);
    try {
      const version = await this.resolveVersion();
      if (this.manualDisconnect) {
        this.connecting = false;
        return false;
      }
      const make = (ver) =>
        mineflayer.createBot({
          host: config.host,
          port: config.port,
          username: config.username,
          version: ver || undefined,
          auth: config.auth,
          password: config.password || undefined,
          profilesFolder: path.join(DATA_DIR, 'auth'),
          onMsaCode: (d) => {
            this.msa = { url: d.verification_uri, code: d.user_code, expiresAt: Date.now() + (d.expires_in || 900) * 1000 };
            log.warn(`🔐 تسجيل دخول Microsoft: افتح ${d.verification_uri} وأدخل الكود: ${d.user_code}`);
          },
          hideErrors: true,
          checkTimeoutInterval: 90000,
          viewDistance: config.viewDistance || 6, // عدد أقل من الشانكات = ذاكرة أقل بكثير (كانت 12 افتراضياً)
        });
      let bot;
      try {
        bot = make(version);
      } catch (e) {
        const fb = Brain.latestSupported();
        if (/unsupported protocol version/i.test(e.message) && fb && fb !== version) {
          log.warn(`⚠️ ${e.message} — إعادة المحاولة بالإصدار ${fb}`);
          bot = make(fb);
        } else {
          throw e;
        }
      }
      bot.loadPlugin(pathfinder);
      this.bot = bot;
      this.wire(bot);
      if (config.auth !== 'offline') updateConfig({ autoConnect: true });
    } catch (e) {
      log.error(`فشل إنشاء الاتصال: ${e.message}`);
      this.connecting = false;
      this.status = 'error';
      this.scheduleReconnect();
      return false;
    }
    return true;
  }

  async disconnect(silent = false) {
    this.manualDisconnect = true;
    clearTimeout(this.reconnectTimer);
    this.cancelAll('disconnect');
    this.survival.detach();
    this.mobility.detach();
    this.deaths.detach();
    const bot = this.bot;
    this.bot = null;
    this.connected = false;
    this.connecting = false;
    this.status = 'offline';
    if (bot) {
      try {
        bot.removeAllListeners();
        bot.on('error', () => {});
        bot.quit('bye');
        await sleepMs(200);
        bot.end?.();
      } catch {
        /* تجاهل */
      }
    }
    if (!silent) log.info('تم قطع الاتصال');
  }

  scheduleReconnect() {
    if (!config.autoReconnect || this.manualDisconnect) return;
    clearTimeout(this.reconnectTimer);
    let delay = Math.min(60000, 3000 * 2 ** Math.min(this.reconnectAttempts, 5));
    if (this.retryMode === 'waking') delay = 10000; // السيرفر يستيقظ: محاولة كل 10 ثوانٍ
    if (this.retryMode === 'auth') delay = 60000; // مشكلة مصادقة: لا فائدة من الإلحاح
    this.reconnectAttempts++;
    log.info(`↻ إعادة المحاولة بعد ${Math.round(delay / 1000)}ث (محاولة ${this.reconnectAttempts})`);
    this.reconnectTimer = setTimeout(() => this.connect().catch(() => {}), delay);
  }

  wire(bot) {
    bot.once('login', () => log.info('✅ تم تسجيل الدخول'));
    bot.once('spawn', () => {
      this.connecting = false;
      this.connected = true;
      this.status = 'online';
      this.reconnectAttempts = 0;
      this.msa = null;
      this.lastKick = null;
      this.retryMode = 'normal';
      mem.inc('sessions');
      updateConfig({ autoConnect: true });
      if (bot.version) this.kb.setVersion(bot.version);
      log.info(`🎮 دخلت اللعبة (إصدار ${bot.version}) في ${bot.entity.position}`);
      this.setupMovements(bot);
      this.survival.attach(bot);
      this.mobility.attach(bot);
      this.deaths.attach(bot);
      if (!mem.getLocation('home') && !mem.getLocation('spawn')) mem.setLocation('spawn', bot.entity.position, bot.game.dimension);
      this.say(config.language === 'ar' ? '👋 وصلت! اكتب "!مساعدة" لمعرفة ما أستطيع فعله.' : '👋 I am here! Type "!help".');
    });
    bot.on('respawn', () => {
      this.setupMovements(bot);
    });
    bot.on('chat', (user, message) => this.onChat(user, message, 'chat'));
    bot.on('whisper', (user, message) => this.onChat(user, message, 'whisper'));
    bot.on('messagestr', (msg) => {
      const m = msg.match(/^(?:\[[^\]]*\]\s*)*<?([A-Za-z0-9_]{3,16})>?\s*[:»>]\s*(.+)$/);
      if (m && m[1] !== bot.username) setTimeout(() => this.onChat(m[1], m[2], 'chat'), 120);
    });
    bot.on('death', () => this.onDeath());
    bot.on('kicked', (reason) => {
      let text = typeof reason === 'string' ? reason : JSON.stringify(reason);
      try {
        const j = typeof reason === 'string' ? JSON.parse(reason) : reason;
        text = j.text || j.translate || text;
      } catch {
        /* نص عادي */
      }
      text = String(text);
      this.lastKick = text.slice(0, 200);
      if (/start command|server start|please wait|starting|waking|wake it|loading/i.test(text)) {
        this.retryMode = 'waking';
        log.info(`⏳ السيرفر يستيقظ: ${text.slice(0, 120)} — سأعيد المحاولة كل 10 ثوانٍ`);
      } else if (/unverified_username|not authenticated|online.?mode|verify username|invalid session|authentication|premium/i.test(text)) {
        this.retryMode = 'auth';
        log.error('🔑 السيرفر يرفض الاسم لأنه يتطلب حساب ماين كرافت أصلي (online-mode). الحلول: (1) اجعل server.properties: online-mode=false في السيرفر، أو (2) اختر auth=microsoft من اللوحة وسجّل الدخول بالكود الذي سيظهر.');
      }
      log.warn(`🚫 تم طردي: ${text.slice(0, 200)}`);
      mem.addLesson('connection', `طُردت: ${String(text).slice(0, 100)}`);
      if (/ban/i.test(String(text))) this.manualDisconnect = true;
    });
    bot.on('error', (e) => log.warn(`خطأ اتصال: ${e.message}`));
    bot.on('end', (reason) => {
      if (this.bot !== bot) return;
      log.warn(`🔌 انقطع الاتصال (${reason || 'غير معروف'})`);
      this.connected = false;
      this.connecting = false;
      this.status = 'offline';
      this.cancelAll('disconnected');
      this.survival.detach();
      this.mobility.detach();
      this.deaths.detach();
      this.bot = null;
      this.scheduleReconnect();
    });
    bot.on('playerJoined', (p) => {
      const rec = (mem.data.players[p.username] ||= { firstSeen: Date.now() });
      rec.lastSeen = Date.now();
    });
  }

  setupMovements(bot) {
    const mc = bot.registry || this.kb.mc;
    const mv = new Movements(bot);
    mv.canDig = true;
    mv.allow1by1towers = true;
    mv.allowParkour = true;
    mv.allowSprinting = true;
    mv.canOpenDoors = true;
    mv.allowFreeMotion = false;
    mv.maxDropDown = Math.max(3, config.safety.maxFallDistance);
    const ids = (names) => names.map((n) => mc.blocksByName[n]?.id).filter((x) => x !== undefined);
    for (const id of ids(['fire', 'soul_fire', 'cactus', 'magma_block', 'sweet_berry_bush', 'campfire', 'soul_campfire', 'wither_rose', 'powder_snow', 'lava', 'cobweb', 'web'])) mv.blocksToAvoid.add(id);
    for (const id of ids(PROTECTED_BLOCKS)) mv.blocksCantBreak.add(id);
    for (const b of mc.blocksArray) if (b.name.endsWith('_bed') || b.name.endsWith('_door') || b.name.endsWith('_sign') || b.name.endsWith('_banner') || b.name.endsWith('glass_pane')) mv.blocksCantBreak.add(b.id);
    mv.scafoldingBlocks = ids(['dirt', 'cobblestone', 'netherrack', 'cobbled_deepslate', 'stone', 'oak_planks', 'andesite', 'diorite', 'granite']).map((id) => mc.items?.[id]?.id ?? id).filter(Boolean);
    bot.pathfinder.setMovements(mv);
    bot.pathfinder.thinkTimeout = 6000;
  }

  onDeath() {
    const bot = this.bot;
    const pos = bot?.entity?.position?.clone?.();
    const dim = bot?.game?.dimension;
    log.warn('💀 مت! أحلل السبب...');
    this.cancelAll('died');
    this.autopilot.failures.set('night', { n: 1, until: Date.now() + 60000 });
    // نمهل نصف ثانية كي تصل رسالة الموت من السيرفر ثم نحدد القاتل بدقة
    setTimeout(() => {
      let info;
      try {
        info = this.deaths.explain();
      } catch (e) {
        info = { cause: 'سبب غير معروف', killer: null, kind: 'unknown', source: 'error' };
        log.debug(`death explain: ${e.message}`);
      }
      this.lastDeath = { ...info, pos: pos ? { x: Math.floor(pos.x), y: Math.floor(pos.y), z: Math.floor(pos.z) } : null, dim };
      const cause = info.cause + (info.killer && !info.cause.includes(info.killerAr || info.killer) ? ` (${info.killerAr || info.killer})` : '');
      log.warn(`💀 سبب الموت: ${cause} [مصدر: ${info.source}]${info.raw ? ` — "${info.raw}"` : ''}`);
      mem.addDeath(cause, pos, dim);
      if (info.killer) {
        const killers = (mem.data.facts.killers ||= {});
        killers[info.killer] = (killers[info.killer] || 0) + 1;
      }
      const tip = info.kind === 'fall' ? 'أنتبه للمرتفعات وأحمل دلو ماء' : info.kind === 'lava' ? 'أبتعد عن الحمم وأحفر بحذر' : info.kind === 'drown' ? 'أسبح للأعلى وأتجنب الماء العميق' : info.killer ? `أجهز سلاحاً ودرعاً قبل مواجهة ${info.killerAr || info.killer}` : 'أجهز عتاداً أفضل قبل العودة';
      mem.addLesson('death', `مت بسبب: ${cause}. ${tip}.`);
      this.say(config.language === 'ar' ? `💀 مت — ${cause}. ${tip}.` : `💀 I died — ${info.killer || info.kind}. I will learn from it.`);
    }, 600);
  }

  // =================================================================== كلام
  say(msg) {
    if (!msg) return;
    log.chat(`🤖 ${msg}`);
    this.lastReply.push({ t: Date.now(), msg });
    if (this.lastReply.length > 50) this.lastReply.shift();
    if (!this.connected || !this.bot) return;
    const chunks = String(msg).match(/[\s\S]{1,220}(?:\s|$)/g) || [String(msg)];
    for (const c of chunks.slice(0, 4)) this.chatQueue.push({ text: c.trim(), whisper: null });
    this.pumpChat();
  }

  whisper(user, msg) {
    log.chat(`🤖 → ${user}: ${msg}`);
    if (!this.connected || !this.bot) return;
    const chunks = String(msg).match(/[\s\S]{1,200}(?:\s|$)/g) || [String(msg)];
    for (const c of chunks.slice(0, 4)) this.chatQueue.push({ text: c.trim(), whisper: user });
    this.pumpChat();
  }

  async pumpChat() {
    if (this.chatBusy) return;
    this.chatBusy = true;
    while (this.chatQueue.length && this.bot && this.connected) {
      const { text, whisper } = this.chatQueue.shift();
      try {
        if (whisper) this.bot.chat(`/msg ${whisper} ${text}`);
        else this.bot.chat(text);
      } catch {
        /* تجاهل */
      }
      await sleepMs(900);
    }
    this.chatBusy = false;
  }

  isOwner(user) {
    if (!config.owners.length) return true;
    return config.owners.map((o) => o.toLowerCase()).includes(String(user).toLowerCase());
  }

  onChat(user, message, type) {
    if (!this.bot || user === this.bot.username) return;
    const key = `${user}:${message}`;
    const now = Date.now();
    if (this.seenChat.has(key) && now - this.seenChat.get(key) < 2500) return;
    this.seenChat.set(key, now);
    if (this.seenChat.size > 100) for (const [k, t] of this.seenChat) if (now - t > 10000) this.seenChat.delete(k);
    log.chat(`${type === 'whisper' ? '(همس) ' : ''}${user}: ${message}`);

    let text = String(message).trim();
    // «الرد على الجميع»: إن وُجد مالكون فنرد تلقائياً على المالكين فقط (كي لا نزعج بقية اللاعبين)
    let addressed = type === 'whisper' || (config.respondToAllChat && (!config.owners.length || this.isOwner(user)));
    const lower = text.toLowerCase();
    const myName = this.bot.username.toLowerCase();
    for (const p of [myName, ...config.chatPrefixes.map((x) => x.toLowerCase())]) {
      if (lower.startsWith(p)) {
        const rest = text.slice(p.length);
        if (p.length > 1 && /^[\w\u0600-\u06FF]/.test(rest)) continue; // "botany" ≠ "bot"
        text = rest.replace(/^[\s,:،!]+/, '');
        addressed = true;
        break;
      }
    }
    if (!addressed) return;
    if (!text) text = 'hello';
    if (!this.isOwner(user)) {
      const probe = nlu.parse(text, { kb: this.kb, locations: mem.data.locations });
      if (probe && OWNER_ONLY.has(probe.intent)) {
        this.reply({ user, type }, `⛔ هذا الأمر للمالك فقط`);
        return;
      }
    }
    this.handleText(text, { user, type }).catch((e) => log.error(`خطأ في معالجة الأمر: ${e.stack || e.message}`));
  }

  reply(origin, msg) {
    if (!msg) return;
    if (origin.type === 'api') {
      (origin.replies ||= []).push(msg);
      log.chat(`🤖 ${msg}`);
    } else if (origin.type === 'whisper') this.whisper(origin.user, msg);
    else this.say(msg);
  }

  // =================================================================== أوامر
  contextString() {
    const bot = this.bot;
    if (!bot?.entity) return 'offline';
    const p = bot.entity.position;
    const inv = Object.entries(new Ctx(this).inv()).slice(0, 15).map(([k, v]) => `${k}x${v}`).join(',');
    const locs = Object.keys(mem.data.locations).slice(0, 8).join(',');
    const lessons = mem.recentLessons(3).map((l) => l.text).join(' | ');
    return `pos=${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)} dim=${bot.game?.dimension} hp=${Math.round(bot.health)} food=${bot.food} time=${bot.time?.timeOfDay} inv=[${inv}] places=[${locs}] lessons=[${lessons}] task=${this.current?.label || 'none'} lastDeath=${this.lastDeath ? this.lastDeath.cause : 'none'}`;
  }

  /** نقطة الدخول الموحدة لأي نص (شات/API/موقع) */
  async handleText(text, origin = { user: 'api', type: 'api' }) {
    const lang = AR.test(text) ? 'ar' : /[a-z]/i.test(text) ? 'en' : config.language;
    const L = (ar, en) => (lang === 'ar' ? ar : en);
    origin.lang = lang;
    if (this.isDeathQuestion(text)) {
      this.reply(origin, this.describeLastDeath(L));
      return origin.replies || [];
    }
    let parsed = nlu.parse(text, { kb: this.kb, locations: mem.data.locations });
    log.event(`🧭 فهمت: ${parsed ? parsed.intent : 'غير مفهوم'} ${parsed?.args ? JSON.stringify(parsed.args) : ''}`);

    if (!parsed || parsed.intent === 'unknown' || (parsed.intent === 'acquire' && !parsed.args.item)) {
      return this.handleWithLLM(text, origin, L);
    }
    await this.executeIntent(parsed, text, origin, L);
    return origin.replies || [];
  }

  // =================================================================== أسئلة الموت
  isDeathQuestion(text) {
    const t = String(text).toLowerCase();
    return /((مين|من|منو|مَن|who).{0,20}(قتلك|موتك|قتلك|killed you|got you|killed u))|((ليش|لماذا|لما|why|how).{0,20}(مت|متت|موت|died|did you die))|(سبب (موتك|موت))|(what killed you)/.test(t);
  }

  describeLastDeath(L) {
    const d = this.lastDeath;
    if (!d) return L('لم أمت بعد 😎', 'I have not died yet.');
    const where = d.pos ? ` ${L('عند', 'at')} ${d.pos.x},${d.pos.y},${d.pos.z}` : '';
    if (d.killer) return L(`آخر مرة مت: ${d.cause}${where}.`, `Last death: killed by ${d.killer}${where}.`);
    return L(`آخر مرة مت: ${d.cause}${where}.`, `Last death: ${d.kind}${where}.`);
  }

  // =================================================================== المحادثة بالذكاء الاصطناعي
  static ACTION_HINT = /(اجمع|اصنع|اعمل|هات|جيب|احضر|اجلب|روح|اذهب|تعال|اقتل|اهجم|ابني|ابن |احفر|عدن|اقطع|اصطد|اصهر|اطبخ|نام|ازرع|احمي|احرس|اتبع|ساعدني|دور على|ابحث|get |craft|make |build|mine|dig|chop|go to|come |kill|attack|bring|give me|smelt|cook|sleep|farm|follow|guard|protect|find |collect|gather|fetch)/i;

  rememberChat(user, role, content) {
    const h = this.chatHistory.get(user) || [];
    h.push({ role, content: String(content).slice(0, 400) });
    while (h.length > 10) h.shift();
    this.chatHistory.set(user, h);
    if (this.chatHistory.size > 40) this.chatHistory.delete(this.chatHistory.keys().next().value);
  }

  /** رد بقواعد المعرفة عندما لا يتوفر النموذج (أو يفشل) — لا يترك اللاعب بلا جواب مفيد */
  fallbackChat(text, L, lng) {
    const ans = this.kb.answer(text, lng);
    if (ans && ans.confidence >= 0.35 && ans.text) return ans.text.replace(/\n+/g, ' • ');
    if (llm.state.pulling) return L(`🧠 لسه بحمّل عقلي الاصطناعي (${llm.state.pulling.percent || 0}%)، جرّب بعد دقيقة. تقدر تعطيني أوامر مباشرة مثل: اجمع 10 خشب`, `🧠 My AI brain is still downloading (${llm.state.pulling.percent || 0}%). Meanwhile try: get 10 wood`);
    if (config.llm.enabled && !llm.ready()) return L('🧠 عقلي الاصطناعي غير جاهز الآن، لكن أفهم الأوامر المباشرة: اجمع 10 خشب • اتبعني • اصنع معول حديد • مساعدة', '🧠 My AI brain is not ready yet, but I understand direct commands: get 10 wood • follow me • help');
    return L('ما فهمت قصدك بالظبط 🤔 جرّب تقول: اجمع 10 خشب، اتبعني، اصنع معول حديد، أو اكتب مساعدة', 'I did not get that. Try: get 10 wood, follow me, or type help.');
  }

  async handleWithLLM(text, origin, L) {
    const lng = origin.lang === 'en' ? 'en' : 'ar';
    const user = origin.user || 'web';
    if (!llm.ready()) {
      this.reply(origin, this.fallbackChat(text, L, lng));
      return origin.replies || [];
    }
    const looksLikeAction = Brain.ACTION_HINT.test(text);
    try {
      if (looksLikeAction) {
        try {
          const plan = await llm.plan(text, this.contextString(), skills.catalog(), this.kb.contextFor(text));
          const valid = plan.actions.filter((a) => a && skills.get(String(a.skill)));
          if (valid.length) {
            if (plan.reply) this.reply(origin, plan.reply);
            this.interruptForUser();
            for (const a of valid) this.enqueue({ name: a.skill, args: a.args || {}, label: `${a.skill} ${JSON.stringify(a.args || {})}`.slice(0, 80), requester: origin.user, source: 'llm' });
            this.rememberChat(user, 'user', text);
            this.rememberChat(user, 'assistant', plan.reply || 'تمام');
            return origin.replies || [];
          }
          if (plan.reply) {
            this.reply(origin, plan.reply);
            this.rememberChat(user, 'user', text);
            this.rememberChat(user, 'assistant', plan.reply);
            return origin.replies || [];
          }
        } catch (e) {
          log.debug(`plan فشل (${e.message}) — أنتقل للمحادثة`);
        }
      }
      // محادثة طبيعية بذاكرة قصيرة لكل لاعب
      const out = await llm.converse(text, this.contextString(), this.kb.contextFor(text), lng, this.chatHistory.get(user) || [], { name: config.username });
      this.rememberChat(user, 'user', text);
      this.rememberChat(user, 'assistant', out);
      this.reply(origin, out);
    } catch (e) {
      log.warn(`LLM فشل: ${e.message}`);
      this.reply(origin, this.fallbackChat(text, L, lng));
    }
    return origin.replies || [];
  }

  interruptForUser() {
    const cur = this.current;
    if (cur && (PERSISTENT.has(cur.name) || cur.source === 'autopilot')) this.currentCtx?.cancel('user');
  }

  async executeIntent(parsed, text, origin, L) {
    const a = parsed.args || {};
    const user = origin.user;
    const task = (name, args, label, extra = {}) => {
      this.interruptForUser();
      return this.enqueue({ name, args, label, requester: user, source: origin.type, ...extra });
    };
    const bot = this.bot;
    const needBot = () => {
      if (!this.connected) {
        this.reply(origin, L('لست متصلاً بأي سيرفر. قل لي "ادخل سيرفر IP:PORT".', 'I am not connected. Tell me "join server IP:PORT".'));
        return false;
      }
      return true;
    };

    switch (parsed.intent) {
      case 'help':
        this.reply(origin, L(
          'أوامري: اجمع/اصنع/اصهر X • اتبعني • تعال • احرسني • اقتل X • اذهب إلى x y z • روح البيت • احفظ هذا المكان • نام • ابني ملجأ • ازرع • اصطد سمك • العب بنفسك • قف • ادخل سيرفر IP:PORT • غير اسمك إلى X • كيف اصنع X • ماذا احتاج لـ X • تعلم X',
          'Commands: get/craft/smelt X • follow me • come • guard me • kill X • go to x y z • go home • save this place • sleep • build shelter • farm • fish • play by yourself • stop • join server IP:PORT • change name to X • how to craft X • what do I need for X • learn X',
        ));
        return;
      case 'connect': {
        const patch = {};
        for (const k of ['host', 'port', 'username', 'version', 'auth']) if (a[k]) patch[k] = a[k];
        if (a.host && !a.port) patch.port = 25565;
        this.reply(origin, L(`🔌 سأدخل ${patch.host || config.host}:${patch.port || config.port}...`, `🔌 Joining ${patch.host || config.host}:${patch.port || config.port}...`));
        setTimeout(() => this.connect(patch).catch((e) => log.error(e.message)), 800);
        return;
      }
      case 'setName':
        updateConfig({ username: a.username });
        this.reply(origin, L(`✏️ اسمي الجديد ${a.username}. سأعيد الدخول به.`, `✏️ New name ${a.username}. Reconnecting.`));
        if (this.connected) setTimeout(() => this.connect().catch(() => {}), 1200);
        return;
      case 'setServer':
        updateConfig(a);
        this.reply(origin, L(`✅ تم تحديث السيرفر إلى ${config.host}:${config.port}`, `✅ Server set to ${config.host}:${config.port}`));
        if (this.connected) setTimeout(() => this.connect().catch(() => {}), 1200);
        return;
      case 'reconnect':
        this.reply(origin, L('↻ إعادة الاتصال...', '↻ Reconnecting...'));
        setTimeout(() => this.connect().catch(() => {}), 800);
        return;
      case 'disconnect':
        this.reply(origin, L('👋 سأخرج من السيرفر.', '👋 Leaving the server.'));
        setTimeout(() => this.disconnect().catch(() => {}), 800);
        return;
      case 'addOwner':
        updateConfig({ owners: [...new Set([...config.owners, a.name])] });
        this.reply(origin, L(`👑 ${a.name} أصبح مالكاً`, `👑 ${a.name} is now an owner`));
        return;
      case 'autopilot':
        this.autonomous = !!a.on;
        updateConfig({ autonomous: this.autonomous });
        this.reply(origin, a.on ? L('🤖 حسناً، سألعب بنفسي: أجمع، أصنع، أتطور وأحمي نفسي.', '🤖 OK, I will play by myself.') : L('⏸️ أوقفت اللعب الذاتي.', '⏸️ Autopilot off.'));
        if (!a.on) this.cancelAll('user');
        return;
      case 'stop':
        this.cancelAll('user');
        this.reply(origin, L('🛑 توقفت.', '🛑 Stopped.'));
        return;
      case 'greet':
        this.reply(origin, L(`أهلاً ${user}! أنا لاعب ذكي، اطلب مني أي شيء.`, `Hello ${user}! Ask me anything.`));
        return;
      case 'thanks':
        this.reply(origin, L('العفو! 😊', 'You are welcome! 😊'));
        return;
      case 'ask': {
        const ans = this.kb.answer(a.text, lang(L));
        let out = ans.text;
        if (ans.confidence < 0.6 && llm.ready()) {
          try {
            out = await llm.converse(a.text, this.contextString(), this.kb.contextFor(a.text), lang(L), this.chatHistory.get(user) || [], { name: config.username });
          } catch {
            /* نبقى على جواب القاعدة */
          }
        }
        this.reply(origin, out.replace(/\n+/g, ' • '));
        return;
      }
      case 'plan': {
        if (!a.item) {
          this.reply(origin, L('ماذا تريد أن أصنع؟', 'What do you want me to make?'));
          return;
        }
        const inv = bot && this.connected ? new Ctx(this).inv() : {};
        const plan = this.kb.requirements(a.item, 1, inv);
        const raw = Object.entries(plan.raw).map(([k, v]) => `${v}× ${this.kb.display(k)}`).join('، ');
        this.reply(origin, `${this.kb.display(a.item)}: ${raw || L('لديك كل شيء', 'you have it all')} • ${this.kb.describeSteps(plan, lang(L)).replace(/\n/g, ' • ')}`);
        return;
      }
      case 'saveLocation':
        if (!needBot()) return;
        mem.setLocation(a.name, bot.entity.position, bot.game.dimension);
        this.reply(origin, L(`📍 حفظت المكان "${a.name}"`, `📍 Saved place "${a.name}"`));
        return;
      case 'status':
      case 'where':
      case 'inventory':
      case 'report':
        this.reply(origin, this.describeSelf(parsed.intent, L));
        return;
    }

    // ---- أوامر تحتاج اتصالاً
    if (!needBot()) return;
    switch (parsed.intent) {
      case 'follow':
        task('follow', { player: a.player || user }, L('أتبع اللاعب', 'following'));
        this.reply(origin, L('👣 حاضر!', '👣 On it!'));
        return;
      case 'come':
        task('come', { player: a.player || user }, L('آتي إليك', 'coming'));
        this.reply(origin, L('🏃 قادم!', '🏃 Coming!'));
        return;
      case 'stay':
        task('stay', {}, L('أنتظر', 'staying'));
        return;
      case 'goHome':
        task('go_home', {}, L('العودة للبيت', 'going home'));
        this.reply(origin, L('🏠 في الطريق للبيت', '🏠 Heading home'));
        return;
      case 'goto':
        task('goto', a, L('أذهب لوجهة', 'going'));
        this.reply(origin, L('🧭 حاضر', '🧭 On my way'));
        return;
      case 'explore':
        task('explore', { distance: 60, times: 3 }, L('استكشاف', 'exploring'));
        this.reply(origin, L('🗺️ سأستكشف', '🗺️ Exploring'));
        return;
      case 'locate':
        task('locate', a, L('أبحث', 'locating'));
        return;
      case 'sleep':
        task('sleep', {}, L('نوم', 'sleeping'));
        return;
      case 'wake':
        if (bot.isSleeping) await bot.wake().catch(() => {});
        return;
      case 'guard':
        task('guard', { player: a.player || user }, L('أحرس', 'guarding'));
        this.reply(origin, L('🛡️ سأحرسك!', '🛡️ I will guard you!'));
        return;
      case 'attack':
        task('attack', a, L('هجوم', 'attacking'));
        this.reply(origin, L('⚔️ هجوم!', '⚔️ Attacking!'));
        return;
      case 'hunt':
        task('hunt', a, L('صيد', 'hunting'));
        this.reply(origin, L('🏹 سأصطاد', '🏹 Hunting'));
        return;
      case 'eat':
        task('eat', {}, L('أكل', 'eating'));
        return;
      case 'fish':
        task('fish', a, L('صيد سمك', 'fishing'));
        this.reply(origin, L('🎣 سأصطاد سمكاً', '🎣 Going fishing'));
        return;
      case 'farm':
        task('farm', {}, L('زراعة', 'farming'));
        this.reply(origin, L('🌾 سأحصد المحاصيل', '🌾 Harvesting crops'));
        return;
      case 'shelter':
        task('shelter', {}, L('ملجأ', 'shelter'));
        this.reply(origin, L('🏠 سأبني ملجأ', '🏠 Building a shelter'));
        return;
      case 'smelt': {
        if (!a.item) {
          this.reply(origin, L('ماذا أصهر؟', 'What should I smelt?'));
          return;
        }
        task('smelt', a, `${L('صهر', 'smelt')} ${this.kb.display(a.item)}`);
        this.reply(origin, L(`🔥 سأصهر ${this.kb.display(a.item)}`, `🔥 Smelting ${this.kb.display(a.item)}`));
        return;
      }
      case 'drop':
        task('drop', a, L('أرمي', 'dropping'));
        return;
      case 'deposit':
        task('deposit', {}, L('تخزين', 'storing'));
        return;
      case 'equip':
        task('equip_gear', {}, L('تجهيز', 'equipping'));
        return;
      case 'say':
        this.reply(origin, a.text);
        return;
      case 'learn': {
        this.reply(origin, L('🧬 سأحاول تعلم ذلك...', '🧬 Trying to learn that...'));
        try {
          const name = await forge.forge(this, a.text);
          this.reply(origin, L(`✅ تعلمت المهارة ${name}، سأجربها الآن.`, `✅ Learned skill ${name}, trying it now.`));
          task(`custom:${name}`, {}, `${L('مهارة', 'skill')} ${name}`);
        } catch (e) {
          this.reply(origin, L(`❌ لم أستطع التعلم: ${e.message}`, `❌ Could not learn: ${e.message}`));
        }
        return;
      }
      case 'give':
        task('give', { item: a.item, count: a.count || 1, player: user }, `${L('إحضار', 'bring')} ${this.kb.display(a.item)}`);
        this.reply(origin, L(`📦 سأحضر ${a.count || 1}× ${this.kb.display(a.item)}`, `📦 Bringing ${a.count || 1}× ${this.kb.display(a.item)}`));
        return;
      case 'acquire': {
        const it = this.kb.item(a.item);
        const have = new Ctx(this).count(a.item);
        let count = a.count ?? (it && it.stackSize > 1 ? 5 : 1);
        let target = count;
        if (it && it.stackSize > 1) target = have + count; // المقصود الإضافة
        if (have >= target && !(it && it.stackSize > 1)) {
          this.reply(origin, L(`لدي ${this.kb.display(a.item)} بالفعل.`, `I already have ${this.kb.display(a.item)}.`));
          return;
        }
        task('acquire', { item: a.item, count: target }, `${L('أحصل على', 'get')} ${target}× ${this.kb.display(a.item)}`);
        this.reply(origin, L(`⛏️ حسناً، سأجلب ${count}× ${this.kb.display(a.item)}`, `⛏️ OK, getting ${count}× ${this.kb.display(a.item)}`));
        return;
      }
      default:
        this.reply(origin, L('لم أفهم.', 'I did not understand.'));
    }
  }

  describeSelf(kind, L) {
    const bot = this.bot;
    if (!this.connected || !bot?.entity) return L('غير متصل بسيرفر.', 'Not connected.');
    const p = bot.entity.position;
    if (kind === 'where') return `📍 ${Math.floor(p.x)} ${Math.floor(p.y)} ${Math.floor(p.z)} (${bot.game.dimension})`;
    if (kind === 'inventory') {
      const inv = Object.entries(new Ctx(this).inv()).map(([k, v]) => `${v}× ${this.kb.display(k)}`).join('، ');
      return inv ? `🎒 ${inv}` : L('🎒 حقيبتي فارغة', '🎒 Inventory empty');
    }
    if (kind === 'report') {
      const s = this.monitor.metrics();
      const l = mem.recentLessons(2).map((x) => x.text).join(' | ');
      return L(
        `📊 مهام ناجحة ${s.tasksDone} • فاشلة ${s.tasksFailed} • وفيات ${s.deaths} • بلوكات ${s.blocksMined} • وحوش ${s.mobsKilled}${l ? ` • دروس: ${l}` : ''}`,
        `📊 done ${s.tasksDone} • failed ${s.tasksFailed} • deaths ${s.deaths} • mined ${s.blocksMined} • kills ${s.mobsKilled}${l ? ` • lessons: ${l}` : ''}`,
      );
    }
    const task = this.current ? this.current.label : L('لا شيء', 'idle');
    return L(
      `❤️ ${Math.round(bot.health)}/20 • 🍗 ${bot.food}/20 • 📍 ${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)} • 🛡️ ${this.survival.mode} • 📋 ${task} • 🤖 ${this.autonomous ? 'لعب ذاتي' : 'يدوي'}`,
      `❤️ ${Math.round(bot.health)}/20 • 🍗 ${bot.food}/20 • 📍 ${Math.floor(p.x)},${Math.floor(p.y)},${Math.floor(p.z)} • 🛡️ ${this.survival.mode} • 📋 ${task}`,
    );
  }

  // =================================================================== المهام
  enqueue(t) {
    const task = {
      id: ++this.taskSeq,
      name: t.name,
      args: t.args || {},
      label: t.label || t.name,
      requester: t.requester,
      source: t.source || 'api',
      goalId: t.goalId,
      status: 'queued',
      createdAt: Date.now(),
    };
    if (!skills.get(task.name)) {
      log.warn(`مهارة غير موجودة: ${task.name}`);
      return null;
    }
    this.queue.push(task);
    log.event(`📋 مهمة جديدة #${task.id}: ${task.label}`);
    this.pump();
    return task;
  }

  cancelAll(reason = 'cancelled') {
    this.queue.forEach((t) => {
      t.status = 'cancelled';
    });
    this.queue = [];
    this.currentCtx?.cancel(reason);
    try {
      this.bot?.pathfinder?.stop();
      this.bot?.clearControlStates();
    } catch {
      /* تجاهل */
    }
  }

  async pump() {
    if (this.running) return;
    this.running = true;
    try {
      while (this.queue.length && this.connected) {
        const task = this.queue.shift();
        await this.runTask(task);
      }
    } finally {
      this.running = false;
      this.current = null;
      this.currentCtx = null;
    }
  }

  async runTask(task) {
    const fn = skills.get(task.name);
    this.current = task;
    task.status = 'running';
    task.startedAt = Date.now();
    task.attempts = 0;
    const maxAttempts = 3;
    log.info(`▶️ تنفيذ: ${task.label}`);
    for (;;) {
      const ctx = new Ctx(this, task);
      this.currentCtx = ctx;
      try {
        task.attempts++;
        await fn(ctx, task.args || {});
        task.status = 'done';
        mem.inc('tasksDone');
        forge.recordResult(mem, task.name, true);
        if (task.source === 'autopilot') this.autopilot.failures.delete(task.goalId);
        else if (!PERSISTENT.has(task.name)) this.say(`✅ ${task.label}`);
        break;
      } catch (e) {
        if (e instanceof AbortError || ctx.cancelled) {
          const stalled = ctx.cancelReason === 'stalled';
          if (stalled && task.attempts < maxAttempts) {
            log.warn('المهمة تجمّدت — أعيد المحاولة باستراتيجية مختلفة');
            await this.recover(new Ctx(this, task), new SkillError('E_TIMEOUT', 'stalled'), task).catch(() => {});
            continue;
          }
          task.status = stalled ? 'failed' : 'cancelled';
          task.error = ctx.cancelReason;
          break;
        }
        task.error = e.message;
        task.errorCode = e.code || 'E_UNKNOWN';
        log.warn(`❌ فشلت المحاولة ${task.attempts}/${maxAttempts} (${task.errorCode}): ${e.message}`);
        if (!e.code) log.debug(e.stack);
        mem.addLesson('task', `${task.name} فشل: ${task.errorCode} ${e.message}`.slice(0, 160));
        forge.recordResult(mem, task.name, false);
        if (task.attempts >= maxAttempts) {
          task.status = 'failed';
          break;
        }
        let retry = false;
        try {
          retry = await this.recover(ctx.cancelled ? new Ctx(this, task) : ctx, e, task);
        } catch (re) {
          log.debug(`recover failed: ${re.message}`);
        }
        if (!retry) {
          task.status = 'failed';
          break;
        }
      }
    }
    task.endedAt = Date.now();
    if (task.status === 'failed') {
      mem.inc('tasksFailed');
      if (task.source === 'autopilot') this.autopilot.fail(task.goalId);
      else this.say(`⚠️ ${task.label} — ${task.error || ''}`.slice(0, 200));
      await this.tryLLMReplan(task).catch(() => {});
    }
    this.history.push({ id: task.id, name: task.name, label: task.label, status: task.status, error: task.error, errorCode: task.errorCode, ms: task.endedAt - task.startedAt, at: task.endedAt });
    if (this.history.length > 60) this.history.shift();
    try {
      this.bot?.pathfinder?.setGoal(null);
    } catch {
      /* تجاهل */
    }
  }

  /** معالجة ذاتية للأخطاء: يعيد true إن كان يجدر إعادة المحاولة */
  async recover(ctx, e, task) {
    const code = e.code || '';
    log.info(`🩹 تعافٍ من ${code || e.message}`);
    switch (code) {
      case 'E_NOT_FOUND':
        ctx.say?.(task.source === 'autopilot' ? '' : '🔎 لم أجد قريباً، سأبحث في مكان أبعد...');
        await gather.explore(ctx, 50 + task.attempts * 30);
        return true;
      case 'E_NO_PATH':
      case 'E_STUCK':
      case 'E_TIMEOUT':
        await this.monitor.unstuck(ctx, 3);
        await gather.explore(ctx, 20).catch(() => {});
        return true;
      case 'E_INV_FULL': {
        await gear.dropJunk(ctx);
        if (ctx.freeSlots() < 2) await gear.deposit(ctx).catch(() => {});
        return ctx.freeSlots() >= 1;
      }
      case 'E_DANGER':
        await ctx.sleep(2000);
        await gather.explore(ctx, 15).catch(() => {});
        return true;
      case 'E_NO_TOOL':
      case 'E_NO_MATERIALS':
      case 'E_NO_FUEL':
      case 'E_CRAFT_FAILED':
      case 'E_NO_SPACE':
      case 'E_SMELT_FAILED':
        await ctx.sleep(500);
        return true;
      case 'E_UNOBTAINABLE':
      case 'E_UNKNOWN_ITEM':
      case 'E_BAD_ARGS':
      case 'E_CYCLE':
      case 'E_NO_LLM':
      case 'E_NOT_NIGHT':
      case 'E_NO_BED':
      case 'E_BAD_DIM':
      case 'E_UNKNOWN_LOCATION':
      case 'E_NO_TARGET':
      case 'E_NO_RECIPE':
        return false;
      default:
        await ctx.sleep(1000);
        return task.attempts < 2;
    }
  }

  /** عند الفشل النهائي: يطلب من النموذج المحلي خطة بديلة (إن وُجد) */
  async tryLLMReplan(task) {
    if (!llm.ready() || task.source === 'autopilot' || task.replanned || PERSISTENT.has(task.name)) return;
    task.replanned = true;
    const plan = await llm.replan({ skill: task.name, args: task.args }, `${task.errorCode}: ${task.error}`, this.contextString(), skills.catalog());
    const valid = plan.actions.filter((a) => a && skills.get(String(a.skill)) && !(a.skill === task.name && JSON.stringify(a.args) === JSON.stringify(task.args)));
    if (!valid.length) return;
    log.info(`💡 خطة بديلة من النموذج: ${valid.map((a) => a.skill).join(' → ')}`);
    mem.addLesson('replan', `بعد فشل ${task.name} جربت: ${valid.map((a) => a.skill).join('→')}`);
    for (const a of valid) this.enqueue({ name: a.skill, args: a.args || {}, label: `${a.skill} (بديل)`, requester: task.requester, source: 'llm', replanned: true });
  }

  onIdleTick() {
    if (!this.connected || !this.bot?.entity) return;
    if (this.current || this.queue.length || this.survival.active) return;
    if (!this.autonomous) return;
    if (Date.now() - this.autopilot.lastPick < 3000) return;
    this.autopilot.lastPick = Date.now();
    const t = this.autopilot.next();
    if (t) this.enqueue({ ...t, source: 'autopilot', requester: null });
  }

  // =================================================================== حالة للواجهة
  snapshot() {
    const bot = this.bot;
    const online = this.connected && bot?.entity;
    const inv = online ? new Ctx(this).inv() : {};
    const p = online ? bot.entity.position : null;
    const equip = online
      ? { head: bot.inventory.slots[5]?.name, chest: bot.inventory.slots[6]?.name, legs: bot.inventory.slots[7]?.name, feet: bot.inventory.slots[8]?.name, hand: bot.heldItem?.name, offhand: bot.inventory.slots[45]?.name }
      : {};
    return {
      status: this.status,
      connected: !!online,
      server: { host: config.host, port: config.port, username: config.username, version: bot?.version || config.version || 'auto', auth: config.auth },
      serverInfo: this.serverInfo,
      msa: this.msa && this.msa.expiresAt > Date.now() ? this.msa : null,
      lastKick: this.lastKick,
      retryMode: this.retryMode,
      vitals: online ? { health: bot.health, food: bot.food, saturation: bot.foodSaturation, xp: bot.experience?.level, oxygen: bot.oxygenLevel } : null,
      position: p ? { x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) } : null,
      dimension: bot?.game?.dimension,
      gameMode: bot?.game?.gameMode,
      time: bot?.time ? { timeOfDay: bot.time.timeOfDay, day: bot.time.day, isDay: bot.time.isDay } : null,
      raining: bot?.isRaining,
      autonomous: this.autonomous,
      task: this.current ? { id: this.current.id, label: this.current.label, name: this.current.name, status: this.current.status, note: this.currentCtx?.note, attempts: this.current.attempts, source: this.current.source } : null,
      queue: this.queue.map((t) => ({ id: t.id, label: t.label })),
      history: this.history.slice(-12).reverse(),
      survival: this.survival.snapshot(),
      inventory: Object.entries(inv).map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count),
      equipment: equip,
      players: online ? Object.keys(bot.players).filter((n) => n !== bot.username) : [],
      llm: { enabled: config.llm.enabled, available: llm.state.available, installed: llm.state.installed, model: config.llm.model, pulling: llm.state.pulling, avgMs: Math.round(llm.state.avgMs), calls: llm.state.calls, error: llm.state.lastError, warmed: llm.state.warmed },
      metrics: this.monitor.metrics(),
      locations: mem.data.locations,
      lessons: mem.recentLessons(8),
      learnedSkills: Object.entries(mem.data.learnedSkills).map(([k, v]) => ({ name: k, description: v.description, ok: v.ok, fail: v.fail })),
      owners: config.owners,
      chat: this.lastReply.slice(-10),
      lastDeath: this.lastDeath,
      mobility: this.mobility.stats,
      memoryMB: Math.round(process.memoryUsage().heapUsed / 1048576),
    };
  }
}

function lang(L) {
  return L('ar', 'en');
}

module.exports = { Brain };
