'use strict';
// اختبار سريع: المعرفة + فهم اللغة + حساب المتطلبات (بدون سيرفر ماين كرافت)
const assert = require('assert');
process.env.BOT_DATA_DIR = require('os').tmpdir() + '/mcbot-test-' + process.pid;
const { Knowledge } = require('../src/knowledge');
const nlu = require('../src/nlu');
const kb = new Knowledge('1.20.4');
const p = (t) => nlu.parse(t, { kb, locations: {} });

assert.strictEqual(kb.resolveItem('معول الماس'), 'diamond_pickaxe');
assert.strictEqual(kb.resolveItem('iron sword'), 'iron_sword');
assert.strictEqual(p('اجمع 10 حديد').args.count, 10);
assert.strictEqual(p('ادخل سيرفر play.test.net:25566').args.port, 25566);
assert.strictEqual(p('غير اسمك الى Robo').intent, 'setName');
assert.strictEqual(p('kill zombie').args.mob, 'zombie');
assert.strictEqual(p('اتبعني').intent, 'follow');
const plan = kb.requirements('iron_pickaxe', 1);
assert(plan.steps.some((s) => s.item === 'iron_pickaxe'));
assert(plan.raw.raw_iron === 3);
assert(kb.answer('what is a creeper').text.includes('creeper'));
console.log('✅ bot smoke tests passed');
process.exit(0);
