import {
  DORM_ROOMS,
  DEFAULT_HOUSE_JOIN_CODE,
  SESSION_STATUS_STEPS,
  SYRIAN_SANDWICHES_MENU,
  SYRIAN_SPICE_CHOICES,
  type MasterAggregatedItem,
  type OrderCategory,
  type PaymentMethod,
  type RoommateFinancialSummary,
  type RoommateOrderItem,
  type SessionFinancialSummary,
  type SessionStatus,
  type SupervisorStudentEditDraft,
  type SyrianMenuOption,
  type SyrianSpiceChoice,
} from '../types/orders.ts';
import {
  sanitizeTextInput,
  normalizeDormRoomInput,
  hasDangerousInjectionPayload,
  toEnglishDigits,
  isArabicOnlyStudentName,
  isReservedPlaceholderName,
} from './emailOtpService.ts';

/**
 * Common Egyptian Arabic spelling aliases for dorm snacks, drinks, and meals
 * so that "شيبسي", "شبسي", and "شيبي" all aggregate into a single Master row.
 */
const WORD_ALIASES: Record<string, string> = {
  شبسي: 'شيبسي',
  شيبي: 'شيبسي',
  شيبسى: 'شيبسي',
  شيبس: 'شيبسي',
  شبسى: 'شيبسي',
  شيبسي: 'شيبسي',
  ببسي: 'بيبسي',
  بيبسى: 'بيبسي',
  بيبسي: 'بيبسي',
  كشرى: 'كشري',
  كشري: 'كشري',
  اندومى: 'اندومي',
  اندومي: 'اندومي',
  إندومي: 'اندومي',
  أندومي: 'اندومي',
  طعمية: 'طعميه',
  طعميه: 'طعميه',
  جبنة: 'جبنه',
  جبنه: 'جبنه',
  شاورمة: 'شاورما',
  شاورما: 'شاورما',
  سندوتش: 'ساندوتش',
  سندويتش: 'ساندوتش',
  ساندويتش: 'ساندوتش',
};

const CANONICAL_DISPLAY_NAMES: Record<string, string> = {
  شيبسي: 'شيبسي',
  بيبسي: 'بيبسي',
  كشري: 'كشري',
  اندومي: 'إندومي',
  طعميه: 'طعمية',
  ساندوتش: 'ساندوتش',
};

/**
 * Normalizes an Arabic item name so variations in spelling (e.g. شيبسي / شبسي / شيبي)
 * produce the exact same aggregation key for the Master, with English digits (0-9).
 */
export function normalizeArabicItemName(raw: string): string {
  const cleaned = toEnglishDigits(raw || '')
    .trim()
    .toLowerCase()
    // Remove Arabic diacritics (tashkeel) and tatweel
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    // Normalize Alef variants
    .replace(/[أإآ]/g, 'ا')
    // Normalize Teh Marbuta to Heh
    .replace(/ة/g, 'ه')
    // Normalize Alef Maksura to Yeh
    .replace(/ى/g, 'ي')
    // Remove punctuation symbols except spaces and numbers
    .replace(/[.,،/\\()[\]{}\-_+]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return '';

  const words = cleaned.split(' ').map((word) => WORD_ALIASES[word] ?? word);
  return words.join(' ');
}

/**
 * Produces a clean Arabic display title from a normalized key or raw name.
 */
export function getCanonicalDisplayName(rawName: string, normalizedKey: string): string {
  const words = normalizedKey.split(' ');
  if (words.length === 1 && CANONICAL_DISPLAY_NAMES[words[0]]) {
    return CANONICAL_DISPLAY_NAMES[words[0]];
  }
  if (words.length > 0 && words[0] === 'شيبسي') {
    return ['شيبسي', ...words.slice(1)].join(' ');
  }
  return toEnglishDigits(rawName).trim();
}

/**
 * Aggregates individual roommate order items into the Master's shopping list.
 * Example: Roommate A orders 1 شيبسي, Roommate B orders 1 شبسي, Roommate C orders 3 شيبي
 * -> Master sees 5 شيبسي total.
 */
export function aggregateOrdersForMaster(orders: RoommateOrderItem[]): MasterAggregatedItem[] {
  const groups = new Map<string, RoommateOrderItem[]>();

  for (const item of orders) {
    const key = item.normalizedItemKey || normalizeArabicItemName(item.itemName);
    const existing = groups.get(key);
    if (existing) {
      existing.push(item);
    } else {
      groups.set(key, [item]);
    }
  }

  const aggregated: MasterAggregatedItem[] = [];

  for (const [normalizedKey, groupItems] of groups.entries()) {
    const first = groupItems[0];
    let totalQuantity = 0;
    let purchasedQuantity = 0;
    let totalCost = 0;
    const unitPrices = new Set<number>();
    const priceTierMap = new Map<number, { unitPrice: number; quantity: number; subtotal: number }>();
    const notesList: string[] = [];
    const requesterMap = new Map<
      string,
      {
        orderId: string;
        roommateName: string;
        roomNumber: string;
        quantity: number;
        unitPrice: number;
        subtotal: number;
        paymentMethod: PaymentMethod;
        cashPaidAmount: number;
        isPaid: boolean;
        isPurchased: boolean;
        notes: string;
      }
    >();

    for (const order of groupItems) {
      const subtotal = Math.round(order.quantity * order.unitPrice * 100) / 100;
      totalQuantity += order.quantity;
      if (order.isPurchased) {
        purchasedQuantity += order.quantity;
      }
      totalCost += subtotal;
      unitPrices.add(order.unitPrice);

      const cleanPrice = Math.round(order.unitPrice * 100) / 100;
      const existingTier = priceTierMap.get(cleanPrice);
      if (existingTier) {
        existingTier.quantity += order.quantity;
        existingTier.subtotal = Math.round((existingTier.subtotal + subtotal) * 100) / 100;
      } else {
        priceTierMap.set(cleanPrice, {
          unitPrice: cleanPrice,
          quantity: order.quantity,
          subtotal,
        });
      }

      if (order.notes.trim()) {
        notesList.push(`${order.roommateName}: ${order.notes.trim()}`);
      }

      const studentKey = `${normalizeArabicItemName(order.roommateName) || order.roommateName.trim()}__${order.roomNumber.trim()}`;
      const existingReq = requesterMap.get(studentKey);
      if (existingReq) {
        existingReq.quantity += order.quantity;
        existingReq.subtotal = Math.round((existingReq.subtotal + subtotal) * 100) / 100;
        existingReq.cashPaidAmount = Math.round((existingReq.cashPaidAmount + order.cashPaidAmount) * 100) / 100;
        existingReq.isPaid = existingReq.isPaid && order.isPaid;
        existingReq.isPurchased = existingReq.isPurchased && order.isPurchased;
      } else {
        requesterMap.set(studentKey, {
          orderId: order.id,
          roommateName: order.roommateName.trim(),
          roomNumber: order.roomNumber.trim(),
          quantity: order.quantity,
          unitPrice: order.unitPrice,
          subtotal,
          paymentMethod: order.paymentMethod,
          cashPaidAmount: order.cashPaidAmount,
          isPaid: order.isPaid,
          isPurchased: order.isPurchased,
          notes: order.notes,
        });
      }
    }

    const requesters = Array.from(requesterMap.values());
    const priceBreakdown = Array.from(priceTierMap.values()).sort(
      (a, b) => a.unitPrice - b.unitPrice
    );

    const allPurchased = totalQuantity > 0 && purchasedQuantity === totalQuantity;
    const canonicalUnitPrice =
      totalQuantity > 0 ? Math.round((totalCost / totalQuantity) * 100) / 100 : first.unitPrice;

    aggregated.push({
      normalizedKey,
      displayName: getCanonicalDisplayName(first.itemName, normalizedKey),
      category: first.category,
      totalQuantity,
      purchasedQuantity,
      unitPrice: unitPrices.size === 1 ? first.unitPrice : canonicalUnitPrice,
      hasMixedUnitPrices: unitPrices.size > 1,
      priceBreakdown,
      totalCost: Math.round(totalCost * 100) / 100,
      allPurchased,
      requesters,
      combinedNotes: notesList,
    });
  }

  // Sort unpurchased first, then strictly: Sandwiches (cheapest -> most expensive), then Sauces/Extras (cheapest -> most expensive)
  return aggregated.sort((a, b) => {
    if (a.allPurchased !== b.allPurchased) {
      return a.allPurchased ? 1 : -1;
    }
    return compareOrderItemsBySectionAndPrice(
      { itemName: a.displayName, unitPrice: a.unitPrice },
      { itemName: b.displayName, unitPrice: b.unitPrice }
    );
  });
}

/**
 * Groups orders by roommate and computes each roommate's required total,
 * delivery share, cash paid, and change owed back by the Master.
 */
export function calculateRoommateSummaries(
  orders: RoommateOrderItem[],
  deliveryFee: number
): RoommateFinancialSummary[] {
  const byRoommate = new Map<string, RoommateOrderItem[]>();

  for (const order of orders) {
    const normalizedStudentName =
      normalizeArabicItemName(order.roommateName) || order.roommateName.trim();
    const key = `${normalizedStudentName}__${order.roomNumber.trim()}`;
    const list = byRoommate.get(key);
    if (list) {
      list.push(order);
    } else {
      byRoommate.set(key, [order]);
    }
  }

  const deliverySharePerPerson =
    byRoommate.size > 0 && deliveryFee > 0
      ? Math.round(deliveryFee * 100) / 100
      : 0;

  const summaries: RoommateFinancialSummary[] = [];

  for (const [, items] of byRoommate.entries()) {
    const first = items[0];
    const roommateName = first.roommateName.trim();
    let itemsCount = 0;
    let itemsSubtotal = 0;
    let cashPaidAmount = 0;
    let hasCashMethod = false;

    for (const item of items) {
      itemsCount += item.quantity;
      itemsSubtotal += item.quantity * item.unitPrice;
      cashPaidAmount += item.cashPaidAmount;
      if (item.paymentMethod === 'cash') {
        hasCashMethod = true;
      }
    }

    itemsSubtotal = Math.round(itemsSubtotal * 100) / 100;
    cashPaidAmount = Math.round(cashPaidAmount * 100) / 100;
    const isExemptFromDelivery = items.some((i) => Boolean(i.isDeliveryExempt));
    const studentDeliveryShare = isExemptFromDelivery ? 0 : deliverySharePerPerson;
    const totalRequired = Math.round((itemsSubtotal + studentDeliveryShare) * 100) / 100;

    const primaryMethod: PaymentMethod = hasCashMethod ? 'cash' : first.paymentMethod;
    // A student's order is ONLY considered paid/settled ("خالص") after the Master explicitly marks isPaid = true
    const allItemsMarkedPaid = items.length > 0 && items.every((i) => i.isPaid);
    const isFullyPaid = allItemsMarkedPaid;
    const isDelivered = items.length > 0 && items.every((i) => Boolean(i.isDelivered));

    // Change (الباقي) stays tracked independently even AFTER the Supervisor marks isPaid = true,
    // until change is explicitly returned (cashPaidAmount adjusted to totalRequired or isChangeReturned = true).
    const allItemsChangeReturned =
      items.length > 0 && items.every((i) => Boolean(i.isChangeReturned));
    const rawChangeDue =
      primaryMethod === 'cash'
        ? Math.max(0, Math.round((cashPaidAmount - totalRequired) * 100) / 100)
        : 0;
    const changeDue = allItemsChangeReturned ? 0 : rawChangeDue;
    const isChangeReturned = changeDue === 0;

    const remainingUnpaid = isFullyPaid ? 0 : totalRequired;

    summaries.push({
      roommateName,
      roomNumber: first.roomNumber,
      orderIds: items.map((i) => i.id),
      itemsCount,
      itemsSubtotal,
      deliveryShare: studentDeliveryShare,
      totalRequired,
      paymentMethod: primaryMethod,
      cashPaidAmount,
      changeDue,
      remainingUnpaid,
      isFullyPaid,
      isChangeReturned,
      isDelivered,
      items,
    });
  }

  return summaries;
}

/**
 * Computes overall session totals, total cash actually collected by the Master,
 * total digital (Vodafone Cash) collected, change due, and unpaid amount.
 */
export function calculateSessionFinancials(
  orders: RoommateOrderItem[],
  deliveryFee: number
): SessionFinancialSummary {
  const aggregated = aggregateOrdersForMaster(orders);
  const roommateSummaries = calculateRoommateSummaries(orders, deliveryFee);

  let totalUnits = 0;
  let purchasedUnits = 0;
  let itemsSubtotal = 0;
  let totalCashOrdersAmount = 0;
  let totalDigitalOrdersAmount = 0;

  for (const order of orders) {
    const lineTotal = order.quantity * order.unitPrice;
    totalUnits += order.quantity;
    if (order.isPurchased) {
      purchasedUnits += order.quantity;
    }
    itemsSubtotal += lineTotal;
    if (order.paymentMethod === 'cash') {
      totalCashOrdersAmount += lineTotal;
    } else {
      totalDigitalOrdersAmount += lineTotal;
    }
  }

  let totalCashCollected = 0;
  let totalDigitalCollected = 0;
  let unpaidCashAmount = 0;
  let unpaidDigitalAmount = 0;
  let totalDeliveryCollected = 0;
  let totalChangeToReturn = 0;
  let totalUnpaid = 0;

  for (const r of roommateSummaries) {
    if (r.isFullyPaid) {
      totalDeliveryCollected += r.deliveryShare;
      if (r.paymentMethod === 'cash') {
        totalCashCollected += r.totalRequired;
      } else {
        totalDigitalCollected += r.totalRequired;
      }
    } else if (r.remainingUnpaid > 0) {
      if (r.paymentMethod === 'cash') {
        unpaidCashAmount += r.remainingUnpaid;
      } else {
        unpaidDigitalAmount += r.remainingUnpaid;
      }
    }
    totalChangeToReturn += r.changeDue;
    totalUnpaid += r.remainingUnpaid;
  }

  const cleanSubtotal = Math.round(itemsSubtotal * 100) / 100;
  const totalDeliveryFromStudents =
    Math.round(roommateSummaries.reduce((acc, r) => acc + r.deliveryShare, 0) * 100) / 100;
  const cleanDelivery = Math.max(0, Math.round(deliveryFee * 100) / 100);
  const grandTotal = Math.round((cleanSubtotal + totalDeliveryFromStudents) * 100) / 100;

  return {
    totalUnits,
    distinctItemsCount: aggregated.length,
    purchasedUnits,
    itemsSubtotal: cleanSubtotal,
    deliveryFee: cleanDelivery,
    grandTotal,
    totalCashOrdersAmount: Math.round(totalCashOrdersAmount * 100) / 100,
    totalDigitalOrdersAmount: Math.round(totalDigitalOrdersAmount * 100) / 100,
    totalCashCollected: Math.round(totalCashCollected * 100) / 100,
    totalDigitalCollected: Math.round(totalDigitalCollected * 100) / 100,
    unpaidCashAmount: Math.round(unpaidCashAmount * 100) / 100,
    unpaidDigitalAmount: Math.round(unpaidDigitalAmount * 100) / 100,
    totalDeliveryExpected: totalDeliveryFromStudents,
    totalDeliveryCollected: Math.round(totalDeliveryCollected * 100) / 100,
    totalChangeToReturn: Math.round(totalChangeToReturn * 100) / 100,
    cashShortfall: Math.round(totalUnpaid * 100) / 100,
  };
}

export interface OrderInputValidationResult {
  valid: boolean;
  error?: string;
  sanitized?: {
    roommateName: string;
    roomNumber: string;
    itemName: string;
    normalizedItemKey: string;
    category: OrderCategory;
    quantity: number;
    unitPrice: number;
    paymentMethod: PaymentMethod;
    cashPaidAmount: number;
    notes: string;
  };
}

/**
 * Checks that an order text contains Arabic letters only (with optional spaces and English digits 0-9)
 * and zero English/Latin characters.
 */
export function isArabicOnlyOrderText(raw: string): boolean {
  const trimmed = toEnglishDigits(raw || '').trim();
  if (!trimmed) return false;
  if (/[a-zA-Z]/.test(trimmed)) return false;
  if (!/^[\u0600-\u06FF0-9\s،.()\-+/]+$/.test(trimmed)) return false;
  const arabicLetters = trimmed.match(/[\u0621-\u064A]/g) || [];
  return arabicLetters.length >= 2;
}

export {
  SYRIAN_SANDWICHES_MENU,
  SYRIAN_SPICE_CHOICES,
  type SyrianMenuOption,
  type SyrianSpiceChoice,
};

const SYRIAN_SPICE_SUFFIX_REGEX = /\s*(?:\((حار|عادي)\)|[-–]\s*(حار|عادي))\s*$/;

/**
 * Splits a Syrian item name into its base item name and optional spice choice ('حار' | 'عادي').
 */
export function parseSyrianSpiceItemName(rawItemName: string): {
  baseItemName: string;
  spiceChoice: SyrianSpiceChoice | null;
} {
  const trimmed = sanitizeTextInput(toEnglishDigits(rawItemName || '').trim(), 100);
  if (!trimmed) {
    return { baseItemName: '', spiceChoice: null };
  }
  const match = trimmed.match(SYRIAN_SPICE_SUFFIX_REGEX);
  if (!match) {
    return { baseItemName: trimmed, spiceChoice: null };
  }
  const matchedChoice = (match[1] || match[2]) as SyrianSpiceChoice | undefined;
  const baseItemName = trimmed.slice(0, match.index).trim();
  return {
    baseItemName: baseItemName || trimmed,
    spiceChoice: matchedChoice === 'حار' || matchedChoice === 'عادي' ? matchedChoice : null,
  };
}

/**
 * Formats an item name cleanly with its selected spice choice ('حار' or 'عادي').
 */
export function formatSyrianItemWithSpice(
  rawItemName: string,
  spiceChoice: SyrianSpiceChoice
): string {
  const { baseItemName } = parseSyrianSpiceItemName(rawItemName);
  if (!baseItemName) return '';
  return `${baseItemName} (${spiceChoice})`;
}

/**
 * Finds a Syrian Sandwiches menu option by its itemName or normalized Arabic key,
 * transparently stripping any '(حار)' or '(عادي)' spice suffix.
 */
export function findSyrianMenuItem(rawItemName: string): SyrianMenuOption | undefined {
  const { baseItemName } = parseSyrianSpiceItemName(rawItemName || '');
  const candidate = baseItemName || (rawItemName || '').trim();
  const norm = normalizeArabicItemName(candidate);
  if (!norm) return undefined;
  return SYRIAN_SANDWICHES_MENU.find(
    (opt) => opt.itemName === candidate || normalizeArabicItemName(opt.itemName) === norm
  );
}

const SAUCE_OR_EXTRA_REGEX = /(تومي|صوص|كاتشب|مايونيز|طحين|مخلل|اضاف|صلص)/;

/**
 * Classifies an item as sandwich/main (0) or sauce/extra (1).
 * Sandwiches always come first, followed by sauces and extras.
 */
export function getOrderItemSortGroup(itemName: string): 0 | 1 {
  const syrian = findSyrianMenuItem(itemName);
  if (syrian) {
    return syrian.section === 'sauces_extras' ? 1 : 0;
  }
  const norm = normalizeArabicItemName(itemName || '');
  if (SAUCE_OR_EXTRA_REGEX.test(norm)) {
    return 1;
  }
  return 0;
}

/**
 * Comparator that sorts items strictly as:
 * 1) Sandwiches / main items first, from cheapest to most expensive
 * 2) Sauces / extras after sandwiches, from cheapest to most expensive
 */
export function compareOrderItemsBySectionAndPrice(
  a: { itemName: string; unitPrice: number },
  b: { itemName: string; unitPrice: number }
): number {
  const groupA = getOrderItemSortGroup(a.itemName);
  const groupB = getOrderItemSortGroup(b.itemName);
  if (groupA !== groupB) {
    return groupA - groupB;
  }

  const priceA = Number.isFinite(a.unitPrice) ? a.unitPrice : 0;
  const priceB = Number.isFinite(b.unitPrice) ? b.unitPrice : 0;
  if (priceA !== priceB) {
    return priceA - priceB;
  }

  const syrianA = findSyrianMenuItem(a.itemName);
  const syrianB = findSyrianMenuItem(b.itemName);
  if (syrianA && syrianB) {
    const idxA = SYRIAN_SANDWICHES_MENU.findIndex((m) => m.id === syrianA.id);
    const idxB = SYRIAN_SANDWICHES_MENU.findIndex((m) => m.id === syrianB.id);
    if (idxA !== idxB) {
      return idxA - idxB;
    }
  }

  return (a.itemName || '').localeCompare(b.itemName || '', 'ar');
}

/**
 * Strictly validates form input against the schema limits.
 * Requires Arabic-only roommateName and itemName, and English digits (0-9) for all numbers.
 * When options.isSyrianMenuEnabled is true, restricts orders strictly to SYRIAN_SANDWICHES_MENU.
 */
export function validateOrderItemInput(
  input: {
    roommateName: string;
    roomNumber: string;
    itemName: string;
    category: OrderCategory;
    quantity: number | string;
    unitPrice: number | string;
    paymentMethod: PaymentMethod;
    cashPaidAmount: number | string;
    notes: string;
  },
  options?: { isSyrianMenuEnabled?: boolean }
): OrderInputValidationResult {
  if (
    hasDangerousInjectionPayload(input.roommateName) ||
    hasDangerousInjectionPayload(input.itemName) ||
    hasDangerousInjectionPayload(input.notes)
  ) {
    return {
      valid: false,
      error: 'المدخلات تحتوي على أكواد أو رموز غير مسموح بها أمنياً.',
    };
  }

  const rawName = toEnglishDigits(input.roommateName || '').trim();
  const rawItem = toEnglishDigits(input.itemName || '').trim();
  const rawNotes = toEnglishDigits(input.notes || '').trim();

  if (rawName.length > 60) {
    return { valid: false, error: 'الاسم طويل جداً (الحد الأقصى 60 حرف).' };
  }
  if (rawItem.length > 100) {
    return { valid: false, error: 'اسم الصنف طويل جداً (الحد الأقصى 100 حرف).' };
  }
  if (rawNotes.length > 160) {
    return { valid: false, error: 'الملاحظات لا يجب أن تتجاوز 160 حرف.' };
  }

  const roommateName = sanitizeTextInput(rawName, 60);
  const rawRoomTrimmed = toEnglishDigits(input.roomNumber || '').trim();
  const roomNumber = normalizeDormRoomInput(rawRoomTrimmed);
  let itemName = sanitizeTextInput(rawItem, 100);
  const notes = sanitizeTextInput(rawNotes, 160);

  if (!roommateName || roommateName.length < 2) {
    return { valid: false, error: 'من فضلك اكتب اسمك الأول باللغة العربية علشان المشرف يعرف الطلب بتاع مين.' };
  }
  if (isReservedPlaceholderName(roommateName)) {
    return { valid: false, error: 'يرجى كتابة اسمك الحقيقي ثنائي باللغة العربية (غير مسموح باسم "طالب السكن").' };
  }
  if (!isArabicOnlyStudentName(roommateName)) {
    return { valid: false, error: 'يرجى كتابة الاسم باللغة العربية فقط.' };
  }
  if (!rawRoomTrimmed) {
    return { valid: false, error: 'من فضلك اكتب رقم الغرفة بالأرقام الإنجليزي.' };
  }
  if (!roomNumber) {
    return { valid: false, error: 'من فضلك اكتب رقم الغرفة بالأرقام الإنجليزي فقط.' };
  }
  if (!itemName) {
    return {
      valid: false,
      error: options?.isSyrianMenuEnabled
        ? 'من فضلك اختر صنفاً من قائمة سندوتشات سوري المتاحة.'
        : 'من فضلك اكتب اسم الصنف المطلوب باللغة العربية.',
    };
  }
  if (!isArabicOnlyOrderText(itemName)) {
    return { valid: false, error: 'يرجى كتابة الطلب باللغة العربية فقط.' };
  }
  if (notes && !isArabicOnlyOrderText(notes)) {
    return { valid: false, error: 'يرجى كتابة الملاحظات باللغة العربية فقط.' };
  }

  const quantity = Number(toEnglishDigits(String(input.quantity)));
  if (!Number.isFinite(quantity) || quantity < 1 || quantity > 100 || !Number.isInteger(quantity)) {
    return { valid: false, error: 'الكمية لازم تكون رقم صحيح من 1 لـ 100.' };
  }

  let unitPrice = Number(toEnglishDigits(String(input.unitPrice)));
  if (options?.isSyrianMenuEnabled) {
    const matchedMenuOption = findSyrianMenuItem(itemName);
    if (!matchedMenuOption) {
      return {
        valid: false,
        error: 'من فضلك اختر من أصناف سندوتشات سوري المحددة فقط.',
      };
    }
    const { spiceChoice } = parseSyrianSpiceItemName(itemName);
    itemName =
      matchedMenuOption.section === 'sandwiches' && spiceChoice
        ? formatSyrianItemWithSpice(matchedMenuOption.itemName, spiceChoice)
        : matchedMenuOption.itemName;
    unitPrice = matchedMenuOption.unitPrice;
  }

  if (!Number.isFinite(unitPrice) || unitPrice <= 0 || unitPrice > 10000) {
    return { valid: false, error: 'من فضلك اكتب سعر الوحدة بالأرقام الإنجليزي (أكبر من صفر).' };
  }

  const rawCash =
    input.cashPaidAmount === '' ? 0 : Number(toEnglishDigits(String(input.cashPaidAmount)));
  if (!Number.isFinite(rawCash) || rawCash < 0 || rawCash > 50000) {
    return { valid: false, error: 'مبلغ الكاش غير صحيح.' };
  }

  const normalizedItemKey = normalizeArabicItemName(itemName);
  if (!normalizedItemKey) {
    return { valid: false, error: 'من فضلك اكتب اسم صنف واضح باللغة العربية.' };
  }

  return {
    valid: true,
    sanitized: {
      roommateName,
      roomNumber: roomNumber.slice(0, 30),
      itemName,
      normalizedItemKey,
      category: input.category,
      quantity,
      unitPrice: Math.round(unitPrice * 100) / 100,
      paymentMethod: input.paymentMethod,
      cashPaidAmount: input.paymentMethod === 'cash' ? Math.round(rawCash * 100) / 100 : 0,
      notes,
    },
  };
}

/**
 * Authorization (تحديد الصلاحيات):
 * Verifies that a user is only allowed to modify or delete their own orders,
 * unless they are an authenticated Supervisor (isSupervisorUnlocked === true).
 */
export function canUserModifyOrder(
  order: { deviceId?: string; roommateName?: string; roomNumber?: string } | null | undefined,
  actor: {
    deviceId: string;
    name?: string;
    room?: string;
    isSupervisorUnlocked?: boolean;
  }
): boolean {
  if (!order) return false;
  if (actor.isSupervisorUnlocked === true) return true;

  const actorDevice = (actor.deviceId || '').trim();
  const orderDevice = (order.deviceId || '').trim();
  if (!actorDevice || !orderDevice || actorDevice !== orderDevice) {
    return false;
  }

  if (actor.name && order.roommateName && actor.name.trim() !== order.roommateName.trim()) {
    return false;
  }
  if (actor.room && order.roomNumber) {
    const actorRoomNorm = normalizeDormRoomInput(actor.room) || actor.room.trim();
    const orderRoomNorm = normalizeDormRoomInput(order.roomNumber) || order.roomNumber.trim();
    if (actorRoomNorm !== orderRoomNorm) {
      return false;
    }
  }

  return true;
}

export type MasterPaymentFilter = 'all' | 'unpaid' | 'paid' | 'cash' | 'vodafone_cash';
export type MasterDeliveryFilter = 'all' | 'undelivered' | 'delivered';
export type MasterPurchaseFilter = 'all' | 'unpurchased' | 'purchased';

export interface MasterOrderFilters {
  roomNumber: string; // 'all' or 'غرفة 404' .. 'غرفة 410'
  paymentFilter: MasterPaymentFilter;
  deliveryFilter: MasterDeliveryFilter;
  purchaseFilter: MasterPurchaseFilter;
  searchQuery?: string;
}

/**
 * Filters raw orders according to the Supervisor's active filters:
 * 1. Room filter (غرفة 404–410)
 * 2. Payment status / method filter (لسه مدفعش / خالص / كاش / فودافون كاش)
 * 3. Delivery status filter (لسه مستلمش / استلم حاجته)
 * 4. Store purchase filter (نواقص لسه متجابش / تم شراؤه)
 * 5. Search query by student name, item name, or room
 */
export function filterOrdersForMaster(
  orders: RoommateOrderItem[],
  filters: MasterOrderFilters
): RoommateOrderItem[] {
  const cleanSearch = (filters.searchQuery || '').trim().toLowerCase();
  const normalizedSearch = cleanSearch ? normalizeArabicItemName(cleanSearch) : '';

  return orders.filter((order) => {
    if (filters.roomNumber && filters.roomNumber !== 'all') {
      if (order.roomNumber !== filters.roomNumber) return false;
    }

    if (filters.paymentFilter === 'unpaid' && order.isPaid) return false;
    if (filters.paymentFilter === 'paid' && !order.isPaid) return false;
    if (filters.paymentFilter === 'cash' && order.paymentMethod !== 'cash') return false;
    if (filters.paymentFilter === 'vodafone_cash' && order.paymentMethod === 'cash') return false;

    if (filters.deliveryFilter === 'undelivered' && order.isDelivered) return false;
    if (filters.deliveryFilter === 'delivered' && !order.isDelivered) return false;

    if (filters.purchaseFilter === 'unpurchased' && order.isPurchased) return false;
    if (filters.purchaseFilter === 'purchased' && !order.isPurchased) return false;

    if (cleanSearch) {
      const nameMatch = order.roommateName.toLowerCase().includes(cleanSearch);
      const roomMatch = order.roomNumber.toLowerCase().includes(cleanSearch);
      const rawItemMatch = order.itemName.toLowerCase().includes(cleanSearch);
      const normItemMatch =
        normalizedSearch.length > 0 &&
        (order.normalizedItemKey || normalizeArabicItemName(order.itemName)).includes(
          normalizedSearch
        );
      if (!nameMatch && !roomMatch && !rawItemMatch && !normItemMatch) {
        return false;
      }
    }

    return true;
  });
}

export { SESSION_STATUS_STEPS, DEFAULT_HOUSE_JOIN_CODE };

/**
 * Cycles the session status with a single Supervisor button click:
 * 'open' (مفتوح) -> 'sent' (اتبعت) -> 'arrived' (وصل) -> 'open' (مفتوح)
 */
export function getNextSessionStatus(current: SessionStatus): SessionStatus {
  if (current === 'open') return 'sent';
  if (current === 'sent') return 'arrived';
  return 'open';
}

export function getSessionStatusLabelAr(status: SessionStatus): string {
  if (status === 'sent') return 'اتبعت';
  if (status === 'arrived') return 'وصل';
  return 'مفتوح';
}

export function getNextSessionStatusActionLabelAr(current: SessionStatus): string {
  if (current === 'open') return 'تغيير الحالة: اتبعت 🛵';
  if (current === 'sent') return 'تغيير الحالة: وصل 🎉';
  return 'فتح طلب جديد (مفتوح) 🔄';
}

/**
 * Any person can edit or delete their own items ONLY while session status is 'open' (مفتوح).
 * Once status becomes 'sent' (اتبعت) or 'arrived' (وصل), modifications are locked.
 */
export function canModifyOrdersInSession(status: SessionStatus): boolean {
  return status === 'open';
}

/**
 * Counts total units of sandwiches/main items versus sauces/extras.
 */
export function countSandwichesAndSauces(orders: RoommateOrderItem[]): {
  sandwichesCount: number;
  saucesCount: number;
  totalCount: number;
} {
  let sandwichesCount = 0;
  let saucesCount = 0;
  for (const item of orders) {
    const qty = Number.isFinite(item.quantity) ? item.quantity : 0;
    if (getOrderItemSortGroup(item.itemName) === 1) {
      saucesCount += qty;
    } else {
      sandwichesCount += qty;
    }
  }
  return {
    sandwichesCount,
    saucesCount,
    totalCount: sandwichesCount + saucesCount,
  };
}

/**
 * Aggregates identical items from all people into a ready-to-send vertical Arabic summary string
 * sorted strictly: Sandwiches cheapest -> most expensive first, then Sauces/Extras cheapest -> most expensive,
 * followed by total sandwiches and sauces counts.
 */
export function buildCompactItemsSummary(orders: RoommateOrderItem[]): string {
  const aggregated = aggregateOrdersForMaster(orders);
  if (aggregated.length === 0) return '';
  const sortedForMenu = [...aggregated].sort((a, b) =>
    compareOrderItemsBySectionAndPrice(
      { itemName: a.displayName, unitPrice: a.unitPrice },
      { itemName: b.displayName, unitPrice: b.unitPrice }
    )
  );
  const { sandwichesCount, saucesCount } = countSandwichesAndSauces(orders);
  const lines = sortedForMenu.map((item) => `${item.totalQuantity} ${item.displayName}`);
  lines.push('────────────────────');
  lines.push(`إجمالي السندوتشات: ${sandwichesCount}`);
  lines.push(`إجمالي الصوصات: ${saucesCount}`);
  return lines.join('\n');
}

/**
 * Builds the full WhatsApp share URL (`https://wa.me/?text=...`) for a given summary text.
 */
export function buildWhatsAppShareUrl(text: string): string {
  const cleanText = (text || '').trim();
  return `https://wa.me/?text=${encodeURIComponent(cleanText)}`;
}

/**
 * Validates the dormitory house join code (كود السكن) so only residents with the right code can enter.
 */
export function validateHouseJoinCode(
  rawCode: string,
  expectedCode: string = DEFAULT_HOUSE_JOIN_CODE
): { valid: boolean; normalizedCode: string; errorAr?: string } {
  const normalized = toEnglishDigits(rawCode || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, '');

  if (!normalized) {
    return {
      valid: false,
      normalizedCode: '',
      errorAr: 'من فضلك اكتب كود السكن للدخول (الكود الافتراضي للسكن: 404410).',
    };
  }

  const allowedCodes = new Set([
    expectedCode.toUpperCase(),
    DEFAULT_HOUSE_JOIN_CODE.toUpperCase(),
    'SAKAN2026',
    'SAKAN',
    'STEM',
  ]);

  if (!allowedCodes.has(normalized)) {
    return {
      valid: false,
      normalizedCode: normalized,
      errorAr: 'كود السكن غير صحيح — تأكد من كود السكن من المشرف (404410).',
    };
  }

  return {
    valid: true,
    normalizedCode: DEFAULT_HOUSE_JOIN_CODE,
  };
}

/**
 * Pure transformation for Supervisor edits on a student's orders, payment status,
 * payment method, and paid cash amount. Computes updated orders, newly added orders,
 * and deleted order IDs deterministically.
 */
export function applySupervisorStudentEdits(
  summary: RoommateFinancialSummary,
  draft: SupervisorStudentEditDraft,
  nowIso: string = new Date().toISOString()
): {
  valid: boolean;
  errorAr?: string;
  updatedOrders: RoommateOrderItem[];
  addedOrders: RoommateOrderItem[];
  deletedOrderIds: string[];
} {
  const cleanName = sanitizeTextInput(toEnglishDigits(draft.roommateName || '').trim(), 60);
  const cleanRoom = normalizeDormRoomInput(toEnglishDigits(draft.roomNumber || '').trim()) || summary.roomNumber;

  if (!cleanName || cleanName.length < 2 || isReservedPlaceholderName(cleanName)) {
    return {
      valid: false,
      errorAr: 'يرجى كتابة اسم صحيح للطالب.',
      updatedOrders: [],
      addedOrders: [],
      deletedOrderIds: [],
    };
  }

  const cleanItems = (draft.items || [])
    .map((item) => {
      const itemName = sanitizeTextInput(toEnglishDigits(item.itemName || '').trim(), 100);
      const qty = Math.floor(Number(toEnglishDigits(String(item.quantity))));
      const price = Math.round(Number(toEnglishDigits(String(item.unitPrice))) * 100) / 100;
      return {
        id: item.id,
        itemName,
        quantity: Number.isFinite(qty) ? qty : 0,
        unitPrice: Number.isFinite(price) ? price : 0,
      };
    })
    .filter((item) => item.itemName.length > 0 && item.quantity >= 1 && item.unitPrice > 0);

  if (cleanItems.length === 0) {
    return {
      valid: false,
      errorAr: 'لازم يكون في صنف واحد على الأقل بكمية وسعر صحيحين (أو استخدم زر حذف لمسح الطلب بالكامل).',
      updatedOrders: [],
      addedOrders: [],
      deletedOrderIds: [],
    };
  }

  const paymentMethod: PaymentMethod = draft.paymentMethod === 'wallet' ? 'wallet' : 'cash';
  const rawCash = Number(toEnglishDigits(String(draft.cashPaidAmount)));
  const totalCashPaid =
    paymentMethod === 'cash' && Number.isFinite(rawCash) && rawCash >= 0
      ? Math.min(50000, Math.round(rawCash * 100) / 100)
      : 0;

  const newSubtotal = Math.round(
    cleanItems.reduce((sum, item) => sum + item.quantity * item.unitPrice, 0) * 100
  ) / 100;
  const newTotalRequired = Math.round((newSubtotal + summary.deliveryShare) * 100) / 100;
  const hasPendingChange = paymentMethod === 'cash' && totalCashPaid > newTotalRequired;

  const existingById = new Map<string, RoommateOrderItem>();
  for (const item of summary.items) {
    existingById.set(item.id, item);
  }
  const templateOrder = summary.items[0];
  const keptIds = new Set<string>();
  const updatedOrders: RoommateOrderItem[] = [];
  const addedOrders: RoommateOrderItem[] = [];

  cleanItems.forEach((draftItem, idx) => {
    const cashForThisOrder = idx === 0 && paymentMethod === 'cash' ? totalCashPaid : 0;
    const normalizedItemKey = normalizeArabicItemName(draftItem.itemName) || draftItem.itemName;
    const existing = draftItem.id ? existingById.get(draftItem.id) : undefined;

    if (existing) {
      keptIds.add(existing.id);
      updatedOrders.push({
        ...existing,
        roommateName: cleanName,
        roomNumber: cleanRoom,
        itemName: draftItem.itemName,
        normalizedItemKey,
        quantity: Math.min(100, draftItem.quantity),
        unitPrice: Math.min(10000, draftItem.unitPrice),
        paymentMethod,
        cashPaidAmount: cashForThisOrder,
        isPaid: Boolean(draft.isFullyPaid),
        isChangeReturned: !hasPendingChange,
        updatedAt: nowIso,
      });
    } else {
      const generatedId = `sup_edit_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 6)}`;
      addedOrders.push({
        id: generatedId,
        deviceId: templateOrder?.deviceId || `supervisor_added_${Date.now()}`,
        sessionId: templateOrder?.sessionId || 'shared_session',
        sessionOwnerId: templateOrder?.sessionOwnerId || 'master',
        authorUid: templateOrder?.authorUid || 'master',
        memberUids: templateOrder?.memberUids || [],
        roommateName: cleanName,
        roomNumber: cleanRoom,
        itemName: draftItem.itemName,
        normalizedItemKey,
        category: templateOrder?.category || 'meals',
        quantity: Math.min(100, draftItem.quantity),
        unitPrice: Math.min(10000, draftItem.unitPrice),
        paymentMethod,
        cashPaidAmount: cashForThisOrder,
        isPaid: Boolean(draft.isFullyPaid),
        isChangeReturned: !hasPendingChange,
        isPurchased: templateOrder?.isPurchased || false,
        isDelivered: templateOrder?.isDelivered || false,
        notes: '',
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  });

  const deletedOrderIds = summary.items
    .map((i) => i.id)
    .filter((id) => !keptIds.has(id));

  return {
    valid: true,
    updatedOrders,
    addedOrders,
    deletedOrderIds,
  };
}

export const SUPERVISOR_LOCAL_TOGGLE_GUARD_MS = 8000;

/**
 * Pure last-write-wins + local-write guard for Supervisor toggle switches
 * (Delivery enabled/fee, Syrian Sandwiches menu) so stale cold-server, SSE,
 * or remote sync echoes can never flip a toggle back off after clicking.
 */
export function shouldApplyRemoteToggleUpdate(params: {
  incomingUpdatedAtMs: number;
  lastKnownUpdatedAtMs: number;
  lastLocalWriteMs: number;
  nowMs?: number;
}): boolean {
  const now = params.nowMs ?? Date.now();
  if (
    params.lastLocalWriteMs > 0 &&
    now - params.lastLocalWriteMs < SUPERVISOR_LOCAL_TOGGLE_GUARD_MS
  ) {
    return false;
  }
  const incomingTs =
    Number.isFinite(params.incomingUpdatedAtMs) && params.incomingUpdatedAtMs > 0
      ? params.incomingUpdatedAtMs
      : 0;
  const knownTs =
    Number.isFinite(params.lastKnownUpdatedAtMs) && params.lastKnownUpdatedAtMs > 0
      ? params.lastKnownUpdatedAtMs
      : 0;

  if (knownTs > 0 && incomingTs <= knownTs) {
    return false;
  }
  return true;
}

/**
 * Keeps only orders created strictly after the Supervisor's last "مسح الكل" (Clear All) epoch.
 * Orders stay persisted across reloads and server restarts until Supervisor triggers Clear All.
 */
export function filterOrdersAfterClearEpoch(
  orders: RoommateOrderItem[],
  clearedAtMs: number
): RoommateOrderItem[] {
  if (!Number.isFinite(clearedAtMs) || clearedAtMs <= 0) {
    return orders;
  }
  return orders.filter((order) => {
    const createdMs = Date.parse(order.createdAt || '');
    if (Number.isFinite(createdMs) && createdMs > 0) {
      return createdMs > clearedAtMs;
    }
    const updatedMs = Date.parse(order.updatedAt || '');
    if (Number.isFinite(updatedMs) && updatedMs > 0) {
      return updatedMs > clearedAtMs;
    }
    return false;
  });
}

export function clampClearEpochMs(rawEpochMs: number, nowMs: number = Date.now()): number {
  if (!Number.isFinite(rawEpochMs) || rawEpochMs <= 0) {
    return 0;
  }
  return Math.min(rawEpochMs, nowMs + 5000);
}

export function resolveEffectiveClearEpoch(params: {
  localEpochMs: number;
  serverEpochMs: number;
  serverHasActiveOrders: boolean;
  nowMs?: number;
}): number {
  const now = params.nowMs ?? Date.now();
  const safeLocal = clampClearEpochMs(params.localEpochMs, now);
  const safeServer = clampClearEpochMs(params.serverEpochMs, now);

  // If the server is authoritative with a valid epoch and active orders exist (e.g. after server reset or skewed local clock),
  // prefer the server epoch so valid incoming orders are never hidden by a stale browser epoch.
  if (params.serverHasActiveOrders && safeServer < safeLocal) {
    return safeServer;
  }
  // If browser clock was previously skewed into the future (> now + 5s), trust the server epoch immediately.
  if (Number.isFinite(params.localEpochMs) && params.localEpochMs > now + 5000) {
    return safeServer;
  }
  return Math.max(safeLocal, safeServer);
}

/**
 * Merges a newly added item into the student's local unsent draft cart without publishing to Supervisor.
 */
export function mergeDraftItemIntoCart(
  drafts: RoommateOrderItem[],
  newOrder: RoommateOrderItem
): RoommateOrderItem[] {
  const cleanPrice = Math.round(newOrder.unitPrice * 100) / 100;
  const newKey = newOrder.normalizedItemKey || normalizeArabicItemName(newOrder.itemName);

  const matchIdx = drafts.findIndex((o) => {
    const existingKey = o.normalizedItemKey || normalizeArabicItemName(o.itemName);
    return existingKey === newKey && Math.round(o.unitPrice * 100) / 100 === cleanPrice;
  });

  if (matchIdx === -1) {
    return [newOrder, ...drafts];
  }

  return drafts.map((o, idx) =>
    idx === matchIdx
      ? {
          ...o,
          quantity: Math.max(1, Math.min(100, o.quantity + newOrder.quantity)),
          updatedAt: newOrder.updatedAt || new Date().toISOString(),
        }
      : o
  );
}

/**
 * Prepares the student's combined sent + draft orders for explicit submission to the Supervisor.
 * Only called when the student clicks "إرسال الطلب للمشرف".
 */
export function prepareOrdersForSupervisorSubmission(params: {
  sentOrders: RoommateOrderItem[];
  draftOrders: RoommateOrderItem[];
  paymentMethod: 'cash' | 'wallet';
  totalPreparedCash: number;
  activeDeliveryFee: number;
  nowIso?: string;
}): {
  mergedAllSentOrders: RoommateOrderItem[];
  totalRequired: number;
  effectiveTotalCash: number;
} {
  const nowIso = params.nowIso || new Date().toISOString();
  const working: RoommateOrderItem[] = params.sentOrders.map((o) => ({ ...o }));

  for (const draft of params.draftOrders) {
    const cleanPrice = Math.round(draft.unitPrice * 100) / 100;
    const draftKey = draft.normalizedItemKey || normalizeArabicItemName(draft.itemName);
    const existingIdx = working.findIndex(
      (o) =>
        !o.isPaid &&
        !o.isPurchased &&
        (o.normalizedItemKey || normalizeArabicItemName(o.itemName)) === draftKey &&
        Math.round(o.unitPrice * 100) / 100 === cleanPrice
    );
    if (existingIdx !== -1) {
      working[existingIdx] = {
        ...working[existingIdx],
        quantity: Math.max(1, Math.min(100, working[existingIdx].quantity + draft.quantity)),
        updatedAt: nowIso,
      };
    } else {
      working.unshift({
        ...draft,
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    }
  }

  const itemsSub =
    Math.round(working.reduce((acc, o) => acc + o.quantity * o.unitPrice, 0) * 100) / 100;
  const deliveryFee =
    working.length > 0 ? Math.max(0, Math.round((Number(params.activeDeliveryFee) || 0) * 100) / 100) : 0;
  const totalRequired = Math.round((itemsSub + deliveryFee) * 100) / 100;
  const effectiveTotalCash =
    params.paymentMethod === 'cash'
      ? Math.max(totalRequired, Math.round((Number(params.totalPreparedCash) || totalRequired) * 100) / 100)
      : 0;

  const mergedAllSentOrders = working.map((ord, idx) => ({
    ...ord,
    paymentMethod: params.paymentMethod,
    cashPaidAmount: params.paymentMethod === 'cash' && idx === 0 ? effectiveTotalCash : 0,
    updatedAt: nowIso,
  }));

  return {
    mergedAllSentOrders,
    totalRequired,
    effectiveTotalCash,
  };
}

export const SUPERVISOR_LOCAL_ORDERS_GUARD_MS = 10000;

function pickPreferredOrderVersion(params: {
  current: RoommateOrderItem;
  incoming: RoommateOrderItem;
  preferIncomingOnTie: boolean;
  protectLocalWrites: boolean;
}): RoommateOrderItem {
  if (params.protectLocalWrites) {
    return params.current;
  }
  const currentUpdatedMs = Date.parse(params.current.updatedAt || '');
  const incomingUpdatedMs = Date.parse(params.incoming.updatedAt || '');
  const validCurrent = Number.isFinite(currentUpdatedMs) ? currentUpdatedMs : 0;
  const validIncoming = Number.isFinite(incomingUpdatedMs) ? incomingUpdatedMs : 0;
  if (validIncoming > validCurrent) {
    return params.incoming;
  }
  if (validCurrent > validIncoming) {
    return params.current;
  }
  return params.preferIncomingOnTie ? params.incoming : params.current;
}

/**
 * Reconciles Supervisor master orders with a server poll response so cold, stale,
 * or split serverless containers can never wipe Supervisor orders or revert
 * optimistic actions like "استلمت الفلوس", while genuine updates, explicit deletions,
 * and "مسح الكل" clear epochs still apply immediately.
 */
export function reconcileMasterOrdersFromServer(params: {
  currentOrders: RoommateOrderItem[];
  incomingOrders: RoommateOrderItem[];
  incomingOrdersUpdatedAt: number;
  lastSyncedUpdatedAt: number;
  hasPersistedOrdersMutation: boolean;
  effectiveClearEpochMs: number;
  deletedOrderIds: ReadonlySet<string>;
  serverDeletedOrderIds?: readonly string[];
  lastLocalOrdersWriteMs?: number;
  nowMs?: number;
}): {
  orders: RoommateOrderItem[];
  nextSyncedUpdatedAt: number;
  appliedServerList: boolean;
} {
  const mergedDeletedIds = new Set<string>(params.deletedOrderIds);
  if (Array.isArray(params.serverDeletedOrderIds)) {
    for (const id of params.serverDeletedOrderIds) {
      if (id) mergedDeletedIds.add(id);
    }
  }

  const currentFiltered = filterOrdersAfterClearEpoch(
    params.currentOrders,
    params.effectiveClearEpochMs
  ).filter((o) => !mergedDeletedIds.has(o.id));

  const incomingFiltered = filterOrdersAfterClearEpoch(
    params.incomingOrders,
    params.effectiveClearEpochMs
  ).filter((o) => !mergedDeletedIds.has(o.id));

  const incomingTs =
    Number.isFinite(params.incomingOrdersUpdatedAt) && params.incomingOrdersUpdatedAt > 0
      ? params.incomingOrdersUpdatedAt
      : 0;
  const lastSyncedTs =
    Number.isFinite(params.lastSyncedUpdatedAt) && params.lastSyncedUpdatedAt > 0
      ? params.lastSyncedUpdatedAt
      : 0;

  // 1. Cold or uninitialized server container returning [] without any persisted mutation/clear
  if (!params.hasPersistedOrdersMutation && incomingFiltered.length === 0) {
    return {
      orders: currentFiltered,
      nextSyncedUpdatedAt: Math.max(lastSyncedTs, params.effectiveClearEpochMs),
      appliedServerList: false,
    };
  }

  // 2. Older container snapshot behind what this client has already synced
  if (incomingTs > 0 && lastSyncedTs > 0 && incomingTs < lastSyncedTs) {
    return {
      orders: currentFiltered,
      nextSyncedUpdatedAt: lastSyncedTs,
      appliedServerList: false,
    };
  }

  const now = params.nowMs ?? Date.now();
  const lastWrite = params.lastLocalOrdersWriteMs ?? 0;
  const protectLocalWrites =
    lastWrite > 0 && now - lastWrite >= 0 && now - lastWrite < SUPERVISOR_LOCAL_ORDERS_GUARD_MS;

  // Merge non-deleted orders from current + incoming so partial/split containers never erase items
  const mergedMap = new Map<string, RoommateOrderItem>();
  for (const ord of currentFiltered) {
    mergedMap.set(ord.id, ord);
  }
  const preferIncomingOnTie = incomingTs > lastSyncedTs;
  for (const ord of incomingFiltered) {
    const existing = mergedMap.get(ord.id);
    if (!existing) {
      mergedMap.set(ord.id, ord);
    } else {
      mergedMap.set(
        ord.id,
        pickPreferredOrderVersion({
          current: existing,
          incoming: ord,
          preferIncomingOnTie,
          protectLocalWrites,
        })
      );
    }
  }

  const mergedList = Array.from(mergedMap.values()).sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || '')
  );

  // If a recent local write is still settling and server snapshot has <= timestamp, don't advance as appliedServerList
  if (protectLocalWrites && incomingTs <= lastSyncedTs) {
    return {
      orders: mergedList,
      nextSyncedUpdatedAt: Math.max(lastSyncedTs, incomingTs, params.effectiveClearEpochMs),
      appliedServerList: false,
    };
  }

  return {
    orders: mergedList,
    nextSyncedUpdatedAt: Math.max(lastSyncedTs, incomingTs, params.effectiveClearEpochMs),
    appliedServerList: true,
  };
}

/**
 * Safely merges a Student's local sent orders with the server's response so cold/partial
 * polls never wipe submitted items or revert local edits/payment updates.
 */
export function reconcileStudentOrdersFromServer(params: {
  currentOrders: RoommateOrderItem[];
  incomingOrders: RoommateOrderItem[];
  effectiveClearEpochMs: number;
  deletedOrderIds: ReadonlySet<string>;
  serverDeletedOrderIds?: readonly string[];
  lastLocalWriteMs?: number;
  nowMs?: number;
}): RoommateOrderItem[] {
  const mergedDeletedIds = new Set<string>(params.deletedOrderIds);
  if (Array.isArray(params.serverDeletedOrderIds)) {
    for (const id of params.serverDeletedOrderIds) {
      if (id) mergedDeletedIds.add(id);
    }
  }

  const currentFiltered = filterOrdersAfterClearEpoch(
    params.currentOrders,
    params.effectiveClearEpochMs
  ).filter((o) => !mergedDeletedIds.has(o.id));

  const incomingFiltered = filterOrdersAfterClearEpoch(
    params.incomingOrders,
    params.effectiveClearEpochMs
  ).filter((o) => !mergedDeletedIds.has(o.id));

  const now = params.nowMs ?? Date.now();
  const lastWrite = params.lastLocalWriteMs ?? 0;
  const protectLocalWrites =
    lastWrite > 0 && now - lastWrite >= 0 && now - lastWrite < SUPERVISOR_LOCAL_ORDERS_GUARD_MS;

  const mergedMap = new Map<string, RoommateOrderItem>();
  for (const ord of currentFiltered) {
    mergedMap.set(ord.id, ord);
  }
  for (const ord of incomingFiltered) {
    const existing = mergedMap.get(ord.id);
    if (!existing) {
      mergedMap.set(ord.id, ord);
    } else {
      mergedMap.set(
        ord.id,
        pickPreferredOrderVersion({
          current: existing,
          incoming: ord,
          preferIncomingOnTie: !protectLocalWrites,
          protectLocalWrites,
        })
      );
    }
  }

  return Array.from(mergedMap.values()).sort((a, b) =>
    (b.createdAt || '').localeCompare(a.createdAt || '')
  );
}
