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

  const ADDONS = [
    { id: 'double-shot', label: 'Extra Espresso Shot', price: 8000, forCategories: ['coffee', 'signature'] },
    { id: 'extra-matcha', label: 'Extra Uji Matcha Scoop', price: 12000, forCategories: ['signature', 'non-coffee'] },
    { id: 'cheese-foam', label: 'Sea Salt Cheese Foam', price: 9000, forCategories: ['signature', 'coffee', 'non-coffee'] },
    { id: 'brown-boba', label: 'Brown Sugar Boba', price: 7000, forCategories: ['coffee', 'non-coffee'] },
    { id: 'whip-cream', label: 'Whipped Cream Crown', price: 6000, forCategories: ['coffee', 'non-coffee'] },
    { id: 'biscoff-crumble', label: 'Biscoff Crumble', price: 8000, forCategories: ['coffee', 'non-coffee', 'pastry'] },
    { id: 'truffle-butter', label: 'Extra Truffle Butter', price: 9000, forCategories: ['food'] },
    { id: 'warm-cheese', label: 'Melted Gruyere Add-on', price: 10000, forCategories: ['food'] },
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
    "Smoothies": [
      ["plain-yogurt", "Plain Yogurt", null, null],
      ["berry-yogurt", "Berry Yogurt", null, 33],
      ["berry-nana", "Berry Nana", null, 33],
      ["avocado-nana", "Avocado Nana", null, null],
    ],
    "Juice": [
      ["abc-juice", "ABC Juice", null, null, "Jus apel, bit, dan wortel."],
      ["boost-green", "Boost Green", null, null, "Jus bayam, mentimun, seledri, dan lemon."],
    ],
  };

  const categoryId = (label) => label.toLowerCase().replaceAll(' ', '-');
  const CATEGORIES = [
    { id: 'all', label: 'All' },
    ...Object.keys(SAHABAT_MENU).map((label) => ({ id: categoryId(label), label })),
  ];

  const MENU_ITEMS = Object.entries(SAHABAT_MENU).flatMap(([categoryLabel, drinks]) =>
    drinks.map(([id, name, regular, large, desc = categoryLabel]) => {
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
          topBg: '#a8d89a',
          topBg2: '#497b61',
          sheetTop: 'rgba(24, 58, 42, 0.80)',
          sheetMid: 'rgba(25, 49, 38, 0.65)',
          sheetBot: 'rgba(10, 34, 29, 0.84)',
          glowTop: 'rgba(152, 207, 129, 0.38)',
          glowBot: 'rgba(43, 112, 73, 0.40)',
          accent: '#bfe9ae',
          cardTint: 'rgba(142, 210, 137, 0.16)',
          cardTop: 'rgba(152, 207, 129, 0.38)',
          cardBot: 'rgba(43, 112, 73, 0.40)',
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

  function getAddonsForItem(item) {
    return ADDONS.filter((a) => a.forCategories.includes(item.category));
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

  global.GOOD_GIRL_DATA = {
    formatRp,
    OUTLETS,
    PICKUP_SLOTS,
    MILK_OPTIONS,
    ADDONS,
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
    getAddonsForItem,
    getDefaultSizeKey,
    getBasePrice,
    getMenuPriceLabel,
    getAllVouchers,
    calculateVoucherDiscount,
  };
})(window);
