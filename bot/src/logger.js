'use strict';
const { EventEmitter } = require('events');

const MAX = 600;
const buffer = [];
const emitter = new EventEmitter();
let seq = 0;

function push(level, msg, extra) {
  const text = typeof msg === 'string' ? msg : JSON.stringify(msg);
  const entry = { id: ++seq, t: Date.now(), level, msg: text };
  buffer.push(entry);
  if (buffer.length > MAX) buffer.shift();
  const line = `[${new Date(entry.t).toISOString().slice(11, 19)}] ${level.toUpperCase()} ${text}`;
  if (level === 'error') console.error(line, extra || '');
  else console.log(line, extra || '');
  emitter.emit('log', entry);
}

const log = {
  info: (m, e) => push('info', m, e),
  warn: (m, e) => push('warn', m, e),
  error: (m, e) => push('error', m, e),
  debug: (m, e) => {
    if (process.env.BOT_DEBUG) push('debug', m, e);
  },
  chat: (m) => push('chat', m),
  event: (m) => push('event', m),
  tail: (n = 100, afterId = 0) => buffer.filter((l) => l.id > afterId).slice(-n),
  emitter,
};

module.exports = log;
