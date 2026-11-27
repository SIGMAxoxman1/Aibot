'use strict';
/**
 * أسماء عربية (ولهجات شائعة) → الأسماء الداخلية في ماين كرافت.
 * المفاتيح تُطبَّع (بدون تشكيل/همزات) قبل المقارنة.
 */
const ITEMS = {
  خشب: 'oak_log', جذع: 'oak_log', جذوع: 'oak_log', شجر: 'oak_log', شجره: 'oak_log', اشجار: 'oak_log', خشب_بلوط: 'oak_log',
  الواح: 'oak_planks', لوح: 'oak_planks', 'الواح خشب': 'oak_planks', بلانكس: 'oak_planks',
  عصي: 'stick', عصا: 'stick', ستيك: 'stick',
  حجر: 'cobblestone', حجاره: 'cobblestone', كوبل: 'cobblestone', كوبلستون: 'cobblestone', 'حجر عادي': 'cobblestone', 'حجر املس': 'stone',
  فحم: 'coal', كول: 'coal', 'فحم نباتي': 'charcoal',
  حديد: 'iron_ingot', 'حديد خام': 'raw_iron', 'سبيكه حديد': 'iron_ingot', 'سبايك حديد': 'iron_ingot', ايرون: 'iron_ingot',
  ذهب: 'gold_ingot', 'ذهب خام': 'raw_gold', 'سبيكه ذهب': 'gold_ingot', جولد: 'gold_ingot',
  نحاس: 'copper_ingot', 'نحاس خام': 'raw_copper',
  الماس: 'diamond', دايموند: 'diamond', الماظ: 'diamond', دايمند: 'diamond',
  زمرد: 'emerald', ايميرالد: 'emerald',
  لازورد: 'lapis_lazuli', لابيس: 'lapis_lazuli',
  ريدستون: 'redstone', ريد: 'redstone', 'غبار احمر': 'redstone',
  كوارتز: 'quartz', نذرايت: 'netherite_ingot', نثرايت: 'netherite_ingot', نيذرايت: 'netherite_ingot',
  'حطام قديم': 'ancient_debris', اوبسيديان: 'obsidian', 'زجاج بركاني': 'obsidian',
  رمل: 'sand', حصى: 'gravel', تراب: 'dirt', طين: 'clay_ball', زجاج: 'glass', 'زجاج شفاف': 'glass',
  عشب: 'grass_block', بذور: 'wheat_seeds', قمح: 'wheat', خبز: 'bread', تفاح: 'apple', جزر: 'carrot', بطاطس: 'potato', بطاطا: 'potato',
  لحم: 'cooked_beef', ستيك_لحم: 'cooked_beef', 'لحم بقر': 'beef', 'لحم مشوي': 'cooked_beef', 'ستيك': 'cooked_beef', 'لحم خنزير': 'porkchop', دجاج: 'chicken', 'لحم دجاج': 'chicken',
  سمك: 'cooked_cod', سلمون: 'cooked_salmon', 'تفاح ذهبي': 'golden_apple', بيض: 'egg', حليب: 'milk_bucket', سكر: 'sugar', كعك: 'cake', كيك: 'cake',
  عظم: 'bone', عظام: 'bone', 'مسحوق عظم': 'bone_meal', ورق: 'paper', كتاب: 'book', جلد: 'leather', ريش: 'feather', خيط: 'string', 'بارود': 'gunpowder', بارود_: 'gunpowder',
  لؤلؤ: 'ender_pearl', 'لؤلؤه اندر': 'ender_pearl', 'لؤلؤة الاندر': 'ender_pearl', 'عصا بليز': 'blaze_rod', 'بليز': 'blaze_rod', 'مسحوق بليز': 'blaze_powder',
  'عين الاندر': 'ender_eye', صوف: 'white_wool', 'صوف ابيض': 'white_wool',
  طاوله: 'crafting_table', 'طاولة صنع': 'crafting_table', 'طاوله صنع': 'crafting_table', 'طاوله الصنع': 'crafting_table', 'ورشه': 'crafting_table',
  فرن: 'furnace', فرن_: 'furnace', صندوق: 'chest', شيست: 'chest', سرير: 'white_bed', بيد: 'white_bed',
  مشعل: 'torch', مشاعل: 'torch', تورش: 'torch', سلم: 'ladder', سلالم: 'ladder', باب: 'oak_door', سياج: 'oak_fence', بوابه: 'oak_fence_gate',
  دلو: 'bucket', سطل: 'bucket', 'دلو ماء': 'water_bucket', 'دلو حمم': 'lava_bucket', 'سطل ماء': 'water_bucket', 'سطل حمم': 'lava_bucket',
  قداحه: 'flint_and_steel', 'قداحة': 'flint_and_steel', ولاعه: 'flint_and_steel', صوان: 'flint', زناد: 'flint',
  قوس: 'bow', سهم: 'arrow', سهام: 'arrow', كروسبو: 'crossbow', درع: 'shield', ترس: 'shield', ترايدنت: 'trident', 'صنارة': 'fishing_rod', 'سنارة': 'fishing_rod', 'صنارة صيد': 'fishing_rod',
  مقص: 'shears', 'مقص صوف': 'shears', 'كرة ثلج': 'snowball', 'تي ان تي': 'tnt', تيانتي: 'tnt', 'متفجرات': 'tnt',
  'اوتاد': 'stick', 'منجنيق': 'piston', مكبس: 'piston', 'قمع': 'hopper', 'حامل تخمير': 'brewing_stand', 'طاولة سحر': 'enchanting_table', 'طاوله سحر': 'enchanting_table', سندان: 'anvil', 'مكتبه': 'bookshelf', 'رف كتب': 'bookshelf',
  'توتيم': 'totem_of_undying', 'توتم': 'totem_of_undying', 'الايترا': 'elytra', 'اجنحه': 'elytra', 'قارب': 'oak_boat', 'عربه': 'minecart', 'سكه': 'rail',
};

// المواد (للأدوات والدروع)
const MATERIALS = {
  خشب: 'wooden', خشبي: 'wooden', خشبيه: 'wooden', خشبيا: 'wooden',
  حجر: 'stone', حجري: 'stone', حجريه: 'stone',
  حديد: 'iron', حديدي: 'iron', حديديه: 'iron',
  ذهب: 'golden', ذهبي: 'golden', ذهبيه: 'golden',
  الماس: 'diamond', الماسي: 'diamond', الماسيه: 'diamond', دايموند: 'diamond',
  نذرايت: 'netherite', نثرايت: 'netherite', نيذرايت: 'netherite',
  جلد: 'leather', جلدي: 'leather', جلديه: 'leather',
  سلاسل: 'chainmail', سلسله: 'chainmail',
};

const TOOL_TYPES = {
  معول: 'pickaxe', بيكاكس: 'pickaxe', بيكاكسه: 'pickaxe', كوريك: 'pickaxe', 'فاس تعدين': 'pickaxe', بكسه: 'pickaxe', 'معول تعدين': 'pickaxe', ' pickaxe': 'pickaxe',
  فاس: 'axe', بلطه: 'axe',
  مجرفه: 'shovel', جاروف: 'shovel', مجرفة: 'shovel', رفش: 'shovel', شوفل: 'shovel',
  منجل: 'hoe', مزمه: 'hoe', 'معول زراعه': 'hoe', 'معول زراعي': 'hoe',
  سيف: 'sword', سيوف: 'sword',
  خوذه: 'helmet', قبعه: 'helmet', خوذة: 'helmet',
  صدريه: 'chestplate', صدره: 'chestplate', 'قميص': 'chestplate', 'درع صدر': 'chestplate',
  بنطلون: 'leggings', سروال: 'leggings', 'بنطال': 'leggings',
  حذاء: 'boots', جزمه: 'boots', جزمة: 'boots', 'احذيه': 'boots',
};

const MOB_ALIASES = {
  زومبي: 'zombie', زمبي: 'zombie', زومبى: 'zombie', هيكل: 'skeleton', 'هيكل عظمي': 'skeleton', سكيليتون: 'skeleton', سكلتون: 'skeleton',
  كريبر: 'creeper', كريبير: 'creeper', عنكبوت: 'spider', 'عنكبوت الكهف': 'cave_spider',
  اندرمان: 'enderman', ايندرمان: 'enderman', ساحره: 'witch', سلايم: 'slime', فانتوم: 'phantom',
  بقره: 'cow', بقر: 'cow', خنزير: 'pig', خروف: 'sheep', غنم: 'sheep', دجاجه: 'chicken', ارنب: 'rabbit',
  بليز: 'blaze', غاست: 'ghast', واردن: 'warden', ويذر: 'wither', تنين: 'ender_dragon', 'تنين الاندر': 'ender_dragon',
  ذئب: 'wolf', قروي: 'villager', حصان: 'horse', غولم: 'iron_golem', 'غولم حديدي': 'iron_golem', غريق: 'drowned',
  بيغلن: 'piglin', 'سمكه فضيه': 'silverfish', مغير: 'pillager', وحش: 'zombie', وحوش: 'zombie',
};

module.exports = { ITEMS, MATERIALS, TOOL_TYPES, MOB_ALIASES };
