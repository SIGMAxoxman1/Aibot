'use strict';
/**
 * LLM محلي مفتوح المصدر عبر Ollama (يعمل على نفس الجهاز/الـ Codespace، بدون أي API خارجي).
 * النموذج الافتراضي: qwen2.5:3b (قوي في العربية والإنجليزية وفهم التعليمات وإخراج JSON).
 * يتم تنزيله تلقائياً عند أول تشغيل (scripts/setup-ai.sh أو تلقائياً من البوت).
 * إن لم يكن Ollama متاحاً يعمل البوت بالكامل بمحرك القواعد + قاعدة المعرفة.
 */
const { spawn, spawnSync } = require('child_process');
const { config } = require('./config');
const log = require('./logger');

const state = {
  available: false,
  installed: false,
  models: [],
  pulling: null, // {model, status, percent}
  lastCheck: 0,
  lastError: null,
  calls: 0,
  avgMs: 0,
  failures: 0, // عدد فشل الفحص المتتالي
  lastOk: 0,
  warmed: false,
  starting: false,
};

let serveProc = null;

/** يشغّل `ollama serve` تلقائياً إن كان مثبتاً وغير شغّال (يعمل فقط عندما يكون العنوان محلياً). */
function tryStartServer() {
  if (state.starting || serveProc) return;
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(config.llm.host)) return;
  const which = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['ollama'], { encoding: 'utf8' });
  if (which.status !== 0) {
    state.lastError = 'ollama غير مثبّت: شغّل  bash scripts/setup-ai.sh';
    return;
  }
  state.starting = true;
  log.info('🚀 Ollama غير شغّال — جاري تشغيله تلقائياً...');
  try {
    serveProc = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', env: process.env });
    serveProc.on('exit', () => {
      serveProc = null;
    });
    serveProc.on('error', (e) => {
      log.warn(`تعذر تشغيل ollama: ${e.message}`);
      serveProc = null;
    });
    serveProc.unref();
  } catch (e) {
    log.warn(`تعذر تشغيل ollama: ${e.message}`);
  }
  setTimeout(() => {
    state.starting = false;
  }, 15000).unref?.();
}

function base() {
  return config.llm.host.replace(/\/$/, '');
}

async function http(path, body, timeoutMs = 8000, method) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(base() + path, {
      method: method || (body ? 'POST' : 'GET'),
      headers: body ? { 'content-type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  } finally {
    clearTimeout(t);
  }
}

async function refresh() {
  if (!config.llm.enabled) {
    state.available = false;
    return state;
  }
  try {
    // مهلة أطول: على المعالج (CPU) قد يتأخر Ollama في الرد أثناء توليد نص
    const res = await http('/api/tags', null, 15000);
    const j = await res.json();
    if (!state.available) log.info('🧠 Ollama متصل ✅');
    state.available = true;
    state.failures = 0;
    state.lastOk = Date.now();
    state.models = (j.models || []).map((m) => m.name);
    const want = config.llm.model;
    state.installed = state.models.some((m) => m === want || m.split(':')[0] === want || m === `${want}:latest`);
    state.lastError = null;
    if (!state.installed && config.llm.autoPull && !state.pulling) pull(want).catch(() => {});
    if (state.installed && !state.warmed) warm();
  } catch (e) {
    state.failures++;
    state.lastError = e.message;
    // لا نعلن «غير متاح» من أول فشل (قد يكون بطئاً مؤقتاً): ننتظر فشلين متتاليين أو 60ث بلا نجاح
    if (state.failures >= 2 || Date.now() - state.lastOk > 60000) {
      if (state.available) log.warn(`LLM (Ollama) غير متاح الآن: ${e.message}`);
      state.available = false;
      state.warmed = false;
      tryStartServer();
    }
  }
  state.lastCheck = Date.now();
  return state;
}

/** تحميل النموذج في الذاكرة مسبقاً كي لا يتأخر أول رد. */
async function warm() {
  if (state.warmed) return;
  state.warmed = true;
  try {
    await http('/api/generate', { model: config.llm.model, prompt: 'hi', stream: false, keep_alive: '30m', options: { num_predict: 1 } }, 5 * 60000);
    log.info(`🔥 النموذج ${config.llm.model} جاهز في الذاكرة`);
  } catch (e) {
    state.warmed = false;
    log.warn(`فشل تسخين النموذج: ${e.message}`);
  }
}

async function pull(model) {
  if (state.pulling) return;
  state.pulling = { model, status: 'starting', percent: 0 };
  log.info(`⬇️ تنزيل نموذج الذكاء الاصطناعي ${model} (مرة واحدة فقط)...`);
  try {
    const res = await http('/api/pull', { name: model, stream: true }, 6 * 3600e3);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try {
          const j = JSON.parse(line);
          state.pulling = {
            model,
            status: j.status,
            percent: j.total ? Math.round(((j.completed || 0) / j.total) * 100) : state.pulling?.percent || 0,
          };
        } catch {
          /* تجاهل */
        }
      }
    }
    log.info(`✅ تم تنزيل النموذج ${model}`);
  } catch (e) {
    log.error(`فشل تنزيل النموذج: ${e.message}`);
    state.lastError = e.message;
  } finally {
    state.pulling = null;
    await refresh();
  }
}

function extractJson(text) {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    /* حاول الاستخراج */
  }
  const fence = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const candidate = fence ? fence[1] : text;
  const a = candidate.indexOf('{');
  const b = candidate.lastIndexOf('}');
  if (a >= 0 && b > a) {
    try {
      return JSON.parse(candidate.slice(a, b + 1));
    } catch {
      /* لا شيء */
    }
  }
  return null;
}

async function chat(messages, { json = false, temperature = 0.2, timeoutMs, maxTokens = 600, extra = {} } = {}) {
  if (!config.llm.enabled || !state.available || !state.installed) throw new Error('llm_unavailable');
  const started = Date.now();
  const res = await http(
    '/api/chat',
    {
      model: config.llm.model,
      messages,
      stream: false,
      ...(json ? { format: 'json' } : {}),
      options: { temperature, num_ctx: 4096, num_predict: maxTokens, ...extra },
      keep_alive: '30m',
    },
    timeoutMs || config.llm.timeoutMs,
  );
  const j = await res.json();
  const ms = Date.now() - started;
  state.calls++;
  state.avgMs = state.avgMs ? state.avgMs * 0.8 + ms * 0.2 : ms;
  return j.message?.content || '';
}

function ready() {
  return config.llm.enabled && state.available && state.installed;
}

const PLAN_SYSTEM = (catalog) => `You are the planning brain of a Minecraft Java Edition player bot. The user speaks Arabic or English.
Convert the user's request into a JSON plan. Respond with ONLY JSON of the form:
{"reply": "short friendly reply in the user's language", "actions": [{"skill": "<name>", "args": {...}}]}
Rules:
- Use only skills from the catalog. Use real Minecraft item ids (snake_case, e.g. iron_pickaxe, oak_log, cooked_beef).
- Break big goals into multiple ordered actions. Prefer "acquire" for anything obtainable (it handles crafting/mining/smelting automatically).
- If the request is just a question or chat, return an empty actions list and put the answer in "reply".
- Never invent skills. Keep reply under 200 characters.
Skill catalog:
${catalog}`;

async function plan(text, context, catalog, kbContext = '') {
  const sys = PLAN_SYSTEM(catalog);
  const user = `Context: ${context}\n${kbContext ? `Knowledge: ${kbContext}\n` : ''}Request: ${text}`;
  const out = await chat([{ role: 'system', content: sys }, { role: 'user', content: user }], { json: true, temperature: 0.1 });
  const j = extractJson(out);
  if (!j) throw new Error('llm_bad_json');
  return { reply: typeof j.reply === 'string' ? j.reply : '', actions: Array.isArray(j.actions) ? j.actions.slice(0, 12) : [] };
}

async function replan(task, error, context, catalog) {
  const sys = PLAN_SYSTEM(catalog);
  const user = `Context: ${context}\nA task FAILED. Task: ${JSON.stringify(task)}\nError: ${error}\nPropose a different short sequence of actions that works around the problem (or an empty list if impossible).`;
  const out = await chat([{ role: 'system', content: sys }, { role: 'user', content: user }], { json: true, temperature: 0.3 });
  const j = extractJson(out);
  if (!j) throw new Error('llm_bad_json');
  return { reply: j.reply || '', actions: Array.isArray(j.actions) ? j.actions.slice(0, 8) : [] };
}

const CJK = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

/** ينظف رد النموذج: يزيل الماركداون/البادئات ويقصّه لحجم رسالة ماين كرافت */
function cleanReply(t) {
  let out = String(t || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^\s*(assistant|bot|ai|المساعد|البوت)\s*[:：]\s*/i, '')
    .replace(/[*_#`>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (/^".*"$/.test(out)) out = out.slice(1, -1);
  if (out.length > 230) {
    const cut = out.slice(0, 230);
    const i = Math.max(cut.lastIndexOf('.'), cut.lastIndexOf('؟'), cut.lastIndexOf('!'), cut.lastIndexOf('،'));
    out = i > 80 ? cut.slice(0, i + 1) : cut + '…';
  }
  return out;
}

/**
 * محادثة طبيعية. history = [{role:'user'|'assistant', content}] آخر الرسائل مع هذا اللاعب.
 * يمنع الانحراف للصينية، ويعيد المحاولة مرة بتعليمات أشد إن خرج الرد معطوباً.
 */
async function converse(text, context, kbContext = '', lang = 'ar', history = [], persona = {}) {
  const name = persona.name || 'AIPlayer';
  const langRule = lang === 'ar'
    ? 'Reply ONLY in Arabic (simple, friendly, you may use light Egyptian/Gulf dialect like the user). Never use Chinese/Japanese/English words except Minecraft item names.'
    : "Reply in the user's language (English unless they write otherwise).";
  const sys = `You are "${name}", a smart, friendly AI player living inside a Minecraft Java Edition server. You can mine, craft, fight, explore and chat with players.
${langRule}
Style: natural and short — 1 or 2 sentences, under 200 characters, no lists, no markdown, no emojis spam (max one). Talk like a teammate, not like a manual.
Be honest: if you don't know a Minecraft fact, say so briefly. If the player asks you to DO something, say you will and what first.
Your current state (use it when relevant): ${context}`;
  const msgs = [{ role: 'system', content: sys }];
  if (kbContext) msgs.push({ role: 'system', content: `Minecraft facts that may help: ${kbContext}` });
  for (const h of history.slice(-8)) msgs.push(h);
  msgs.push({ role: 'user', content: text });
  const run = async (temperature, strict) => {
    const m = strict ? [...msgs.slice(0, 1), { role: 'system', content: `IMPORTANT: ${langRule} Keep it under 2 short sentences.` }, ...msgs.slice(1)] : msgs;
    return cleanReply(await chat(m, { temperature, maxTokens: 130, timeoutMs: 60000, extra: { repeat_penalty: 1.12, top_p: 0.9 } }));
  };
  let out = await run(0.55, false);
  if (!out || (lang === 'ar' && (CJK.test(out) || !/[\u0600-\u06FF]/.test(out))) || CJK.test(out)) out = await run(0.3, true);
  if (!out || CJK.test(out)) throw new Error('llm_bad_reply');
  return out;
}

async function writeSkill(description, apiDoc) {
  const sys = `You write JavaScript for a Minecraft mineflayer bot sandbox. Output ONLY JSON: {"name":"snake_case_name","description":"...","code":"..."}.
"code" is the BODY of an async function with parameters (api, args). Use only the api below and plain JavaScript (no require, no import, no process, no eval).
Always check results and use api.check() inside long loops. Keep it under 60 lines.
API:\n${apiDoc}`;
  const out = await chat([{ role: 'system', content: sys }, { role: 'user', content: `Write a skill: ${description}` }], { json: true, temperature: 0.2, maxTokens: 900 });
  const j = extractJson(out);
  if (!j || typeof j.code !== 'string') throw new Error('llm_bad_skill');
  return j;
}

async function reflect(summary) {
  const sys = 'You are the self-review module of a Minecraft bot. Given stats and recent failures, write ONE concise actionable lesson (max 160 chars) in English.';
  return (await chat([{ role: 'system', content: sys }, { role: 'user', content: summary }], { temperature: 0.3, maxTokens: 80 })).trim();
}

let timer = null;
function startMonitor() {
  refresh();
  clearInterval(timer);
  timer = setInterval(refresh, 20000);
  timer.unref?.();
}

module.exports = { state, refresh, pull, chat, ready, plan, replan, converse, writeSkill, reflect, extractJson, startMonitor };
