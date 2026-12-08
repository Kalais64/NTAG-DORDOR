/* ==========================================================================
   SAHABAT — 43-Drink Café Catalog, Outlets, Add-Ons, Rewards & Themes
   Shared by Customer App (index.html), Live POS (pos.html) & Backend Sync
   ========================================================================== */

(function (global) {
  'use strict';

  function formatRp(amount) {
    const n = Math.round(Number(amount) || 0);
    return 'Rp' + n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  }

  const OUTLETS = [
    {
      id: 'senopati',
      name: 'Senopati Flagship',
      area: 'Jl. Senopati No. 42, Jakarta',
      distance: '0.4 km',
      prepTime: '~5 min',
      status: 'Open • Normal',
      deliveryFee: 12000,
    },
    {
      id: 'scbd',
      name: 'SCBD Botanical Bar',
      area: 'Ashta District 8, GF',
      distance: '1.2 km',
      prepTime: '~8 min',
      status: 'Open • Busy',
      deliveryFee: 15000,
    },
    {
      id: 'kemang',
      name: 'Kemang Garden Lab',
      area: 'Jl. Kemang Raya No. 18',
      distance: '2.8 km',
      prepTime: '~4 min',
      status: 'Open • Fast',
      deliveryFee: 18000,
    },
  ];

  const PICKUP_SLOTS = [
    { id: 'now', label: 'Now (~5 min)' },
    { id: '15m', label: 'In 15 min' },
    { id: '30m', label: 'In 30 min' },
  ];

  const MILK_OPTIONS = [
    { id: 'dairy', label: 'Fresh Dairy', price: 0 },
    { id: 'oat', label: 'Oatside Oat', price: 10000 },
    { id: 'almond', label: 'Almond Milk', price: 10000 },
    { id: 'soy', label: 'Organic Soy', price: 7000 },
  ];

  // Prototype configuration, keyed by stable product and option IDs.
  const MODIFIER_GROUPS = [
    {
      id: 'milk', label: 'Pilihan susu', min: 1, max: 1,
      products: ['flat-white', 'latte', 'cappuccino', 'caramel-latte', 'vanilla-latte', 'hazelnut-latte', 'gula-aren', 'matcha-latte', 'berry-matcha-latte'],
      options: MILK_OPTIONS.map((option) => ({ ...option, isDefault: option.id === 'dairy' })),
    },
    {
      id: 'toppings', label: 'Topping', min: 0, max: 2,
      products: ['chocolate-latte', 'strawberry-latte', 'matcha-latte', 'berry-matcha-latte', 'brown-sugar', 'thai-tea'],
      options: [
        { id: 'brown-boba', label: 'Brown Sugar Boba', price: 7000 },
        { id: 'cheese-foam', label: 'Sea Salt Cheese Foam', price: 9000 },
        { id: 'whip-cream', label: 'Whipped Cream', price: 6000 },
      ],
    },
  ];

  const SAHABAT_MENU = {
    "Coffee": [
      ["espresso", "Espresso", 20],
      ["americano", "Americano", 20, 25],
      ["flat-white", "Flat White", 27, 32],
      ["latte", "Latte", 27, 32],
      ["cappuccino", "Cappuccino", 22, 27],
      ["cafe-mocha", "Cafe Mocha", 32, 35],
      ["dirty-chai", "Dirty Chai", 28, 33],
      ["caramel-latte", "Caramel Latte", 30, 35],
      ["vanilla-latte", "Vanilla Latte", 30, 35],
      ["hazelnut-latte", "Hazelnut Latte", 30, 35],
      ["gula-aren", "Gula Aren", 27, 32],
    ],
    "Non Coffee": [
      ["chocolate-latte", "Chocolate Latte", 30, 35],
      ["strawberry-latte", "Strawberry Latte", 30, 35],
      ["matcha-latte", "Matcha Latte", 30, 35],
      ["berry-matcha-latte", "Berry Matcha Latte", 32, 37],
      ["coconut-matcha", "Coconut Matcha", 30, 35],
      ["brown-sugar", "Brown Sugar", 28, 33],
      ["earl-grey-milk", "Earl Grey Milk", 28, 33],
      ["thai-tea", "Thai Tea", 28, 33],
    ],
    "Tea": [
      ["black-tea", "Black Tea", 19],
      ["green-tea", "Green Tea", 19],
      ["hibiscus", "Hibiscus", 19],
      ["earl-grey", "Earl Grey", 19],
      ["chamomile", "Chamomile", 19],
      ["peppermint", "Peppermint", 19],
      ["yuju-mint", "Yuju Mint", 19],
      ["honey-ginger", "Honey Ginger", 33],
      ["honey-lemon", "Honey Lemon", 33],
    ],
    "Refreshers": [
      ["yuzu-garden", "Yuzu Garden", null, 30],
      ["sahabat-ice-tea", "Sahabat Ice Tea", null, 30],
      ["sweet-summer-cloud", "Sweet Summer Cloud", null, 33],
      ["lychee-love", "Lychee Love", null, 25],
      ["peach-beach", "Peach Beach", null, 30],
      ["perfume-lemonade", "Perfume Lemonade", null, 30],
    ],
    "Seoul Special": [
      ["a-shot-chu", "A-Shot-Chu", 20, 25, "Es teh persik gaya Korea dengan satu shot espresso."],
      ["dalgona-latte", "Dalgona Latte", null, 32, "Latte lembut dengan topping permen honeycomb."],
      ["pong-pong-latte", "Pong Pong Latte", null, 32, "Latte susu manis dengan topping sereal Korea."],
    ],
    // Demo prices for Plain Yogurt, Avocado Nana, ABC Juice, and Boost Green.
    "Smoothies": [
      ["plain-yogurt", "Plain Yogurt", null, 28],
      ["berry-yogurt", "Berry Yogurt", null, 33],
      ["berry-nana", "Berry Nana", null, 33],
      ["avocado-nana", "Avocado Nana", null, 35],
    ],
    "Juice": [
      ["abc-juice", "ABC Juice", 30, null, "Jus apel, bit, dan wortel."],
      ["boost-green", "Boost Green", 30, null, "Jus bayam, mentimun, seledri, dan lemon."],
    ],
  };

  const DRINK_COLORS = {
    'espresso': ['#ebb86c', '#8e5237'],
    'americano': ['#d6c6b7', '#80624e'],
    'flat-white': ['#f5c976', '#bd7d3c'],
    'latte': ['#f3dec1', '#cc9760'],
    'cappuccino': ['#f6e9d4', '#be9167'],
    'cafe-mocha': ['#e2baaa', '#985944'],
    'dirty-chai': ['#f9c190', '#c77c52'],
    'caramel-latte': ['#ffdb91', '#d99849'],
    'vanilla-latte': ['#fff0b8', '#cba87b'],
    'hazelnut-latte': ['#e9d5b8', '#aa8661'],
    'gula-aren': ['#f7bc79', '#ae6a32'],
    'chocolate-latte': ['#dcad92', '#925742'],
    'strawberry-latte': ['#ffc7d8', '#e86489'],
    'matcha-latte': ['#d7eea1', '#80ab46'],
    'berry-matcha-latte': ['#d4e8a3', '#d75b7b'],
    'coconut-matcha': ['#e7f1c4', '#83ac61'],
    'brown-sugar': ['#f5ce89', '#a26f42'],
    'earl-grey-milk': ['#ffe0bb', '#c98445'],
    'thai-tea': ['#ffd596', '#ec914c'],
    'black-tea': ['#f3c6a3', '#9c513a'],
    'green-tea': ['#e9ef9f', '#a0bb4b'],
    'hibiscus': ['#f7c3d4', '#c34d72'],
    'earl-grey': ['#f6cca4', '#a96642'],
    'chamomile': ['#fff1ae', '#d6af50'],
    'peppermint': ['#d5f1bd', '#72ab6e'],
    'yuju-mint': ['#f0efac', '#89b97a'],
    'honey-ginger': ['#ffe0a4', '#dfa357'],
    'honey-lemon': ['#fff3a2', '#e1bf48'],
    'yuzu-garden': ['#ffea9a', '#ebb74b'],
    'sahabat-ice-tea': ['#e5ceff', '#a78add'],
    'sweet-summer-cloud': ['#ffc5bd', '#e87882'],
    'lychee-love': ['#ffd1c9', '#ed8c9a'],
    'peach-beach': ['#ffcc8e', '#eb895a'],
    'perfume-lemonade': ['#ffdae6', '#ec95bd'],
    'a-shot-chu': ['#ffc779', '#bd6142'],
    'dalgona-latte': ['#ffe1ab', '#d39152'],
    'pong-pong-latte': ['#f7dcab', '#b28a5d'],
    'plain-yogurt': ['#fff6dc', '#bdcad8'],
    'berry-yogurt': ['#fbd5ee', '#d27db5'],
    'berry-nana': ['#ffd3dc', '#ef9b8e'],
    'avocado-nana': ['#e3eea8', '#8aad57'],
    'abc-juice': ['#f6b6c4', '#ba4869'],
    'boost-green': ['#d7f2b0', '#6cb66b'],
  };

  const categoryId = (label) => label.toLowerCase().replaceAll(' ', '-');
  const CATEGORIES = [
    { id: 'all', label: 'All' },
    ...Object.keys(SAHABAT_MENU).map((label) => ({ id: categoryId(label), label })),
  ];

  const MENU_ITEMS = Object.entries(SAHABAT_MENU).flatMap(([categoryLabel, drinks]) =>
    drinks.map(([id, name, regular, large, desc = categoryLabel]) => {
      const [top, bottom] = DRINK_COLORS[id];
      const sizes = {};
      if (regular != null) sizes.medium = { label: 'Reguler', volume: '', price: regular * 1000 };
      if (large != null) sizes.large = { label: 'Large', volume: '', price: large * 1000 };
      const chilled =
        ['Refreshers', 'Seoul Special', 'Smoothies', 'Juice'].includes(categoryLabel) ||
        ['a-shot-chu', 'strawberry-latte', 'matcha-latte', 'berry-matcha-latte', 'coconut-matcha',
          'brown-sugar', 'earl-grey-milk', 'thai-tea'].includes(id);
      return {
        id,
        skuPrefix: `SHA-${id.toUpperCase()}`,
        name,
        shortName: name,
        category: categoryId(categoryLabel),
        categoryLabel,
        badge: categoryLabel,
        itemType: 'drink',
        hasLevels: false,
        hasMilk: false,
        image: `assets/sahabat/${id}.webp`,
        shortDesc: desc,
        fullDesc: desc,
        tags: [{ label: categoryLabel, note: desc }],
        styles: [{ id: chilled ? 'ice' : 'hot', label: chilled ? 'Dingin' : 'Hangat', icon: chilled ? 'ice' : 'hot' }],
        sizes,
        theme: {
          topBg: top,
          topBg2: bottom,
          sheetTop: 'rgba(24, 58, 42, 0.80)',
          sheetMid: 'rgba(25, 49, 38, 0.65)',
          sheetBot: 'rgba(10, 34, 29, 0.84)',
          glowTop: `${top}70`,
          glowBot: `${bottom}70`,
          accent: top,
          cardTint: `${top}29`,
          cardTop: `${top}b0`,
          cardBot: `${bottom}80`,
        },
      };
    }),
  );

  function getMenuPriceLabel(item) {
    const prices = Object.values(item.sizes).map((size) => formatRp(size.price));
    return prices.length ? prices.join(' / ') : 'Harga belum tersedia';
  }

  const VOUCHERS = [];
  const REWARDS_STORE = [];
  const EVENTS = [
    {
      id: 'seoul-special',
      badge: 'SAHABAT',
      kicker: 'PILIHAN MENU',
      title: 'Seoul Special',
      subtitle: 'A-Shot-Chu, Dalgona Latte, dan Pong Pong Latte.',
      period: 'Menu Sahabat',
      priceTag: 'Mulai Rp20.000',
      cta: 'Lihat Menu',
      itemIds: ['a-shot-chu', 'dalgona-latte', 'pong-pong-latte'],
      heroImages: ['a-shot-chu', 'dalgona-latte', 'pong-pong-latte'].map((id) => `assets/sahabat/${id}.webp`),
      gradient: 'linear-gradient(135deg, #193c2a 0%, #417d55 100%)',
      accent: '#ccefc5',
      story: 'Tiga pilihan minuman dari bagian Seoul Special pada menu Sahabat.',
    },
  ];

  const DIRECT_PAY_OPTIONS = [
    {
      id: 'qris',
      methodId: 'qris',
      name: 'QRIS Instant',
      sub: 'Scan pakai semua bank & e-wallet • Bebas biaya',
      badge: 'FASTEST',
      color: '#1f7a34',
      iconText: 'QR',
    },
    {
      id: 'ovo',
      methodId: 'gopay',
      subProvider: 'OVO',
      name: 'OVO',
      sub: 'Balance: Rp223.000 • Bayar langsung',
      badge: '0% FEE',
      color: '#4c3494',
      iconText: 'OVO',
    },
    {
      id: 'gopay',
      methodId: 'gopay',
      subProvider: 'GoPay',
      name: 'GoPay / GoPayLater',
      sub: 'Balance: Rp150.000 • Instan via Gojek',
      badge: 'POPULAR',
      color: '#00aed6',
      iconText: 'GP',
    },
    {
      id: 'dana',
      methodId: 'gopay',
      subProvider: 'DANA',
      name: 'DANA',
      sub: 'Balance: Rp95.000 • Cepat & aman',
      badge: '',
      color: '#118eea',
      iconText: 'DN',
    },
    {
      id: 'shopeepay',
      methodId: 'gopay',
      subProvider: 'ShopeePay',
      name: 'ShopeePay',
      sub: 'Cashback 20% maks. Rp12rb',
      badge: 'CASHBACK',
      color: '#ee4d2d',
      iconText: 'SP',
    },
    {
      id: 'va-bca',
      methodId: 'va',
      vaBank: 'BCA VA',
      name: 'BCA Virtual Account',
      sub: 'Verifikasi otomatis • Bisa Mandiri / BNI VA',
      badge: 'AUTO',
      color: '#005baa',
      iconText: 'VA',
    },
    {
      id: 'ggpay',
      methodId: 'ggpay',
      name: 'Sahabat Member Pay',
      sub: '2× Points + Tukar 200 pts (-Rp10rb)',
      badge: '2× PTS',
      color: '#1b6e2d',
      iconText: 'KT',
    },
  ];

  const SPECIAL_DEAL_IDS = ['gula-aren', 'berry-matcha-latte', 'sahabat-ice-tea'];
  const PROMO_BANNERS = [];

  const PAYMENT_METHODS = [
    {
      id: 'qris',
      group: 'Instant QR',
      name: 'QRIS',
      subtitle: 'Scan with any bank or e-wallet',
      badge: 'FASTEST',
    },
    {
      id: 'gopay',
      group: 'E-Wallet / Handpay',
      name: 'GoPay / OVO / DANA',
      subtitle: 'One-tap digital wallet & Handpay',
      badge: '0% FEE',
      providers: ['GoPay', 'OVO', 'DANA', 'ShopeePay', 'Apple Pay'],
    },
    {
      id: 'va',
      group: 'Bank Transfer',
      name: 'Virtual Account',
      subtitle: 'Auto-verified BCA, Mandiri, BNI',
      badge: 'AUTO',
      providers: ['BCA VA', 'Mandiri VA', 'BNI VA'],
    },
    {
      id: 'ggpay',
      group: 'Membership',
      name: 'GG Member Pay',
      subtitle: 'Member balance + 2× Points',
      badge: '2× PTS',
    },
  ];

  function getItemById(id) {
    return MENU_ITEMS.find((item) => item.id === id);
  }

  function getOutletById(id) {
    return OUTLETS.find((o) => o.id === id) || OUTLETS[0];
  }

  function getModifierGroups(item) {
    return MODIFIER_GROUPS.filter((group) => group.products.includes(item.id));
  }

  function getDefaultModifierIds(item) {
    return getModifierGroups(item).flatMap((group) =>
      group.options.filter((option) => option.isDefault).map((option) => option.id)
    );
  }

  function resolveModifiers(item, ids) {
    if (!Array.isArray(ids) || new Set(ids).size !== ids.length) {
      return { options: [], error: 'Pilihan modifier tidak valid atau duplikat.' };
    }
    const groups = getModifierGroups(item);
    const options = groups.flatMap((group) =>
      group.options.filter((option) => ids.includes(option.id))
    );
    if (options.length !== ids.length) {
      return { options, error: 'Ada pilihan yang tidak tersedia untuk minuman ini.' };
    }
    for (const group of groups) {
      const count = group.options.filter((option) => ids.includes(option.id)).length;
      if (count < group.min) return { options, error: `${group.label}: pilih minimal ${group.min}.` };
      if (count > group.max) return { options, error: `${group.label}: pilih maksimal ${group.max}.` };
    }
    return { options, error: null };
  }

  function priceOrderLine(item, sizeKey, ids, qty) {
    const size = item && Object.hasOwn(item.sizes, sizeKey) ? item.sizes[sizeKey] : null;
    if (!size || !Number.isSafeInteger(qty) || qty < 1) throw new Error('Ukuran atau jumlah minuman tidak valid.');
    const { options, error } = resolveModifiers(item, ids);
    if (error) throw new Error(error);
    const addons = options.map(({ id, label, price }) => ({ id, label, price }));
    const unitPrice = size.price + addons.reduce((sum, option) => sum + option.price, 0);
    const lineTotal = unitPrice * qty;
    if (!Number.isSafeInteger(lineTotal)) throw new Error('Total minuman terlalu besar.');
    return { addons, unitPrice, lineTotal };
  }

  function getDefaultSizeKey(item) {
    return Object.keys(item.sizes)[0];
  }

  function getBasePrice(item) {
    return item.sizes[getDefaultSizeKey(item)]?.price ?? null;
  }

  function getAllVouchers(member) {
    const unlocked = (member && Array.isArray(member.unlockedRewards)) ? member.unlockedRewards : [];
    return [...unlocked, ...VOUCHERS];
  }

  function calculateVoucherDiscount(voucherCode, cartItems, subtotal, member) {
    if (!voucherCode) return { valid: false, discount: 0, reason: '' };
    const allV = getAllVouchers(member);
    const v = allV.find((x) => x.code === voucherCode);
    if (!v) return { valid: false, discount: 0, reason: 'Voucher not found' };

    if (subtotal < (v.minSpend || 0)) {
      return { valid: false, discount: 0, reason: `Min. spend ${formatRp(v.minSpend)}` };
    }

    if (v.type === 'pastry_flat') {
      const hasPairing = cartItems.some((c) => {
        const ref = getItemById(c.itemId);
        return ref && (ref.category === 'pastry' || ref.category === 'food');
      });
      if (!hasPairing) {
        return { valid: false, discount: 0, reason: 'Add any Pastry or Brunch item first' };
      }
      return { valid: true, discount: Math.min(v.value, subtotal), voucher: v };
    }

    if (v.type === 'percent') {
      const raw = Math.round((subtotal * v.value) / 100);
      return { valid: true, discount: Math.min(raw, v.maxDiscount, subtotal), voucher: v };
    }

    return { valid: true, discount: Math.min(v.value, subtotal), voucher: v };
  }

  const data = {
    formatRp,
    OUTLETS,
    PICKUP_SLOTS,
    MILK_OPTIONS,
    CATEGORIES,
    MENU_ITEMS,
    EVENTS,
    SPECIAL_DEAL_IDS,
    DIRECT_PAY_OPTIONS,
    VOUCHERS,
    REWARDS_STORE,
    PROMO_BANNERS,
    PAYMENT_METHODS,
    getItemById,
    getOutletById,
    getModifierGroups,
    getDefaultModifierIds,
    resolveModifiers,
    priceOrderLine,
    getDefaultSizeKey,
    getBasePrice,
    getMenuPriceLabel,
    getAllVouchers,
    calculateVoucherDiscount,
  };
  if (typeof module === 'object' && module.exports) module.exports = data;
  else global.GOOD_GIRL_DATA = data;
})(globalThis);
