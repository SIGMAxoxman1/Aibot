'use strict';
/**
 * واجهة HTTP للتحكم بالبوت (بدون اعتماديات): تُستخدم من لوحة التحكم ومن أي أداة خارجية.
 * إن ضبطت BOT_API_TOKEN يلزم إرساله في Authorization: Bearer <token> أو x-token.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { config, update: updateConfig, publicView } = require('./config');
const log = require('./logger');
const llm = require('./llm');
const skills = require('./skills');
const forge = require('./skillForge');
const { Ctx } = require('./ctx');

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > 1e6) {
        reject(new Error('body too large'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        reject(new Error('invalid json'));
      }
    });
  });
}

function startServer(brain) {
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, obj) => {
      res.writeHead(code, {
        'content-type': 'application/json; charset=utf-8',
        'access-control-allow-origin': '*',
        'access-control-allow-headers': 'content-type, authorization, x-token',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'cache-control': 'no-store',
      });
      res.end(JSON.stringify(obj));
    };
    if (req.method === 'OPTIONS') return send(204, {});
    const p = url.pathname.replace(/\/+$/, '') || '/';
    if (p === '/api/health') return send(200, { ok: true, service: 'minecraft-ai-bot', online: brain.connected });
    // صفحة لوحة التحكم المدمجة (ثابتة، لا تحوي أسراراً؛ الرمز يُرسل من المتصفح مع كل طلب API)
    if (p === '/' || p === '/index.html') {
      try {
        const html = fs.readFileSync(path.join(__dirname, '..', 'web', 'index.html'));
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
        return res.end(html);
      } catch {
        return send(200, { ok: true, service: 'minecraft-ai-bot', online: brain.connected });
      }
    }

    if (config.api.token) {
      const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-token'] || url.searchParams.get('token');
      if (tok !== config.api.token) return send(401, { ok: false, error: 'unauthorized' });
    }

    try {
      if (req.method === 'GET') {
        switch (p) {
          case '/api/state':
            return send(200, brain.snapshot());
          case '/api/logs':
            return send(200, { logs: log.tail(Number(url.searchParams.get('n')) || 120, Number(url.searchParams.get('after')) || 0) });
          case '/api/skills':
            return send(200, { skills: skills.names(), catalog: skills.catalog() });
          case '/api/config':
            return send(200, publicView());
          case '/api/memory':
            return send(200, { ...brain.mem.data, explored: Object.keys(brain.mem.data.explored).length });
          case '/api/knowledge': {
            const q = url.searchParams.get('q') || '';
            const lang = /[\u0600-\u06FF]/.test(q) ? 'ar' : 'en';
            return send(200, { q, ...brain.kb.answer(q, lang) });
          }
          case '/api/plan': {
            const item = brain.kb.resolveItem(url.searchParams.get('item') || '');
            if (!item) return send(404, { ok: false, error: 'unknown item' });
            const inv = brain.connected ? new Ctx(brain).inv() : {};
            const plan = brain.kb.requirements(item, Number(url.searchParams.get('count')) || 1, inv);
            return send(200, { item, ...plan, text: brain.kb.describeSteps(plan) });
          }
          default:
            return send(404, { ok: false, error: 'not found' });
        }
      }

      if (req.method === 'POST') {
        const body = await readBody(req);
        switch (p) {
          case '/api/command': {
            const origin = { user: body.user || config.owners[0] || 'web', type: 'api', replies: [] };
            await brain.handleText(String(body.text || ''), origin);
            return send(200, { ok: true, replies: origin.replies });
          }
          case '/api/say':
            brain.say(String(body.text || ''));
            return send(200, { ok: true });
          case '/api/connect': {
            const patch = {};
            for (const k of ['host', 'port', 'username', 'version', 'auth', 'password']) if (body[k] !== undefined && body[k] !== '') patch[k] = k === 'port' ? Number(body[k]) : body[k];
            brain.connect(patch).catch((e) => log.error(e.message));
            return send(200, { ok: true, connecting: `${patch.host || config.host}:${patch.port || config.port}` });
          }
          case '/api/disconnect':
            await brain.disconnect();
            return send(200, { ok: true });
          case '/api/stop':
            brain.cancelAll('user');
            return send(200, { ok: true });
          case '/api/autopilot':
            brain.autonomous = !!body.on;
            updateConfig({ autonomous: brain.autonomous });
            if (!body.on) brain.cancelAll('user');
            return send(200, { ok: true, autonomous: brain.autonomous });
          case '/api/task': {
            if (!skills.get(String(body.skill))) return send(400, { ok: false, error: 'unknown skill' });
            const t = brain.enqueue({ name: body.skill, args: body.args || {}, label: body.label || body.skill, source: 'api', requester: body.player });
            return send(200, { ok: true, task: t && { id: t.id } });
          }
          case '/api/config': {
            const allowed = {};
            for (const k of ['host', 'port', 'username', 'version', 'auth', 'password', 'owners', 'language', 'autoReconnect', 'autonomous', 'respondToAllChat', 'chatPrefixes', 'llm', 'safety']) if (body[k] !== undefined) allowed[k] = body[k];
            updateConfig(allowed);
            return send(200, { ok: true, config: publicView() });
          }
          case '/api/learn': {
            const name = await forge.forge(brain, String(body.description || ''));
            if (body.run) brain.enqueue({ name: `custom:${name}`, args: {}, label: `مهارة ${name}`, source: 'api' });
            return send(200, { ok: true, name });
          }
          case '/api/llm/pull':
            llm.pull(config.llm.model).catch(() => {});
            return send(200, { ok: true });
          default:
            return send(404, { ok: false, error: 'not found' });
        }
      }
      return send(405, { ok: false, error: 'method not allowed' });
    } catch (e) {
      log.error(`API ${p}: ${e.message}`);
      return send(500, { ok: false, error: e.message });
    }
  });

  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      log.warn(`المنفذ ${config.api.port} مستخدم بالفعل — يبدو أن نسخة أخرى من البوت تعمل. سأغلق.`);
      process.exit(0);
    }
    log.error(`API server error: ${e.message}`);
  });
  server.listen(config.api.port, config.api.host, () => log.info(`🌐 واجهة التحكم: http://${config.api.host}:${config.api.port}/api/state`));
  return server;
}

module.exports = { startServer };
