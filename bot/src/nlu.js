'use strict';
/**
 * فهم اللغة الطبيعية بدون أي API: قواعد ذكية تدعم العربية (فصحى/لهجات) والإنجليزية.
 * إذا لم تنجح القواعد يتولى النموذج اللغوي المحلي (إن وُجد) التحليل.
 */
const { norm } = require('./knowledge');

const AR_DIGITS = { '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9' };
const NUM_WORDS = {
  واحد: 1, واحده: 1, one: 1, a: 1, an: 1, اثنين: 2, اتنين: 2, اثنان: 2, two: 2, ثلاثه: 3, ثلاث: 3, تلاته: 3, three: 3,
  اربعه: 4, اربع: 4, four: 4, خمسه: 5, خمس: 5, five: 5, سته: 6, ست: 6, six: 6, سبعه: 7, سبع: 7, seven: 7,
  ثمانيه: 8, ثماني: 8, eight: 8, تسعه: 9, تسع: 9, nine: 9, عشره: 10, عشر: 10, ten: 10, عشرين: 20, ثلاثين: 30, اربعين: 40, خمسين: 50,
  ستاك: 64, stack: 64, مئه: 100, ميه: 100, كثير: 32, 'عدد كبير': 32, many: 32, lot: 32, alot: 32,
};

const HOST_RE = /((?:\d{1,3}\.){3}\d{1,3}|localhost|[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+)(?::(\d{2,5}))?/i;

function digits(s) {
  return s.replace(/[٠-٩]/g, (d) => AR_DIGITS[d]);
}

function extractCount(text) {
  const t = digits(text.toLowerCase());
  const m = t.match(/(?:^|\s|x|×)(\d{1,4})(?:\s|x|×|$)/);
  if (m) return { count: parseInt(m[1], 10), rest: t.replace(m[0], ' ') };
  const words = norm(t).split(/\s+/);
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    const wq = w.replace(/^ال/, '');
    if (NUM_WORDS[w] !== undefined || NUM_WORDS[wq] !== undefined) {
      const val = NUM_WORDS[w] ?? NUM_WORDS[wq];
      if ((w === 'a' || w === 'an') && !words[i + 1]) continue;
      const rest = words.filter((_, j) => j !== i).join(' ');
      return { count: val, rest };
    }
  }
  return { count: null, rest: t };
}

function stripFiller(n) {
  return n
    .replace(/\b(please|pls|for me|me|some|the|a|an|of|to|it|now|quickly|بسرعه|من فضلك|لو سمحت|لي|لنا|الان|يا بوت|بوت|bot)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parse(text, ctx = {}) {
  const raw = digits(String(text || '').trim());
  if (!raw) return null;
  const n = norm(raw);
  const kb = ctx.kb;
  const has = (re) => re.test(n);
  const rawLower = raw.toLowerCase();

  // ---------------------------------------------------------------- مساعدة
  if (has(/^(مساعده|help|اوامر|commands|ماذا تستطيع|ايش تقدر|what can you do|شو تقدر)/)) return { intent: 'help' };

  // ---------------------------------------------------------------- إيقاف
  if (has(/^(قف|توقف عن اللعب|stop playing|autopilot off|اطفي الطيار)/) && has(/(لعب|playing|autopilot|طيار)/)) return { intent: 'autopilot', args: { on: false } };
  if (has(/^(قف|توقف|اوقف|كفايه|كفي|الغي|الغ|stop|cancel|halt|abort|enough|انتظر|wait|اهدا|اسكت)/)) return { intent: 'stop' };

  // ---------------------------------------------------------------- اتصال / إعدادات
  const hostMatch = rawLower.match(HOST_RE);
  const portWord = rawLower.match(/(?:port|بورت|منفذ|البورت)\s*[:=]?\s*(\d{2,5})/i);
  const joinVerb = has(/(ادخل|ادخلي|انضم|اتصل|join|connect|اذهب الي سيرفر|go to server|enter|تعال الي سيرفر|دخول|روح سيرفر|روح علي سيرفر|روح الي سيرفر)/);
  if (joinVerb && (hostMatch || has(/(سيرفر|server)/))) {
    const args = {};
    if (hostMatch) {
      args.host = hostMatch[1];
      if (hostMatch[2]) args.port = parseInt(hostMatch[2], 10);
    }
    if (portWord) args.port = parseInt(portWord[1], 10);
    const ver = rawLower.match(/(?:version|اصدار|نسخه|نسخة|إصدار)\s*[:=]?\s*(\d+\.\d+(?:\.\d+)?)/i);
    if (ver) args.version = ver[1];
    const nm = raw.match(/(?:باسم|اسمك|name|as|username)\s*[:=]?\s*([A-Za-z0-9_]{3,16})/i);
    if (nm) args.username = nm[1];
    if (/(microsoft|مايكروسوفت|ميكروسوفت)/i.test(raw)) args.auth = 'microsoft';
    return { intent: 'connect', args };
  }
  if (has(/(غير|بدل|change|set|اجعل|عدل)/) && has(/(اسمك|اسم البوت|your name|username|اسمي له)/)) {
    const toks = raw.split(/\s+/).filter((w) => /^[A-Za-z0-9_]{3,16}$/.test(w));
    const nm = toks[toks.length - 1];
    if (nm) return { intent: 'setName', args: { username: nm } };
  }
  if (has(/(غير|بدل|change|set|اجعل|عدل)/) && has(/(بورت|port|منفذ)/)) {
    const m = raw.match(/(\d{2,5})/);
    if (m) return { intent: 'setServer', args: { port: parseInt(m[1], 10) } };
  }
  if (has(/(غير|بدل|change|set|اجعل|عدل)/) && has(/(ايبي|اي بي|ip|عنوان|address|host)/) && hostMatch) {
    return { intent: 'setServer', args: { host: hostMatch[1], ...(hostMatch[2] ? { port: parseInt(hostMatch[2], 10) } : {}) } };
  }
  if (has(/(اعد الاتصال|اعاده الاتصال|reconnect|rejoin|اعد الدخول)/)) return { intent: 'reconnect' };
  if (has(/(اخرج من|اطلع من|غادر|disconnect|leave (the )?server|quit|logout|اطلع بره|اخرج بره)/)) return { intent: 'disconnect' };
  if (has(/(owner|مالك|صاحبك|المشرف)/) && has(/(اضف|اجعل|add|set|make)/)) {
    const toks = raw.split(/\s+/).filter((w) => /^[A-Za-z0-9_]{3,16}$/.test(w) && !/^(add|set|make|owner|the|your|bot)$/i.test(w));
    if (toks.length) return { intent: 'addOwner', args: { name: toks[toks.length - 1] } };
  }

  // ---------------------------------------------------------------- لعب ذاتي
  if (has(/(العب بنفسك|العب لوحدك|العب وحدك|autopilot|play (by )?yourself|play on your own|survive|اعتمد علي نفسك|ابدا اللعب|تقدم لوحدك|تصرف بنفسك|be autonomous)/)) return { intent: 'autopilot', args: { on: true } };

  // ---------------------------------------------------------------- معلومات عن حالة البوت
  if (has(/(ايش معك|ماذا معك|شو معك|حقيبتك|مخزونك|المخزون|inventory|what do you have|what.?s in your|your items|معك ايه)/)) return { intent: 'inventory' };
  if (has(/(وين انت|اين انت|مكانك|where are you|your position|your location|احداثياتك|coords|coordinates)/)) return { intent: 'where' };
  if (has(/(حالتك|كيف حالك|status|your health|صحتك|how are you|اخبارك|ايش تسوي|ماذا تفعل|what are you doing|what.?s up|شو تسوي)/)) return { intent: 'status' };
  if (has(/(تقريرك|تقرير|report|progress|تقدمك|ماذا انجزت|ماذا تعلمت|what did you learn)/)) return { intent: 'report' };

  // ---------------------------------------------------------------- أسئلة المعرفة
  if (has(/(ماذا احتاج|ايش احتاج|شو احتاج|what do i need|what.?s needed|requirements|متطلبات|كم احتاج|احتياجات|ماذا يلزم|what does it take|how much)/)) {
    const PSTOP = new Set(['ماذا', 'احتاج', 'ايش', 'شو', 'what', 'do', 'i', 'need', 'for', 'to', 'make', 'craft', 'لصنع', 'لعمل', 'صنع', 'كم', 'how', 'much', 'يلزم', 'it', 'take', 'does', 'متطلبات', 'requirements', 'احتياجات']);
    const core = n.split(/[\s؟?!.,،]+/).filter((w) => w && !PSTOP.has(w)).join(' ');
    const item = kb?.resolveItem(core);
    return { intent: 'plan', args: { item, text: raw } };
  }
  if (has(/^(كيف|how |what is|what are|what.?s|ما هو|ما هي|ماهو|ماهي|ما هى|ما هي|ماذا|شرح|اشرح|explain|اين اجد|وين القي|وين الاقي|where (do i|can i|to) find|tell me about|معلومات عن|info|لماذا|why |هل |is it|can i|can you tell|ما فائده|ما استخدام|what does)/) && !has(/^(كيف حالك|how are you)/)) {
    return { intent: 'ask', args: { text: raw } };
  }

  // ---------------------------------------------------------------- حركة
  if (has(/(اتبعني|تبعني|اتبع|follow)/)) {
    const who = raw.match(/(?:follow|اتبع)\s+(?!me)([A-Za-z0-9_]{3,16})/i);
    return { intent: 'follow', args: { player: who ? who[1] : null } };
  }
  if (has(/(ابق|ابقي|stay|خليك هنا|ابقا هنا)/) && has(/(هنا|here|مكانك|place)/)) return { intent: 'stay' };
  if (has(/(ارجع الي البيت|روح البيت|روح للبيت|عد الي البيت|go home|return home|back home|اذهب الي البيت|اذهب للبيت|ارجع للبيت|ارجع البيت|عد للبيت)/)) return { intent: 'goHome' };
  if (has(/(هذا بيتك|ضع بيتك هنا|احفظ هذا المكان|احفظ المكان|اذكر هذا المكان|save (this )?(place|location|spot)|remember this|set home|sethome|mark (this )?(place|location|spot)|this is home|set waypoint)/)) {
    const nm = raw.match(/(?:باسم|name|as|called|اسمه)\s+([^\s]+)/i);
    const isHome = has(/(بيتك|home)/);
    return { intent: 'saveLocation', args: { name: isHome ? 'home' : nm ? nm[1] : `loc${Date.now() % 10000}` } };
  }
  if (has(/^(تعال|تعالي|هلم|come|come here|هنا|here)/) && !has(/(سيرفر|server)/)) {
    const who = raw.match(/(?:تعال(?:ي)?\s+(?:الي|ل|عند)|come to)\s+([A-Za-z0-9_]{3,16})/i);
    return { intent: 'come', args: { player: who ? who[1] : null } };
  }
  if (has(/(اذهب|روح|امش|اتجه|go to|goto|walk to|move to|head to|travel to|اركض)/)) {
    const nums = (raw.match(/-?\d+(?:\.\d+)?/g) || []).map(Number);
    if (nums.length >= 3) return { intent: 'goto', args: { x: nums[0], y: nums[1], z: nums[2] } };
    if (nums.length === 2) return { intent: 'goto', args: { x: nums[0], z: nums[1] } };
    // مكان محفوظ؟
    for (const name of Object.keys(ctx.locations || {})) {
      if (n.includes(norm(name))) return { intent: 'goto', args: { location: name } };
    }
    const who = raw.match(/(?:الي|ل|to|عند)\s+([A-Za-z0-9_]{3,16})\s*$/i);
    if (who) return { intent: 'goto', args: { player: who[1] } };
    // اذهب إلى أقرب (بلوك)
    const item = kb?.resolveItem(stripFiller(extractCount(raw).rest.replace(/(اذهب|روح|امش|اتجه|الي|go|to|nearest|اقرب)/gi, ' ')));
    if (item) return { intent: 'locate', args: { item, goto: true } };
    return { intent: 'unknown' };
  }
  if (has(/(استكشف|explore|تجول|wander|اكتشف المنطقه|ابحث عن مكان جديد)/)) return { intent: 'explore' };

  // ---------------------------------------------------------------- نوم
  if (has(/(نام|اذهب للنوم|اذهب للسرير|sleep|go to bed|نوم)/) && !has(/(كيف|how)/)) return { intent: 'sleep' };
  if (has(/(استيقظ|wake up|اصحي)/)) return { intent: 'wake' };

  // ---------------------------------------------------------------- قتال
  if (has(/(احرسني|احمني|حراسه|احرس|guard|protect|defend|bodyguard)/)) return { intent: 'guard', args: { player: null } };
  if (has(/(هاجم|اقتل|اضرب|kill|attack|fight|slay|destroy all|اهجم)/)) {
    const nOnly = raw.replace(/(هاجم|اقتل|اضرب|kill|attack|fight|slay|all|every|كل|جميع)/gi, ' ').trim();
    const mob = kb?.resolveMob(stripFiller(nOnly)) || kb?.resolveMob(nOnly.split(/\s+/).pop());
    if (mob) return { intent: 'attack', args: { mob, all: has(/(كل|جميع|all|every)/), count: extractCount(raw).count } };
    const pl = raw.split(/\s+/).filter((w) => /^[A-Za-z0-9_]{3,16}$/.test(w) && !/^(kill|attack|fight|slay|all|every|the|please|bot)$/i.test(w)).pop();
    if (pl) return { intent: 'attack', args: { player: pl } };
    if (has(/(كل|جميع|all|every)/) || has(/(وحوش|monsters|mobs|hostile|اعداء|enemies)/)) return { intent: 'attack', args: { hostile: true } };
    return { intent: 'attack', args: { hostile: true } };
  }

  // ---------------------------------------------------------------- أنشطة
  if (has(/(اصطد سمك|اصطاد سمك|صيد السمك|fish|fishing|اصطد سمك)/)) return { intent: 'fish', args: { count: extractCount(raw).count || 3 } };
  if (has(/(ازرع|حصاد|احصد|harvest|farm|plant crops|مزرعه|اعتني بالمزرعه)/) && !has(/(كيف|how)/)) return { intent: 'farm' };
  if (has(/(ملجا|ماوي|shelter|ابني بيت|ابن بيت|ابني لي بيت|build (a |me a )?(house|shelter|base)|احمي نفسك)/) && !has(/(كيف|how)/)) return { intent: 'shelter' };
  if (has(/^(كل|اكل|تغدي|eat|eat food|eat something)/)) return { intent: 'eat' };
  if (has(/(اصطاد|صيد|hunt|اصطد)/)) {
    const mob = kb?.resolveMob(stripFiller(raw.replace(/(اصطاد|اصطد|صيد|hunt)/gi, ' ')));
    return { intent: 'hunt', args: { mob: mob || null, count: extractCount(raw).count || 3 } };
  }
  if (has(/(اصهر|اسبك|smelt|cook|اشوي|شوي|اطبخ)/) && !has(/(كيف|how)/)) {
    const { count, rest } = extractCount(raw);
    const item = kb?.resolveItem(stripFiller(norm(rest).replace(/(اصهر|اسبك|smelt|cook|اشوي|شوي|اطبخ)/g, ' ')));
    return { intent: 'smelt', args: { item, count: count || 1 } };
  }
  if (has(/(ارمي|اسقط|drop|toss|تخلص من)/)) {
    const { count, rest } = extractCount(raw);
    const item = kb?.resolveItem(stripFiller(norm(rest).replace(/(ارمي|اسقط|drop|toss|تخلص من)/g, ' ')));
    return { intent: 'drop', args: { item, count } };
  }
  if (has(/(خزن|ضع في الصندوق|store|deposit|ضع الاغراض|افرغ حقيبتك)/)) return { intent: 'deposit' };
  if (has(/(البس|جهز نفسك|equip|wear|armor up)/)) {
    const item = kb?.resolveItem(stripFiller(norm(raw).replace(/(البس|جهز نفسك|equip|wear|armor up)/g, ' ')));
    return { intent: 'equip', args: { item } };
  }
  if (has(/^(قل|say|اكتب|tell everyone)\s+/)) return { intent: 'say', args: { text: raw.replace(/^(قل|say|اكتب|tell everyone)\s+/i, '') } };
  if (has(/^(تعلم|learn|علم نفسك|teach yourself)\s+/)) return { intent: 'learn', args: { text: raw.replace(/^(تعلم|learn|علم نفسك|teach yourself)\s+/i, '') } };

  // ---------------------------------------------------------------- إعطاء / إحضار
  if (has(/(اعطني|اعطيني|اعطيه|give me|هات لي|هات لى|bring me|جيب لي|اجلب لي|احضر لي|get me|fetch me|ناولني)/)) {
    const { count, rest } = extractCount(raw);
    const item = kb?.resolveItem(stripFiller(norm(rest).replace(/(اعطني|اعطيني|اعطيه|give me|هات لي|bring me|جيب لي|اجلب لي|احضر لي|get me|fetch me|ناولني)/g, ' ')));
    if (item) return { intent: 'give', args: { item, count: count || 1 } };
  }

  // ---------------------------------------------------------------- بحث عن
  if (has(/(ابحث عن|دور علي|دور ع|find|locate|search for|وين اقرب|اقرب)/)) {
    const item = kb?.resolveItem(stripFiller(norm(raw).replace(/(ابحث عن|دور علي|find|locate|search for|وين اقرب|اقرب|nearest)/g, ' ')));
    if (item) return { intent: 'locate', args: { item } };
  }

  // ---------------------------------------------------------------- صنع / جمع (عام)
  const makeVerb = has(/(اصنع|اعمل|صنع|craft|make|اعملي|build me|اصنعلي)/);
  const getVerb = has(/(اجمع|عدن|احفر|اقطع|جيب|هات|احضر|اجلب|جب|get|collect|mine|gather|chop|bring|fetch|obtain|need|احتاج|جمع|خذ|اكسب|حصل)/);
  if (makeVerb || getVerb) {
    const { count, rest } = extractCount(raw);
    const cleaned = stripFiller(
      norm(rest).replace(/(اصنع|اعمل|صنع|craft|make|اعملي|build me|اصنعلي|اجمع|عدن|احفر|اقطع|جيب|هات|احضر|اجلب|جب|get|collect|mine|gather|chop|bring|fetch|obtain|need|احتاج|جمع|خذ|اكسب|حصل)/g, ' '),
    );
    const item = kb?.resolveItem(cleaned) || kb?.resolveItem(raw);
    if (item) return { intent: 'acquire', args: { item, count, craftOnly: makeVerb } };
    if (cleaned) return { intent: 'acquire', args: { item: null, text: cleaned, count } };
  }

  // ---------------------------------------------------------------- محادثة
  if (has(/^(مرحبا|اهلا|هلا|سلام|السلام عليكم|hello|hi|hey|yo|صباح|مساء)/)) return { intent: 'greet' };
  if (has(/(شكرا|thanks|thank you|تسلم|مشكور)/)) return { intent: 'thanks' };

  return null;
}

module.exports = { parse, extractCount, HOST_RE };
