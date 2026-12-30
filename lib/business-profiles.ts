// Per-business tailoring, keyed by organization_settings.business_category (picked at sign-up or in Settings).
// Stored values are the first Arabic labels ever used, so existing stores keep working; `label` is what people see.
// No imports here: the Windows app and the checks load this file on its own.

/** Parts of the system a shop can switch on or off. Selling by weight has its own column. */
export type Feature = 'orders' | 'made' | 'expiry' | 'wholesale';
export const FEATURES: { key: Feature; label: string; hint: string }[] = [
  { key: 'orders', label: 'صالة وسفري وتوصيل', hint: 'نقطة البيع تسأل عن نوع الطلب ورقم الطاولة، وتطبع ورقة للمطبخ، والطاولة تبقى مفتوحة لحد ما يحاسب الزبون.' },
  { key: 'made', label: 'مواد بدون كمية', hint: 'للأكلات والخدمات: تنباع دائماً وما تنقص من المخزن وما يجيك عنها تنبيه نفاد.' },
  { key: 'expiry', label: 'تاريخ الصلاحية', hint: 'تكتب تاريخ الانتهاء بالمنتج، والرئيسية تنبهك قبل شهر.' },
  { key: 'wholesale', label: 'مفرد وجملة', hint: 'سعرين بنقطة البيع، والبيع بالدرزن والكارتون.' },
];
export type Features = Record<Feature, boolean>;

/** The words that change from shop to shop. Anything missing keeps the common wording. */
const WORDS = {
  sell: 'إنشاء فاتورة', sales: 'سجل المبيعات', stock: 'المخزون والمنتجات', item: 'المنتج', addItem: 'إضافة منتج جديد',
  cart: 'الفاتورة', hold: 'تعليق', held: 'الفواتير المعلقة', newSale: 'فاتورة جديدة',
};
export type Words = typeof WORDS;

type BusinessProfile = {
  label: string;
  hint: string;
  /** what the owner gets by choosing it, shown at sign-up and in Settings */
  gets: string[];
  on: Feature[];
  words?: Partial<Words>;
  /** menu: big photo cards. cards: photo beside the name. scan: small cards, for shops that live on the barcode. */
  catalog: 'menu' | 'cards' | 'scan';
  /** POS shows products as picture cards: customers and cashiers recognise items by look. */
  visual: boolean;
  /** suggested "نوع البيع" */
  channel: 'online' | 'physical' | 'both';
  /** ask about selling by weight; 'yes' also suggests it */
  weight?: 'ask' | 'yes';
  productExample: string;
  categories: string[];
  units: string[];
  tips: string[];
};

const PROFILES: Record<string, BusinessProfile> = {
  'أزياء': {
    label: 'ملابس وأزياء', hint: 'ملابس، أحذية، حقائب', on: ['wholesale'], catalog: 'cards', channel: 'both',
    gets: ['المنتجات تطلع بالصور بنقطة البيع', 'سعر مفرد وسعر جملة', 'تصنيفات جاهزة: رجالي، نسائي، أطفال'],
    visual: true, productExample: 'قميص قطن رجالي - أبيض - L',
    categories: ['رجالي', 'نسائي', 'أطفال', 'أحذية', 'حقائب', 'إكسسوارات'], units: ['قطعة', 'طقم', 'زوج', 'دزينة'],
    tips: ['أضف صورة لكل موديل حتى الكاشير يميّزه بسرعة بنقطة البيع.', 'اكتب القياس واللون باسم المنتج (مثلاً: L - أسود) حتى ينحسب مخزون كل قياس لوحده.', 'راجع «الأكثر مبيعاً» قبل كل موسم حتى تعرف شنو تطلب من المورد.'],
  },
  'عطور ومستحضرات تجميل': {
    label: 'عطور ومكياج', hint: 'عطور، بخور، عناية', on: ['wholesale', 'expiry'], catalog: 'cards', channel: 'both',
    gets: ['المنتجات تطلع بالصور بنقطة البيع', 'تنبيه قبل ما تنتهي الصلاحية', 'سعر مفرد وسعر جملة'],
    visual: true, productExample: 'عطر عود ملكي 100 مل',
    categories: ['رجالي', 'نسائي', 'للجنسين', 'بخور وعود', 'مكياج', 'عناية بالبشرة'], units: ['قطعة', 'علبة', 'مل', 'تولة'],
    tips: ['صور العطر تسهّل البيع: الزبون يتعرّف على الشكل أسرع من الاسم.', 'سجّل الحجم باسم المنتج (50 مل / 100 مل) حتى ما تختلط الأسعار.', 'استخدم سعر الجملة لزبائن التوزيع والمحلات.'],
  },
  'مواد غذائية': {
    label: 'سوبر ماركت ومواد غذائية', hint: 'أسواق، بقالة، مخازن مواد', on: ['wholesale', 'expiry'], catalog: 'scan', channel: 'physical', weight: 'yes',
    gets: ['نقطة بيع سريعة على الباركود', 'تنبيه قبل ما تنتهي الصلاحية', 'بيع بالوزن وبالكارتون'],
    visual: false, productExample: 'رز بسمتي 5 كغم',
    categories: ['مواد جافة', 'معلبات', 'ألبان وأجبان', 'مشروبات', 'منظفات', 'حلويات'], units: ['قطعة', 'كرتون', 'كغم', 'لتر', 'باكيت'],
    tips: ['امسح الباركود بنقطة البيع (F4) حتى تبيع أسرع وقت الزحمة.', 'حدّد «الحد الأدنى للتنبيه» للمواد اليومية حتى ما تخلص فجأة.', 'سجّل الكرتون والقطعة كمنتجين إذا تبيع بالجملة والمفرد.'],
  },
  'إلكترونيات': {
    label: 'موبايلات وإلكترونيات', hint: 'أجهزة وإكسسوارات', on: ['wholesale'], catalog: 'cards', channel: 'both',
    gets: ['المنتجات تطلع بالصور بنقطة البيع', 'سعر مفرد وسعر جملة', 'تصنيفات جاهزة: موبايلات، شواحن، سماعات'],
    visual: true, productExample: 'آيفون 15 برو 256GB',
    categories: ['موبايلات', 'إكسسوارات', 'لابتوبات', 'سماعات', 'شواحن وكيبلات'], units: ['قطعة', 'علبة'],
    tips: ['اكتب السعة واللون باسم الجهاز حتى تفرّق بين الموديلات.', 'استخدم الملاحظات للضمان أو الرقم التسلسلي.', 'راقب المنتجات الغالية بحد تنبيه صغير حتى ما يتجمد رأس المال.'],
  },
  'صيدلية': {
    label: 'صيدلية', hint: 'أدوية ومستلزمات طبية', on: ['expiry'], catalog: 'scan', channel: 'physical',
    words: { stock: 'الأدوية والمخزون', item: 'الدواء أو المنتج', addItem: 'إضافة دواء أو منتج' },
    gets: ['نقطة بيع سريعة على الباركود', 'تنبيه بالأدوية اللي قربت تنتهي', 'وحدات جاهزة: علبة، شريط، قنينة'],
    visual: false, productExample: 'باراسيتامول 500 ملغ',
    categories: ['أدوية', 'مكملات', 'عناية شخصية', 'مستلزمات طبية', 'أطفال'], units: ['علبة', 'شريط', 'قطعة', 'قنينة'],
    tips: ['امسح باركود العلبة بنقطة البيع (F4) لتجنب أخطاء الأسماء المتشابهة.', 'اكتب التركيز باسم الدواء (500 ملغ) حتى ما يختلط.', 'حدّد حد تنبيه للأدوية الأساسية حتى تطلبها قبل ما تخلص.'],
  },
  'قطع غيار': {
    label: 'قطع غيار', hint: 'سيارات ومعدات', on: ['wholesale'], catalog: 'cards', channel: 'physical',
    gets: ['المنتجات تطلع بالصور بنقطة البيع', 'سعر مفرد وسعر جملة', 'البحث برقم القطعة'],
    visual: true, productExample: 'فلتر زيت تويوتا كامري 2018',
    categories: ['محرك', 'فرامل', 'كهربائيات', 'زيوت وفلاتر', 'هيكل'], units: ['قطعة', 'طقم', 'لتر'],
    tips: ['اكتب الموديل والسنة باسم القطعة حتى تلقاها بسرعة بالبحث.', 'الصورة تفرق كثير بالقطع المتشابهة.', 'سجّل رقم القطعة الأصلي كباركود (SKU).'],
  },
  'مطعم وكافيه': {
    label: 'مطعم وكافيه', hint: 'أكل، كافيه، حلويات', on: ['orders', 'made'], catalog: 'menu', channel: 'physical', weight: 'ask',
    words: { sell: 'طلب جديد', sales: 'سجل الطلبات', stock: 'المنيو والمواد', item: 'الأكلة أو المادة', addItem: 'إضافة أكلة أو مادة', cart: 'الطلب', hold: 'إبقاء مفتوح', held: 'الطلبات المفتوحة', newSale: 'طلب جديد' },
    gets: ['المنيو يطلع بصور كبيرة', 'صالة برقم الطاولة، سفري، توصيل', 'ورقة للمطبخ بدون أسعار', 'الأكلات تنباع بدون ما تكتب كمية'],
    visual: true, productExample: 'كباب عراقي - نفر',
    categories: ['مشاوي', 'وجبات سريعة', 'مقبلات', 'مشروبات', 'حلويات'], units: ['نفر', 'قطعة', 'صحن', 'كوب'],
    tips: ['اكتب رقم الطاولة وخلّي الطلب مفتوح، وضيف عليه لحد ما يحاسب الزبون.', 'صورة الأكلة تخلي الكاشير يختارها بضغطة وحدة.', 'اكتب «بدون بصل» على الأكلة نفسها، تطلع بورقة المطبخ.'],
  },
  'متجر أونلاين': {
    label: 'بيج / متجر أونلاين', hint: 'انستغرام، فيسبوك، تيك توك', on: [], catalog: 'cards', channel: 'online',
    words: { sell: 'طلب جديد', sales: 'سجل الطلبات', cart: 'الطلب', held: 'الطلبات المعلقة', newSale: 'طلب جديد' },
    gets: ['كل طلب يبدأ أونلاين وبيه توصيل', 'اسم الزبون ورقمه وعنوانه أول شي', 'إرسال الفاتورة واتساب'],
    visual: true, productExample: 'فستان سهرة - أسود - M',
    categories: ['ملابس', 'إكسسوارات', 'عناية', 'هدايا', 'بيت ومطبخ'], units: ['قطعة', 'طقم', 'علبة'],
    tips: ['الصق رقم الزبون بأول الطلب، وإذا اشترى قبل يطلع اسمه وعنوانه.', 'اكتب أجور التوصيل بالطلب حتى ما تنحسب ربح.', 'أرسل الفاتورة للزبون واتساب مباشرة بعد الحفظ.'],
  },
  'خدمات': {
    label: 'خدمات وصيانة', hint: 'تصليح، حلاقة، غسيل، مطبعة', on: ['made'], catalog: 'cards', channel: 'physical',
    words: { stock: 'الخدمات والمواد', item: 'الخدمة أو المادة', addItem: 'إضافة خدمة أو مادة' },
    gets: ['الخدمة تنباع بدون ما تكتب كمية', 'المواد والقطع تنحسب بالمخزن عادي', 'آجل وأقساط للزبائن'],
    visual: false, productExample: 'تبديل شاشة موبايل',
    categories: ['خدمات', 'صيانة', 'قطع ومواد'], units: ['خدمة', 'قطعة', 'ساعة'],
    tips: ['سجّل كل خدمة بسعرها حتى تنباع بضغطة.', 'اكتب تفاصيل الشغل بملاحظة الفاتورة.', 'راجع «الأكثر مبيعاً» حتى تعرف أي خدمة عليها طلب.'],
  },
  'أخرى': {
    label: 'محل ثاني', hint: 'أي نشاط غير الموجود', on: ['wholesale', 'expiry'], catalog: 'cards', channel: 'both', weight: 'ask',
    gets: ['كل شي موجود، وتطفي اللي ما تحتاجه من الإعدادات'],
    visual: false, productExample: 'اسم المنتج كما يعرفه الزبون',
    categories: [], units: ['قطعة', 'علبة', 'كرتون', 'كغم'],
    tips: ['أضف صورة للمنتجات حتى الكاشير يميّزها بسرعة.', 'حدّد حد تنبيه لكل منتج حتى يوصلك تنبيه قبل ما يخلص.', 'راجع «الأكثر مبيعاً» كل أسبوع حتى تعرف شنو تطلب.'],
  },
};

export const businessProfile = (category?: string | null): BusinessProfile => PROFILES[category || ''] || PROFILES['أخرى'];
/** The order they are offered in. */
export const BUSINESS_CATEGORIES = ['مطعم وكافيه', 'مواد غذائية', 'صيدلية', 'أزياء', 'متجر أونلاين', 'إلكترونيات', 'عطور ومستحضرات تجميل', 'قطع غيار', 'خدمات', 'أخرى'];

export type Store = { business_category?: unknown; features?: unknown; sales_channel?: unknown };
/** What is on for this store: the defaults of its type, then whatever the owner changed. */
export function storeFeatures(store: Store): Features {
  const on = businessProfile(store.business_category as string).on;
  const changed = (store.features && typeof store.features === 'object' ? store.features : {}) as Record<string, unknown>;
  return Object.fromEntries(FEATURES.map(({ key }) => [key, typeof changed[key] === 'boolean' ? changed[key] : on.includes(key)])) as Features;
}
/** Only the differences are saved, so a later change of type brings its own defaults. */
export function changedFeatures(category: string, wanted: Features): Partial<Features> {
  const on = businessProfile(category).on;
  return Object.fromEntries(FEATURES.filter(({ key }) => wanted[key] !== on.includes(key)).map(({ key }) => [key, wanted[key]]));
}
export const storeWords = (store: Store): Words => ({ ...WORDS, ...businessProfile(store.business_category as string).words });

/** How a restaurant order leaves: saved on the invoice as order_type. */
export type OrderType = 'dine_in' | 'takeaway' | 'delivery';
export const ORDER_TYPES: [OrderType, string][] = [['dine_in', 'صالة'], ['takeaway', 'سفري'], ['delivery', 'توصيل']];
/** "صالة · طاولة 7", or nothing for a sale that is not a restaurant order. */
export const orderLabel = (type?: string | null, table?: string | null) =>
  [ORDER_TYPES.find(([key]) => key === type)?.[1], type === 'dine_in' && table ? `طاولة ${table}` : ''].filter(Boolean).join(' · ');
