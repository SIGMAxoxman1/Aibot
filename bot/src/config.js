'use strict';
/**
 * إعدادات البوت - تُحفظ في data/config.json ويمكن تغييرها أثناء التشغيل
 * (من الموقع، من الـ API، أو من داخل ماين كرافت عبر الشات).
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DATA_DIR = process.env.BOT_DATA_DIR ? path.resolve(process.env.BOT_DATA_DIR) : path.join(ROOT, 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const CONFIG_FILE = path.join(DATA_DIR, 'config.json');

const env = process.env;
const defaults = {
  host: env.MC_HOST || 'localhost',
  port: Number(env.MC_PORT) || 25565,
  username: env.MC_USERNAME || 'AIPlayer',
  version: env.MC_VERSION || false, // false = اكتشاف تلقائي
  auth: env.MC_AUTH || 'offline', // offline | microsoft
  password: env.MC_PASSWORD || '',
  autoConnect: env.MC_AUTOCONNECT === 'true',
  autoReconnect: env.MC_AUTORECONNECT !== 'false',
  owners: (env.BOT_OWNERS || '').split(',').map((s) => s.trim()).filter(Boolean),
  language: env.BOT_LANG || 'ar',
  autonomous: env.BOT_AUTONOMOUS === 'true', // اللعب الذاتي عند الفراغ
  respondToAllChat: env.BOT_RESPOND_ALL === 'true', // الرد على أي رسالة دون ذكر اسمه
  viewDistance: Number(env.BOT_VIEW_DISTANCE) || 6, // مسافة الرؤية بالشانكات (أقل = ذاكرة أقل)
  chatPrefixes: ['!', 'bot', 'بوت', '@bot'],
  api: {
    port: Number(env.BOT_API_PORT) || 3001,
    host: env.BOT_API_HOST || '0.0.0.0',
    token: env.BOT_API_TOKEN || '',
  },
  llm: {
    enabled: env.LLM_ENABLED !== 'false',
    host: env.OLLAMA_HOST || 'http://127.0.0.1:11434',
    model: env.OLLAMA_MODEL || 'qwen2.5:3b',
    autoPull: env.LLM_AUTOPULL !== 'false',
    timeoutMs: Number(env.LLM_TIMEOUT_MS) || 90000,
  },
  safety: {
    fleeHealth: 7, // أقل صحة قبل الهروب
    eatBelow: 14, // الأكل عندما يقل الجوع عن هذا
    maxFallDistance: 3, // أقصى سقوط يقبله مخطط المسار
    allowPvp: false, // مهاجمة اللاعبين الآخرين تلقائياً
    breakBlocksNearHome: false,
  },
};

function deepMerge(base, extra) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [k, v] of Object.entries(extra || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') {
      out[k] = deepMerge(base[k], v);
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}

let saved = {};
try {
  saved = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
} catch {
  /* أول تشغيل */
}

// متغيرات البيئة لها الأولوية على الملف المحفوظ فقط للقيم الحساسة (api token)
const config = deepMerge(defaults, saved);
if (env.BOT_API_TOKEN) config.api.token = env.BOT_API_TOKEN;
if (env.OLLAMA_HOST) config.llm.host = env.OLLAMA_HOST;
if (env.OLLAMA_MODEL) config.llm.model = env.OLLAMA_MODEL;

let timer = null;
function save() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    try {
      const toSave = JSON.parse(JSON.stringify(config));
      delete toSave.api.token; // لا نحفظ التوكن في الملف
      delete toSave.password; // ولا كلمة المرور (الملف قد يُرفع كـ artifact)
      fs.writeFileSync(CONFIG_FILE, JSON.stringify(toSave, null, 2));
    } catch (e) {
      console.error('failed to save config', e.message);
    }
  }, 300);
}

function update(patch) {
  const merged = deepMerge(config, patch);
  for (const k of Object.keys(merged)) config[k] = merged[k];
  save();
  return config;
}

function publicView() {
  const c = JSON.parse(JSON.stringify(config));
  c.password = c.password ? '********' : '';
  c.api.token = c.api.token ? '********' : '';
  return c;
}

module.exports = { config, update, save, publicView, DATA_DIR, ROOT };
