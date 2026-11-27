'use strict';
/**
 * معرفة الوحوش: الخطورة (0-10)، الضرر التقريبي لكل ضربة (نصف قلب = 1)،
 * التكتيك المناسب، وهل هو عدائي دائماً.
 * tactic: melee = قتال قريب | kite = اضرب وتراجع | ranged = مهاجم بعيد (اقترب أو اختبئ)
 *         avoid = تجنّب نهائي | flee = اهرب فوراً | ignore = تجاهل ما لم يهاجمك
 */
const MOBS = {
  zombie: { ar: 'زومبي', danger: 3, dmg: 3, hp: 20, hostile: true, tactic: 'melee', drops: ['rotten_flesh'], note: 'يحرق في الشمس. يكسر الأبواب في الصعوبة العالية. الطفل أسرع.' },
  husk: { ar: 'هاسك', danger: 3, dmg: 3, hp: 20, hostile: true, tactic: 'melee', note: 'زومبي الصحراء لا يحترق ويسبب جوعاً.' },
  drowned: { ar: 'غريق', danger: 4, dmg: 3, hp: 20, hostile: true, tactic: 'melee', note: 'قد يحمل ترايدنت يرمي من بعيد.' },
  zombie_villager: { ar: 'قروي زومبي', danger: 3, dmg: 3, hp: 20, hostile: true, tactic: 'melee' },
  skeleton: { ar: 'هيكل عظمي', danger: 4, dmg: 4, hp: 20, hostile: true, tactic: 'ranged', note: 'يطلق سهاماً. اقترب بتعرج أو اختبئ خلف بلوك. يحترق بالشمس.' },
  stray: { ar: 'ستراي', danger: 4, dmg: 4, hp: 20, hostile: true, tactic: 'ranged', note: 'هيكل الثلج سهامه تبطئ.' },
  bogged: { ar: 'بوغد', danger: 4, dmg: 4, hp: 16, hostile: true, tactic: 'ranged', note: 'سهامه مسمومة.' },
  wither_skeleton: { ar: 'هيكل ويذر', danger: 7, dmg: 8, hp: 20, hostile: true, tactic: 'melee', note: 'يعطي تأثير الويذر. موجود في حصون النذر.' },
  creeper: { ar: 'كريبر', danger: 6, dmg: 22, hp: 20, hostile: true, tactic: 'kite', note: 'ينفجر قرب اللاعب. اضربه واركض للخلف أو اقتله من بعيد بقوس. لا تتركه يصل.' },
  spider: { ar: 'عنكبوت', danger: 3, dmg: 2, hp: 16, hostile: true, tactic: 'melee', note: 'يتسلق الجدران، محايد نهاراً.' },
  cave_spider: { ar: 'عنكبوت الكهف', danger: 4, dmg: 2, hp: 12, hostile: true, tactic: 'melee', note: 'سام. في المناجم المهجورة.' },
  enderman: { ar: 'إندرمان', danger: 6, dmg: 7, hp: 40, hostile: false, tactic: 'avoid', note: 'لا تنظر لعينيه. ضعيف أمام الماء. يعطي ender_pearl.' },
  endermite: { ar: 'إندرمايت', danger: 2, dmg: 2, hp: 8, hostile: true, tactic: 'melee' },
  silverfish: { ar: 'سمكة فضية', danger: 2, dmg: 1, hp: 8, hostile: true, tactic: 'melee' },
  witch: { ar: 'ساحرة', danger: 5, dmg: 5, hp: 26, hostile: true, tactic: 'ranged', note: 'ترمي جرعات. اقتلها بسرعة بالقتال القريب.' },
  slime: { ar: 'سلايم', danger: 2, dmg: 2, hp: 16, hostile: true, tactic: 'melee', note: 'ينقسم عند قتله.' },
  magma_cube: { ar: 'مكعب الصهارة', danger: 4, dmg: 4, hp: 16, hostile: true, tactic: 'melee' },
  phantom: { ar: 'فانتوم', danger: 5, dmg: 3, hp: 20, hostile: true, tactic: 'melee', note: 'يظهر لمن لم ينم 3 أيام. نم لتتجنبه.' },
  pillager: { ar: 'مغير', danger: 5, dmg: 5, hp: 24, hostile: true, tactic: 'ranged', note: 'يطلق سهام كروسبو. جزء من الغارات.' },
  vindicator: { ar: 'مدافع', danger: 7, dmg: 13, hp: 24, hostile: true, tactic: 'melee', note: 'فأس قوي جداً.' },
  evoker: { ar: 'مستحضر', danger: 7, dmg: 6, hp: 24, hostile: true, tactic: 'flee', note: 'يستحضر vex وأنياب. اقتله أولاً إن أمكن.' },
  vex: { ar: 'فكس', danger: 5, dmg: 9, hp: 14, hostile: true, tactic: 'melee' },
  ravager: { ar: 'مدمر', danger: 8, dmg: 12, hp: 100, hostile: true, tactic: 'flee', note: 'ضخم ويقذف. تجنبه بدون عتاد قوي.' },
  blaze: { ar: 'بليز', danger: 6, dmg: 6, hp: 20, hostile: true, tactic: 'ranged', note: 'يرمي كرات نار. استخدم كرات الثلج أو احتمِ. يعطي blaze_rod.' },
  ghast: { ar: 'غاست', danger: 7, dmg: 17, hp: 10, hostile: true, tactic: 'flee', note: 'كرات نار متفجرة. ردّها بالضرب أو اختبئ.' },
  piglin: { ar: 'بيغلن', danger: 4, dmg: 7, hp: 16, hostile: false, tactic: 'avoid', note: 'يعادي من لا يلبس ذهباً. يقايض الذهب.' },
  piglin_brute: { ar: 'بيغلن قوي', danger: 8, dmg: 13, hp: 50, hostile: true, tactic: 'flee', note: 'عدائي دائماً حتى مع الذهب.' },
  zombified_piglin: { ar: 'بيغلن زومبي', danger: 5, dmg: 8, hp: 20, hostile: false, tactic: 'avoid', note: 'محايد لكن إن ضربته يهاجمك القطيع كله.' },
  hoglin: { ar: 'هوغلن', danger: 6, dmg: 8, hp: 40, hostile: true, tactic: 'melee' },
  zoglin: { ar: 'زوغلن', danger: 6, dmg: 8, hp: 40, hostile: true, tactic: 'melee' },
  guardian: { ar: 'جارديان', danger: 5, dmg: 6, hp: 30, hostile: true, tactic: 'avoid', note: 'في معابد المحيط، ليزر.' },
  elder_guardian: { ar: 'جارديان عجوز', danger: 8, dmg: 8, hp: 80, hostile: true, tactic: 'avoid', note: 'يعطي إرهاق التعدين.' },
  shulker: { ar: 'شولكر', danger: 5, dmg: 4, hp: 30, hostile: true, tactic: 'avoid', note: 'في مدن الإند، يسبب طفو.' },
  warden: { ar: 'واردن', danger: 10, dmg: 30, hp: 500, hostile: true, tactic: 'flee', note: 'لا تقاتله أبداً. تسلل (sneak) وابتعد، يكتشف بالاهتزاز.' },
  wither: { ar: 'ويذر', danger: 10, dmg: 12, hp: 300, hostile: true, tactic: 'flee', note: 'زعيم يحتاج عتاداً كاملاً.' },
  ender_dragon: { ar: 'تنين الإند', danger: 10, dmg: 15, hp: 200, hostile: true, tactic: 'flee', note: 'دمّر بلورات الإند أولاً ثم اضربه عند الوقوف على النافورة.' },
  breeze: { ar: 'نسيم', danger: 5, dmg: 4, hp: 30, hostile: true, tactic: 'avoid', note: 'في غرف التحدي. يقذف رياحاً.' },
  iron_golem: { ar: 'غولم حديدي', danger: 7, dmg: 15, hp: 100, hostile: false, tactic: 'avoid', note: 'يدافع عن القرى. لا تضربه.' },
  wolf: { ar: 'ذئب', danger: 3, dmg: 4, hp: 8, hostile: false, tactic: 'ignore', note: 'يصبح عدائياً إن ضربته. يُروّض بالعظام.' },
  polar_bear: { ar: 'دب قطبي', danger: 5, dmg: 6, hp: 30, hostile: false, tactic: 'avoid', note: 'يهاجم إن اقتربت من صغيره.' },
  bee: { ar: 'نحلة', danger: 2, dmg: 2, hp: 10, hostile: false, tactic: 'avoid', note: 'لا تلمس خلاياها.' },
  llama: { ar: 'لاما', danger: 1, dmg: 1, hp: 22, hostile: false, tactic: 'ignore' },
  pufferfish: { ar: 'سمكة منتفخة', danger: 2, dmg: 1, hp: 3, hostile: false, tactic: 'avoid' },
  // مسالمة - مصدر طعام
  cow: { ar: 'بقرة', danger: 0, hp: 10, hostile: false, tactic: 'ignore', food: true, drops: ['beef', 'leather'] },
  pig: { ar: 'خنزير', danger: 0, hp: 10, hostile: false, tactic: 'ignore', food: true, drops: ['porkchop'] },
  sheep: { ar: 'خروف', danger: 0, hp: 8, hostile: false, tactic: 'ignore', food: true, drops: ['mutton', 'white_wool'] },
  chicken: { ar: 'دجاجة', danger: 0, hp: 4, hostile: false, tactic: 'ignore', food: true, drops: ['chicken', 'feather'] },
  rabbit: { ar: 'أرنب', danger: 0, hp: 3, hostile: false, tactic: 'ignore', food: true, drops: ['rabbit'] },
  cod: { ar: 'سمك', danger: 0, hp: 3, hostile: false, tactic: 'ignore', food: true },
  salmon: { ar: 'سلمون', danger: 0, hp: 3, hostile: false, tactic: 'ignore', food: true },
  mooshroom: { ar: 'بقرة الفطر', danger: 0, hp: 10, hostile: false, tactic: 'ignore', food: true },
  horse: { ar: 'حصان', danger: 0, hp: 20, hostile: false, tactic: 'ignore' },
  villager: { ar: 'قروي', danger: 0, hp: 20, hostile: false, tactic: 'ignore', protect: true },
  cat: { ar: 'قط', danger: 0, hp: 10, hostile: false, tactic: 'ignore' },
};

const AR_TO_MOB = Object.fromEntries(Object.entries(MOBS).map(([k, v]) => [v.ar, k]));

function info(name) {
  return MOBS[name] || null;
}

/** هل هذا الكيان عدائي/خطير حالياً؟ يعتمد على mcData.type أيضاً للوحوش غير المعروفة */
function threatProfile(entity) {
  const name = entity.name || '';
  const m = MOBS[name];
  if (m) return { name, ...m };
  if (entity.type === 'hostile') return { name, danger: 4, dmg: 4, hp: 20, hostile: true, tactic: 'melee' };
  return null;
}

module.exports = { MOBS, AR_TO_MOB, info, threatProfile };
