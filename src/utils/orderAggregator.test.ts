import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeArabicItemName,
  aggregateOrdersForMaster,
  calculateRoommateSummaries,
  calculateSessionFinancials,
  validateOrderItemInput,
  mergeDraftItemIntoCart,
  prepareOrdersForSupervisorSubmission,
  filterOrdersAfterClearEpoch,
  clampClearEpochMs,
  resolveEffectiveClearEpoch,
} from './orderAggregator.ts';
import { DORM_ROOMS, type RoommateOrderItem } from '../types/orders.ts';

function createMockOrder(overrides: Partial<RoommateOrderItem>): RoommateOrderItem {
  const itemName = overrides.itemName ?? 'شيبسي';
  return {
    id: overrides.id ?? 'ord_1',
    deviceId: overrides.deviceId,
    sessionId: 'session_1',
    sessionOwnerId: 'user_1',
    authorUid: 'user_1',
    memberUids: ['user_1'],
    roommateName: overrides.roommateName ?? 'أحمد',
    roomNumber: overrides.roomNumber ?? 'غرفة 404',
    itemName,
    normalizedItemKey: overrides.normalizedItemKey ?? normalizeArabicItemName(itemName),
    category: overrides.category ?? 'snacks',
    quantity: overrides.quantity ?? 1,
    unitPrice: overrides.unitPrice ?? 15,
    paymentMethod: overrides.paymentMethod ?? 'cash',
    cashPaidAmount: overrides.cashPaidAmount ?? 15,
    isPaid: overrides.isPaid ?? true,
    isPurchased: overrides.isPurchased ?? false,
    isDelivered: overrides.isDelivered ?? false,
    isDeliveryExempt: overrides.isDeliveryExempt ?? false,
    notes: overrides.notes ?? '',
    createdAt: overrides.createdAt ?? '2026-10-18T14:00:00Z',
    updatedAt: overrides.updatedAt ?? '2026-10-18T14:00:00Z',
  };
}

test('DORM_ROOMS starts at 404 and ends at 410 (no 411)', () => {
  assert.equal(DORM_ROOMS.length, 7);
  assert.equal(DORM_ROOMS[0], 'غرفة 404');
  assert.equal(DORM_ROOMS[DORM_ROOMS.length - 1], 'غرفة 410');
  assert.equal((DORM_ROOMS as readonly string[]).includes('غرفة 411'), false);
});

test('normalizeArabicItemName unifies شيبسي, شبسي, and شيبي into a single key', () => {
  const k1 = normalizeArabicItemName('شيبسي');
  const k2 = normalizeArabicItemName('شبسي');
  const k3 = normalizeArabicItemName('شيبي');
  const k4 = normalizeArabicItemName('  شيبسى  ');

  assert.equal(k1, 'شيبسي');
  assert.equal(k2, 'شيبسي');
  assert.equal(k3, 'شيبسي');
  assert.equal(k4, 'شيبسي');
});

test('aggregateOrdersForMaster sums 1 شيبسي + 1 شبسي + 3 شيبي into 5 شيبسي for the Master', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({ id: '1', roommateName: 'أحمد', roomNumber: 'غرفة 404', itemName: 'شيبسي', quantity: 1, unitPrice: 15 }),
    createMockOrder({ id: '2', roommateName: 'محمد', roomNumber: 'غرفة 406', itemName: 'شبسي', quantity: 1, unitPrice: 15 }),
    createMockOrder({ id: '3', roommateName: 'كريم', roomNumber: 'غرفة 410', itemName: 'شيبي', quantity: 3, unitPrice: 15 }),
  ];

  const masterList = aggregateOrdersForMaster(orders);
  assert.equal(masterList.length, 1);
  assert.equal(masterList[0].displayName, 'شيبسي');
  assert.equal(masterList[0].totalQuantity, 5);
  assert.equal(masterList[0].totalCost, 75);
  assert.equal(masterList[0].requesters.length, 3);
});

test('calculateRoommateSummaries keeps cash orders unpaid (not خالص) until Master marks isPaid=true', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: '1',
      roommateName: 'أحمد',
      roomNumber: 'غرفة 404',
      itemName: 'شيبسي',
      quantity: 2,
      unitPrice: 15,
      paymentMethod: 'cash',
      cashPaidAmount: 50,
      isPaid: false, // Student ordered from room, Master hasn't collected money yet
    }),
    createMockOrder({
      id: '2',
      roommateName: 'عمر',
      roomNumber: 'غرفة 407',
      itemName: 'شيبي',
      quantity: 3,
      unitPrice: 15,
      paymentMethod: 'cash',
      cashPaidAmount: 45,
      isPaid: true, // Master already collected money and settled
    }),
  ];

  const summaries = calculateRoommateSummaries(orders, 0);
  assert.equal(summaries.length, 2);

  const ahmed = summaries.find((s) => s.roommateName === 'أحمد')!;
  assert.equal(ahmed.totalRequired, 30);
  assert.equal(ahmed.cashPaidAmount, 50);
  assert.equal(ahmed.changeDue, 20);
  assert.equal(ahmed.remainingUnpaid, 30);
  assert.equal(ahmed.isFullyPaid, false);

  const omar = summaries.find((s) => s.roommateName === 'عمر')!;
  assert.equal(omar.totalRequired, 45);
  assert.equal(omar.changeDue, 0);
  assert.equal(omar.remainingUnpaid, 0);
  assert.equal(omar.isFullyPaid, true);

  const financials = calculateSessionFinancials(orders, 0);
  assert.equal(financials.totalUnits, 5);
  assert.equal(financials.distinctItemsCount, 1);
  assert.equal(financials.grandTotal, 75);
  assert.equal(financials.totalCashCollected, 45);
  assert.equal(financials.totalChangeToReturn, 20);
  assert.equal(financials.cashShortfall, 30);
});

test('validateOrderItemInput requires a room number (rejects empty or non-numeric roomNumber) and normalizes typed room numbers', () => {
  const emptyRoom = validateOrderItemInput({
    roommateName: 'ياسين',
    roomNumber: '',
    itemName: 'شيبسي',
    category: 'snacks',
    quantity: 1,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 15,
    notes: '',
  });
  assert.equal(emptyRoom.valid, false);

  const invalidNonNumericRoom = validateOrderItemInput({
    roommateName: 'ياسين',
    roomNumber: 'غرفة بدون رقم',
    itemName: 'شيبسي',
    category: 'snacks',
    quantity: 2,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 30,
    notes: '',
  });
  assert.equal(invalidNonNumericRoom.valid, false);

  const validTypedRoom = validateOrderItemInput({
    roommateName: 'ياسين',
    roomNumber: '410',
    itemName: 'شيبي',
    category: 'snacks',
    quantity: 3,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 50,
    notes: 'ملح وخل',
  });
  assert.equal(validTypedRoom.valid, true);
  assert.equal(validTypedRoom.sanitized?.roomNumber, 'غرفة 410');
  assert.equal(validTypedRoom.sanitized?.normalizedItemKey, 'شيبسي');
  assert.equal(validTypedRoom.sanitized?.cashPaidAmount, 50);
});

test('validateOrderItemInput accepts Arabic order items and rejects malformed empty item names', () => {
  const emptyItem = validateOrderItemInput({
    roommateName: 'ياسين أحمد',
    roomNumber: '404',
    itemName: '   ',
    category: 'snacks',
    quantity: 1,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 15,
    notes: '',
  });
  assert.equal(emptyItem.valid, false);
});

test('triggerSupervisorLockNotification creates distinct Arabic payloads for المشرف lock and unlock', async () => {
  const { triggerSupervisorLockNotification } = await import('./supervisorNotifications.ts');
  const lockPayload = triggerSupervisorLockNotification(true);
  assert.ok(lockPayload);
  assert.equal(lockPayload?.locked, true);
  assert.equal(lockPayload?.title.includes('المشرف'), true);
  assert.equal(lockPayload?.title.includes('قفل الطلبات'), true);

  const unlockPayload = triggerSupervisorLockNotification(false);
  assert.ok(unlockPayload);
  assert.equal(unlockPayload?.locked, false);
  assert.equal(unlockPayload?.title.includes('المشرف'), true);
  assert.equal(unlockPayload?.title.includes('فتح الطلبات'), true);
});

test('filterOrdersForMaster filters by room, payment, delivery, store purchase, and search query', async () => {
  const { filterOrdersForMaster } = await import('./orderAggregator.ts');
  const sampleOrders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'o1',
      roommateName: 'أحمد',
      roomNumber: 'غرفة 404',
      itemName: 'شيبسي',
      paymentMethod: 'cash',
      isPaid: false,
      isDelivered: false,
      isPurchased: false,
    }),
    createMockOrder({
      id: 'o2',
      roommateName: 'محمود',
      roomNumber: 'غرفة 407',
      itemName: 'بيبسي',
      paymentMethod: 'wallet',
      isPaid: true,
      isDelivered: true,
      isPurchased: true,
    }),
  ];

  // 1. Filter by room 404
  const room404 = filterOrdersForMaster(sampleOrders, {
    roomNumber: 'غرفة 404',
    paymentFilter: 'all',
    deliveryFilter: 'all',
    purchaseFilter: 'all',
  });
  assert.equal(room404.length, 1);
  assert.equal(room404[0].id, 'o1');

  // 2. Filter by unpaid
  const unpaid = filterOrdersForMaster(sampleOrders, {
    roomNumber: 'all',
    paymentFilter: 'unpaid',
    deliveryFilter: 'all',
    purchaseFilter: 'all',
  });
  assert.equal(unpaid.length, 1);
  assert.equal(unpaid[0].id, 'o1');

  // 3. Filter by undelivered
  const undelivered = filterOrdersForMaster(sampleOrders, {
    roomNumber: 'all',
    paymentFilter: 'all',
    deliveryFilter: 'undelivered',
    purchaseFilter: 'all',
  });
  assert.equal(undelivered.length, 1);
  assert.equal(undelivered[0].id, 'o1');

  // 4. Filter by unpurchased
  const unpurchased = filterOrdersForMaster(sampleOrders, {
    roomNumber: 'all',
    paymentFilter: 'all',
    deliveryFilter: 'all',
    purchaseFilter: 'unpurchased',
  });
  assert.equal(unpurchased.length, 1);
  assert.equal(unpurchased[0].id, 'o1');

  // 5. Filter by search query (normalized alias 'شبسي')
  const searchAlias = filterOrdersForMaster(sampleOrders, {
    roomNumber: 'all',
    paymentFilter: 'all',
    deliveryFilter: 'all',
    purchaseFilter: 'all',
    searchQuery: 'شبسي',
  });
  assert.equal(searchAlias.length, 1);
  assert.equal(searchAlias[0].id, 'o1');
});

test('calculateRoommateSummaries and calculateSessionFinancials apply Supervisor delivery fee per student', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'd1',
      roommateName: 'يامن الريس',
      roomNumber: 'غرفة 406',
      itemName: 'شيبسي',
      quantity: 2,
      unitPrice: 15, // 30 EGP items
      paymentMethod: 'cash',
      cashPaidAmount: 50, // prepared 50 EGP
      isPaid: false,
    }),
  ];

  // When Supervisor enables delivery with 10 EGP fee:
  const summaries = calculateRoommateSummaries(orders, 10);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].itemsSubtotal, 30);
  assert.equal(summaries[0].deliveryShare, 10);
  assert.equal(summaries[0].totalRequired, 40);
  assert.equal(summaries[0].changeDue, 10); // 50 - 40 = 10 EGP

  const financials = calculateSessionFinancials(orders, 10);
  assert.equal(financials.itemsSubtotal, 30);
  assert.equal(financials.deliveryFee, 10);
  assert.equal(financials.grandTotal, 40);
  assert.equal(financials.totalChangeToReturn, 10);
  assert.equal(financials.cashShortfall, 40);
});

test('same student ordering twice is grouped under a single name and aggregateOrdersForMaster separates priceBreakdown per unit price', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'o_10',
      roommateName: 'عمر سمير',
      roomNumber: 'غرفة 405',
      itemName: 'شيبسي',
      normalizedItemKey: 'شيبسي',
      quantity: 1,
      unitPrice: 10,
      cashPaidAmount: 25,
    }),
    createMockOrder({
      id: 'o_15',
      roommateName: 'عمر  سمير',
      roomNumber: 'غرفة 405',
      itemName: 'شيبسي',
      normalizedItemKey: 'شيبسي',
      quantity: 1,
      unitPrice: 15,
      cashPaidAmount: 0,
    }),
  ];

  const summaries = calculateRoommateSummaries(orders, 0);
  assert.equal(summaries.length, 1);
  assert.equal(summaries[0].roommateName, 'عمر سمير');
  assert.equal(summaries[0].itemsCount, 2);
  assert.equal(summaries[0].itemsSubtotal, 25);

  const aggregated = aggregateOrdersForMaster(orders);
  assert.equal(aggregated.length, 1);
  assert.equal(aggregated[0].totalQuantity, 2);
  assert.equal(aggregated[0].requesters.length, 1);
  assert.equal(aggregated[0].requesters[0].quantity, 2);
  assert.equal(aggregated[0].priceBreakdown.length, 2);
  assert.deepEqual(aggregated[0].priceBreakdown[0], {
    unitPrice: 10,
    quantity: 1,
    subtotal: 10,
  });
  assert.deepEqual(aggregated[0].priceBreakdown[1], {
    unitPrice: 15,
    quantity: 1,
    subtotal: 15,
  });
});

test('canUserModifyOrder enforces strict ownership by deviceId or student profile unless Supervisor unlocked', async () => {
  const { canUserModifyOrder } = await import('./orderAggregator.ts');
  const order = createMockOrder({
    id: 'ord_sec_1',
    deviceId: 'dev_owner_123',
    roommateName: 'ياسين',
    roomNumber: 'غرفة 404',
  });

  // Matching deviceId + matching student profile is allowed
  assert.equal(
    canUserModifyOrder(order, {
      deviceId: 'dev_owner_123',
      name: 'ياسين',
      room: 'غرفة 404',
      isSupervisorUnlocked: false,
    }),
    true
  );

  // Different deviceId or different student is rejected
  assert.equal(
    canUserModifyOrder(order, {
      deviceId: 'dev_intruder_999',
      name: 'مخترق',
      room: 'غرفة 408',
      isSupervisorUnlocked: false,
    }),
    false
  );

  // Supervisor (isSupervisorUnlocked=true) is allowed
  assert.equal(
    canUserModifyOrder(order, {
      deviceId: 'dev_supervisor',
      isSupervisorUnlocked: true,
    }),
    true
  );
});

test('validateOrderItemInput blocks XSS/SQLi injection attempts in name or item fields', () => {
  const xssAttempt = validateOrderItemInput({
    roommateName: '<script>alert(1)</script>',
    roomNumber: 'غرفة 404',
    itemName: 'شيبسي',
    category: 'snacks',
    quantity: 1,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 15,
    notes: '',
  });
  assert.equal(xssAttempt.valid, false);
});

test('validateOrderItemInput rejects English or non-Arabic order item names and accepts Arabic-only items', () => {
  const englishOrder = validateOrderItemInput({
    roommateName: 'أحمد محمد',
    roomNumber: '404',
    itemName: 'Chipsy',
    category: 'snacks',
    quantity: 1,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 15,
    notes: '',
  });
  assert.equal(englishOrder.valid, false);
  assert.equal(englishOrder.error, 'يرجى كتابة الطلب باللغة العربية فقط.');

  const mixedEnglishOrder = validateOrderItemInput({
    roommateName: 'أحمد محمد',
    roomNumber: '404',
    itemName: 'شيبسي Jumbo',
    category: 'snacks',
    quantity: 1,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 15,
    notes: '',
  });
  assert.equal(mixedEnglishOrder.valid, false);
  assert.equal(mixedEnglishOrder.error, 'يرجى كتابة الطلب باللغة العربية فقط.');

  const arabicOrder = validateOrderItemInput({
    roommateName: 'أحمد محمد',
    roomNumber: '404',
    itemName: 'شيبسي عائلي',
    category: 'snacks',
    quantity: 2,
    unitPrice: 15,
    paymentMethod: 'cash',
    cashPaidAmount: 30,
    notes: '',
  });
  assert.equal(arabicOrder.valid, true);
  assert.equal(arabicOrder.sanitized?.itemName, 'شيبسي عائلي');
});

test('when isSyrianMenuEnabled is true, validateOrderItemInput accepts only SYRIAN_SANDWICHES_MENU items and enforces menu prices', async () => {
  const { SYRIAN_SANDWICHES_MENU } = await import('./orderAggregator.ts');
  assert.equal(SYRIAN_SANDWICHES_MENU.length, 10);

  // Non-Syrian item is rejected when Syrian menu mode is active
  const nonSyrian = validateOrderItemInput(
    {
      roommateName: 'أحمد محمد',
      roomNumber: '404',
      itemName: 'شيبسي عائلي',
      category: 'snacks',
      quantity: 1,
      unitPrice: 15,
      paymentMethod: 'cash',
      cashPaidAmount: 15,
      notes: '',
    },
    { isSyrianMenuEnabled: true }
  );
  assert.equal(nonSyrian.valid, false);
  assert.equal(nonSyrian.error, 'من فضلك اختر من أصناف سندوتشات سوري المحددة فقط.');

  // All 10 Syrian menu items are accepted and enforce their official menu price
  for (const menuOpt of SYRIAN_SANDWICHES_MENU) {
    const res = validateOrderItemInput(
      {
        roommateName: 'أحمد محمد',
        roomNumber: '404',
        itemName: menuOpt.itemName,
        category: 'snacks',
        quantity: 2,
        unitPrice: 999, // Even if tampered, enforced to menuOpt.unitPrice
        paymentMethod: 'cash',
        cashPaidAmount: menuOpt.unitPrice * 2,
        notes: '',
      },
      { isSyrianMenuEnabled: true }
    );
    assert.equal(res.valid, true, `Expected ${menuOpt.itemName} to be valid`);
    assert.equal(res.sanitized?.itemName, menuOpt.itemName);
    assert.equal(res.sanitized?.unitPrice, menuOpt.unitPrice);
  }
});

test('Session status lifecycle cycles open -> sent -> arrived -> open and locks student edits after open', async () => {
  const {
    getNextSessionStatus,
    canModifyOrdersInSession,
    getSessionStatusLabelAr,
  } = await import('./orderAggregator.ts');

  assert.equal(getNextSessionStatus('open'), 'sent');
  assert.equal(getNextSessionStatus('sent'), 'arrived');
  assert.equal(getNextSessionStatus('arrived'), 'open');

  assert.equal(getSessionStatusLabelAr('open'), 'مفتوح');
  assert.equal(getSessionStatusLabelAr('sent'), 'اتبعت');
  assert.equal(getSessionStatusLabelAr('arrived'), 'وصل');

  assert.equal(canModifyOrdersInSession('open'), true);
  assert.equal(canModifyOrdersInSession('sent'), false);
  assert.equal(canModifyOrdersInSession('arrived'), false);
});

test('buildCompactItemsSummary aggregates identical items vertically line-by-line sorted sandwiches cheapest->expensive then sauces with totals', async () => {
  const { buildCompactItemsSummary, buildWhatsAppShareUrl } = await import(
    './orderAggregator.ts'
  );

  const items: RoommateOrderItem[] = [
    createMockOrder({ id: 's1', itemName: 'شاورما', quantity: 2, unitPrice: 40 }),
    createMockOrder({ id: 's2', itemName: 'كولا', quantity: 2, unitPrice: 15 }),
    createMockOrder({ id: 's3', itemName: 'شاورما', quantity: 1, unitPrice: 40 }),
  ];

  const expected = [
    '2 كولا',
    '3 شاورما',
    '────────────────────',
    'إجمالي السندوتشات: 5',
    'إجمالي الصوصات: 0',
  ].join('\n');

  const summary = buildCompactItemsSummary(items);
  assert.equal(summary, expected);

  const waUrl = buildWhatsAppShareUrl(summary);
  assert.equal(waUrl, `https://wa.me/?text=${encodeURIComponent(expected)}`);
});

test('validateHouseJoinCode accepts only the valid house join code (404410)', async () => {
  const { validateHouseJoinCode } = await import('./orderAggregator.ts');
  assert.equal(validateHouseJoinCode('404410', '404410').valid, true);
  assert.equal(validateHouseJoinCode(' 404410 ', '404410').valid, true);
  assert.equal(validateHouseJoinCode('000000', '404410').valid, false);
  assert.equal(validateHouseJoinCode('', '404410').valid, false);
});

test('calculateSessionFinancials reconciles totalCashCollected + totalDigitalCollected + cashShortfall === grandTotal and preserves changeDue after isPaid=true', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'c1',
      roommateName: 'أحمد سامي',
      roomNumber: 'غرفة 404',
      itemName: 'بطاطس',
      quantity: 2,
      unitPrice: 30, // 60 EGP
      paymentMethod: 'cash',
      cashPaidAmount: 100, // handed 100 EGP -> 40 EGP change owed
      isPaid: true, // Supervisor clicked استلمت الفلوس
      isChangeReturned: false,
    }),
    createMockOrder({
      id: 'v1',
      roommateName: 'محمود علي',
      roomNumber: 'غرفة 405',
      itemName: 'بطاطس موتزريلا',
      quantity: 2,
      unitPrice: 45, // 90 EGP
      paymentMethod: 'wallet',
      cashPaidAmount: 0,
      isPaid: true, // Paid via Vodafone Cash
    }),
    createMockOrder({
      id: 'u1',
      roommateName: 'كريم حسن',
      roomNumber: 'غرفة 406',
      itemName: 'بطاطس باكت',
      quantity: 1,
      unitPrice: 40, // 40 EGP
      paymentMethod: 'cash',
      cashPaidAmount: 40,
      isPaid: false, // Still unpaid
    }),
  ];

  const summaries = calculateRoommateSummaries(orders, 0);
  const ahmed = summaries.find((s) => s.roommateName === 'أحمد سامي')!;
  assert.equal(ahmed.isFullyPaid, true);
  assert.equal(ahmed.changeDue, 40);
  assert.equal(ahmed.isChangeReturned, false);

  const financials = calculateSessionFinancials(orders, 0);
  assert.equal(financials.grandTotal, 190);
  assert.equal(financials.totalCashCollected, 60);
  assert.equal(financials.totalDigitalCollected, 90);
  assert.equal(financials.cashShortfall, 40);
  assert.equal(
    financials.totalCashCollected + financials.totalDigitalCollected + financials.cashShortfall,
    financials.grandTotal
  );
  assert.equal(financials.totalChangeToReturn, 40);

  // Once Supervisor returns change (cashPaidAmount = 60 / isChangeReturned = true), changeDue becomes 0
  const afterReturn = orders.map((o) =>
    o.id === 'c1' ? { ...o, cashPaidAmount: 60, isChangeReturned: true } : o
  );
  const financialsAfterReturn = calculateSessionFinancials(afterReturn, 0);
  assert.equal(financialsAfterReturn.totalChangeToReturn, 0);
});

test('validateOrderItemInput strictly rejects reserved placeholder names like طالب السكن and طلبات السكن', () => {
  const placeholder1 = validateOrderItemInput({
    roommateName: 'طالب السكن',
    roomNumber: '404',
    itemName: 'بطاطس وسط',
    category: 'snacks',
    quantity: 1,
    unitPrice: 30,
    paymentMethod: 'cash',
    cashPaidAmount: 30,
    notes: '',
  });
  assert.equal(placeholder1.valid, false);

  const placeholder2 = validateOrderItemInput({
    roommateName: 'طلبات السكن',
    roomNumber: '404',
    itemName: 'بطاطس وسط',
    category: 'snacks',
    quantity: 1,
    unitPrice: 30,
    paymentMethod: 'cash',
    cashPaidAmount: 30,
    notes: '',
  });
  assert.equal(placeholder2.valid, false);
});

test('calculateSessionFinancials separates unpaidCashAmount and unpaidDigitalAmount (Vodafone Cash) accurately', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'uc1',
      roommateName: 'أحمد سامي',
      roomNumber: 'غرفة 404',
      itemName: 'بطاطس وسط',
      quantity: 2,
      unitPrice: 30, // 60 EGP unpaid cash
      paymentMethod: 'cash',
      cashPaidAmount: 60,
      isPaid: false,
    }),
    createMockOrder({
      id: 'uv1',
      roommateName: 'محمود علي',
      roomNumber: 'غرفة 405',
      itemName: 'بطاطس موتزريلا كبير',
      quantity: 2,
      unitPrice: 45, // 90 EGP unpaid Vodafone Cash
      paymentMethod: 'wallet',
      cashPaidAmount: 0,
      isPaid: false,
    }),
    createMockOrder({
      id: 'pv1',
      roommateName: 'كريم حسن',
      roomNumber: 'غرفة 406',
      itemName: 'بطاطس كبير',
      quantity: 1,
      unitPrice: 35, // 35 EGP paid Vodafone Cash
      paymentMethod: 'wallet',
      cashPaidAmount: 0,
      isPaid: true,
    }),
  ];

  const financials = calculateSessionFinancials(orders, 0);
  assert.equal(financials.grandTotal, 185);
  assert.equal(financials.totalCashCollected, 0);
  assert.equal(financials.totalDigitalCollected, 35);
  assert.equal(financials.unpaidCashAmount, 60);
  assert.equal(financials.unpaidDigitalAmount, 90);
  assert.equal(financials.cashShortfall, 150);
  assert.equal(
    financials.totalCashCollected +
      financials.totalDigitalCollected +
      financials.unpaidCashAmount +
      financials.unpaidDigitalAmount,
    financials.grandTotal
  );
});

test('aggregateOrdersForMaster, countSandwichesAndSauces, and buildCompactItemsSummary sort Sandwiches cheapest->most expensive first, then Sauces with totals', async () => {
  const { buildCompactItemsSummary, countSandwichesAndSauces } = await import(
    './orderAggregator.ts'
  );

  const mixedOrders: RoommateOrderItem[] = [
    createMockOrder({ id: 'o1', itemName: 'صوص تكساس', quantity: 2, unitPrice: 15 }),
    createMockOrder({ id: 'o2', itemName: 'بطاطس موتزريلا كبير', quantity: 1, unitPrice: 45 }),
    createMockOrder({ id: 'o3', itemName: 'تومية وسط', quantity: 3, unitPrice: 5 }),
    createMockOrder({ id: 'o4', itemName: 'بطاطس كبير', quantity: 2, unitPrice: 35 }),
    createMockOrder({ id: 'o5', itemName: 'تومية كبير', quantity: 1, unitPrice: 10 }),
    createMockOrder({ id: 'o6', itemName: 'بطاطس وسط', quantity: 4, unitPrice: 30 }),
    createMockOrder({ id: 'o7', itemName: 'بطاطس موتزريلا وسط', quantity: 1, unitPrice: 40 }),
  ];

  const counts = countSandwichesAndSauces(mixedOrders);
  assert.deepEqual(counts, { sandwichesCount: 8, saucesCount: 6, totalCount: 14 });

  const aggregated = aggregateOrdersForMaster(mixedOrders);
  assert.deepEqual(
    aggregated.map((a) => a.displayName),
    [
      'بطاطس وسط',
      'بطاطس كبير',
      'بطاطس موتزريلا وسط',
      'بطاطس موتزريلا كبير',
      'تومية وسط',
      'تومية كبير',
      'صوص تكساس',
    ]
  );

  const compact = buildCompactItemsSummary(mixedOrders);
  assert.equal(
    compact,
    [
      '4 بطاطس وسط',
      '2 بطاطس كبير',
      '1 بطاطس موتزريلا وسط',
      '1 بطاطس موتزريلا كبير',
      '3 تومية وسط',
      '1 تومية كبير',
      '2 صوص تكساس',
      '────────────────────',
      'إجمالي السندوتشات: 8',
      'إجمالي الصوصات: 6',
    ].join('\n')
  );
});

test('calculateSessionFinancials tracks totalDeliveryCollected vs totalDeliveryExpected accurately', () => {
  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'd1',
      roommateName: 'أحمد سامي',
      roomNumber: 'غرفة 404',
      itemName: 'بطاطس وسط',
      quantity: 1,
      unitPrice: 30,
      paymentMethod: 'cash',
      cashPaidAmount: 35,
      isPaid: true,
    }),
    createMockOrder({
      id: 'd2',
      roommateName: 'كريم حسن',
      roomNumber: 'غرفة 405',
      itemName: 'بطاطس كبير',
      quantity: 1,
      unitPrice: 35,
      paymentMethod: 'wallet',
      cashPaidAmount: 0,
      isPaid: true,
    }),
    createMockOrder({
      id: 'd3',
      roommateName: 'محمود علي',
      roomNumber: 'غرفة 406',
      itemName: 'بطاطس وسط',
      quantity: 1,
      unitPrice: 30,
      paymentMethod: 'cash',
      cashPaidAmount: 35,
      isPaid: false,
    }),
  ];

  // Delivery fee 5 EGP per student -> 3 students total = 15 expected, 2 paid = 10 collected
  const financials = calculateSessionFinancials(orders, 5);
  assert.equal(financials.totalDeliveryExpected, 15);
  assert.equal(financials.totalDeliveryCollected, 10);
});

test('applySupervisorStudentEdits updates items, adds new items, deletes removed items, undoes isPaid, and updates paid cash cleanly', async () => {
  const { applySupervisorStudentEdits } = await import('./orderAggregator.ts');

  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'e1',
      roommateName: 'إبراهيم حسين',
      roomNumber: 'غرفة 407',
      itemName: 'بطاطس وسط',
      quantity: 1,
      unitPrice: 30,
      paymentMethod: 'cash',
      cashPaidAmount: 100,
      isPaid: true,
    }),
    createMockOrder({
      id: 'e2',
      roommateName: 'إبراهيم حسين',
      roomNumber: 'غرفة 407',
      itemName: 'تومية وسط',
      quantity: 1,
      unitPrice: 5,
      paymentMethod: 'cash',
      cashPaidAmount: 0,
      isPaid: true,
    }),
  ];

  const [summary] = calculateRoommateSummaries(orders, 0);
  const res = applySupervisorStudentEdits(summary, {
    roommateName: 'إبراهيم حسين',
    roomNumber: 'غرفة 408',
    paymentMethod: 'cash',
    isFullyPaid: false, // Supervisor undid paid status
    cashPaidAmount: 85, // Updated paid cash
    items: [
      { id: 'e1', itemName: 'بطاطس موتزريلا وسط', quantity: 2, unitPrice: 40 }, // Edited
      // e2 removed -> should appear in deletedOrderIds
      { itemName: 'تومية كبير', quantity: 1, unitPrice: 10 }, // Newly added
    ],
  });

  assert.equal(res.valid, true);
  assert.deepEqual(res.deletedOrderIds, ['e2']);
  assert.equal(res.updatedOrders.length, 1);
  assert.equal(res.updatedOrders[0].itemName, 'بطاطس موتزريلا وسط');
  assert.equal(res.updatedOrders[0].quantity, 2);
  assert.equal(res.updatedOrders[0].unitPrice, 40);
  assert.equal(res.updatedOrders[0].roomNumber, 'غرفة 408');
  assert.equal(res.updatedOrders[0].isPaid, false);
  assert.equal(res.updatedOrders[0].cashPaidAmount, 85);

  assert.equal(res.addedOrders.length, 1);
  assert.equal(res.addedOrders[0].itemName, 'تومية كبير');
  assert.equal(res.addedOrders[0].cashPaidAmount, 0);
  assert.equal(res.addedOrders[0].isPaid, false);
});

test('shouldApplyRemoteToggleUpdate blocks stale server/MQTT/Firestore echoes after Supervisor clicks toggle', async () => {
  const { shouldApplyRemoteToggleUpdate, SUPERVISOR_LOCAL_TOGGLE_GUARD_MS } = await import(
    './orderAggregator.ts'
  );

  const clickTime = 1_700_000_000_000;

  // Within guard window (e.g., 500ms after clicking), stale server echo MUST be rejected
  assert.equal(
    shouldApplyRemoteToggleUpdate({
      incomingUpdatedAtMs: clickTime + 100,
      lastKnownUpdatedAtMs: clickTime,
      lastLocalWriteMs: clickTime,
      nowMs: clickTime + 500,
    }),
    false
  );

  // After guard window, a cold server (timestamp 0) or older timestamp MUST still be rejected
  assert.equal(
    shouldApplyRemoteToggleUpdate({
      incomingUpdatedAtMs: 0,
      lastKnownUpdatedAtMs: clickTime,
      lastLocalWriteMs: clickTime,
      nowMs: clickTime + SUPERVISOR_LOCAL_TOGGLE_GUARD_MS + 1000,
    }),
    false
  );

  // After guard window, a genuinely newer update from another Supervisor device IS accepted
  assert.equal(
    shouldApplyRemoteToggleUpdate({
      incomingUpdatedAtMs: clickTime + SUPERVISOR_LOCAL_TOGGLE_GUARD_MS + 500,
      lastKnownUpdatedAtMs: clickTime,
      lastLocalWriteMs: clickTime,
      nowMs: clickTime + SUPERVISOR_LOCAL_TOGGLE_GUARD_MS + 1000,
    }),
    true
  );
});

test('evaluateProfileEditCooldown allows first edit, blocks edits for 7 days, then re-enables after 7 days', async () => {
  const { evaluateProfileEditCooldown, PROFILE_EDIT_COOLDOWN_MS } = await import(
    './emailOtpService.ts'
  );

  const now = 1_700_000_000_000;

  // Never edited before -> allowed
  const first = evaluateProfileEditCooldown(null, now);
  assert.equal(first.canEdit, true);

  // Edited 2 days ago -> blocked with 5 days remaining
  const twoDaysMs = 2 * 24 * 60 * 60 * 1000;
  const blocked = evaluateProfileEditCooldown(now - twoDaysMs, now);
  assert.equal(blocked.canEdit, false);
  assert.equal(blocked.remainingDays, 5);

  // Edited 7+ days ago -> allowed again
  const afterWeek = evaluateProfileEditCooldown(now - PROFILE_EDIT_COOLDOWN_MS - 1000, now);
  assert.equal(afterWeek.canEdit, true);
});

test('mergeDraftItemIntoCart merges same item and price locally and keeps different prices separate', () => {
  const first = createMockOrder({ id: 'd1', itemName: 'شيبسي', unitPrice: 15, quantity: 1 });
  const sameAlias = createMockOrder({ id: 'd2', itemName: 'شبسي', unitPrice: 15, quantity: 2 });
  const diffPrice = createMockOrder({ id: 'd3', itemName: 'شيبسي', unitPrice: 20, quantity: 1 });

  let cart = mergeDraftItemIntoCart([], first);
  cart = mergeDraftItemIntoCart(cart, sameAlias);
  assert.equal(cart.length, 1);
  assert.equal(cart[0].quantity, 3);

  cart = mergeDraftItemIntoCart(cart, diffPrice);
  assert.equal(cart.length, 2);
});

test('prepareOrdersForSupervisorSubmission merges drafts into sent orders and computes exact totals', () => {
  const sent = [
    createMockOrder({
      id: 's1',
      itemName: 'بطاطس سوري',
      unitPrice: 35,
      quantity: 1,
      isPaid: false,
      isPurchased: false,
      cashPaidAmount: 40,
    }),
  ];
  const drafts = [
    createMockOrder({
      id: 'd1',
      itemName: 'بطاطس سوري',
      unitPrice: 35,
      quantity: 1,
      isPaid: false,
      cashPaidAmount: 0,
    }),
    createMockOrder({
      id: 'd2',
      itemName: 'ثومية',
      unitPrice: 10,
      quantity: 2,
      isPaid: false,
      cashPaidAmount: 0,
    }),
  ];

  const result = prepareOrdersForSupervisorSubmission({
    sentOrders: sent,
    draftOrders: drafts,
    paymentMethod: 'cash',
    totalPreparedCash: 100,
    activeDeliveryFee: 5,
    nowIso: '2026-12-01T12:00:00.000Z',
  });

  // 2×35 + 2×10 = 90 items + 5 delivery = 95 required, 100 prepared cash
  assert.equal(result.mergedAllSentOrders.length, 2);
  assert.equal(result.totalRequired, 95);
  assert.equal(result.effectiveTotalCash, 100);
  assert.equal(result.mergedAllSentOrders[0].cashPaidAmount, 100);
  assert.equal(result.mergedAllSentOrders[1].cashPaidAmount, 0);
});

test('filterOrdersAfterClearEpoch keeps orders strictly after clear epoch and wipes older ones', () => {
  const clearTime = Date.parse('2026-12-01T10:00:00.000Z');
  const older = createMockOrder({ id: 'old', createdAt: '2026-12-01T09:59:59.000Z' });
  const exact = createMockOrder({ id: 'exact', createdAt: '2026-12-01T10:00:00.000Z' });
  const newer = createMockOrder({ id: 'new', createdAt: '2026-12-01T10:00:01.000Z' });

  const kept = filterOrdersAfterClearEpoch([older, exact, newer], clearTime);
  assert.deepEqual(
    kept.map((o) => o.id),
    ['new']
  );
});

test('strict owner-only exemptions: ONLY yamenelrays1@gmail.com gets 0 delivery and unlimited profile edits', async () => {
  const { isOwnerAccountEmail, evaluateProfileEditCooldown } = await import(
    './emailOtpService.ts'
  );

  // 1. Profile edit cooldown exemption strictly for yamenelrays1@gmail.com
  assert.equal(isOwnerAccountEmail('yamenelrays1@gmail.com'), true);
  assert.equal(isOwnerAccountEmail('YAMENELRAYS1@GMAIL.COM'), true);
  assert.equal(isOwnerAccountEmail('yamenelrays2@gmail.com'), false);
  assert.equal(isOwnerAccountEmail('other.student@gmail.com'), false);
  assert.equal(isOwnerAccountEmail(''), false);

  const now = 1_700_000_000_000;
  // Owner can edit 1 second after last edit
  assert.equal(evaluateProfileEditCooldown(now - 1000, now, 'yamenelrays1@gmail.com').canEdit, true);
  // Any other email is strictly blocked for 7 days
  assert.equal(evaluateProfileEditCooldown(now - 1000, now, 'other.student@gmail.com').canEdit, false);
  assert.equal(evaluateProfileEditCooldown(now - 1000, now, 'yamenelrays2@gmail.com').canEdit, false);

  // 2. Delivery fee exemption strictly for orders stamped isDeliveryExempt=true (never by display name)
  const ownerOrder = createMockOrder({
    id: 'owner_1',
    roommateName: 'يامن الريس',
    roomNumber: 'غرفة 404',
    unitPrice: 50,
    quantity: 1,
    cashPaidAmount: 50,
    isPaid: true,
    isDeliveryExempt: true,
  });
  // Another student trying to spoof the name "يامن الريس" from a different email has isDeliveryExempt=false
  const spoofedNameStudent = createMockOrder({
    id: 'spoof_1',
    roommateName: 'يامن الريس',
    roomNumber: 'غرفة 405',
    unitPrice: 50,
    quantity: 1,
    cashPaidAmount: 55,
    isPaid: true,
    isDeliveryExempt: false,
  });
  const regularStudent = createMockOrder({
    id: 'reg_1',
    roommateName: 'أحمد سامي',
    roomNumber: 'غرفة 406',
    unitPrice: 30,
    quantity: 1,
    cashPaidAmount: 35,
    isPaid: true,
    isDeliveryExempt: false,
  });

  const summaries = calculateRoommateSummaries(
    [ownerOrder, spoofedNameStudent, regularStudent],
    5
  );
  const ownerSummary = summaries.find((s) => s.roomNumber === 'غرفة 404')!;
  const spoofSummary = summaries.find((s) => s.roomNumber === 'غرفة 405')!;
  const regularSummary = summaries.find((s) => s.roomNumber === 'غرفة 406')!;

  assert.equal(ownerSummary.deliveryShare, 0);
  assert.equal(ownerSummary.totalRequired, 50);

  // Spoofed name without isDeliveryExempt MUST still pay 5 ج.م delivery!
  assert.equal(spoofSummary.deliveryShare, 5);
  assert.equal(spoofSummary.totalRequired, 55);

  // Regular student MUST pay 5 ج.م delivery!
  assert.equal(regularSummary.deliveryShare, 5);
  assert.equal(regularSummary.totalRequired, 35);

  const fin = calculateSessionFinancials([ownerOrder, spoofedNameStudent, regularStudent], 5);
  assert.equal(fin.totalDeliveryExpected, 10); // 0 + 5 + 5
  assert.equal(fin.totalDeliveryCollected, 10);
});

test('supervisorAuth enforces first-run setup (>=6 chars), scrypt hashing, HMAC Bearer tokens, and 5-attempt lockout', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    getSupervisorConfigStatus,
    setupInitialSupervisorPasscode,
    verifySupervisorPasscodeLogin,
    verifySupervisorSessionToken,
  } = await import('../server/supervisorAuth.ts');

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-auth-test-'));
  t.after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  // 1. Fresh state is unconfigured and rejects login with 412 needsSetup=true
  assert.deepEqual(getSupervisorConfigStatus({ runtimeDir, envPasscode: '' }), {
    configured: false,
    source: 'none',
  });
  const unconfiguredLogin = verifySupervisorPasscodeLogin('123456', '10.0.0.1', {
    runtimeDir,
    envPasscode: '',
    envSecret: 'test_session_secret_32_characters_ok',
  });
  assert.equal(unconfiguredLogin.ok, false);
  assert.equal(unconfiguredLogin.status, 412);
  assert.equal(unconfiguredLogin.needsSetup, true);

  // 2. Reject short passcode (<6 chars) on setup
  const shortSetup = setupInitialSupervisorPasscode('0902', {
    runtimeDir,
    envPasscode: '',
    envSecret: 'test_session_secret_32_characters_ok',
  });
  assert.equal(shortSetup.ok, false);
  assert.equal(shortSetup.status, 400);

  // 3. Valid setup stores hashed credential and issues HMAC token (handles Arabic numerals too)
  const validSetup = setupInitialSupervisorPasscode('١٢٣٤٥٦', {
    runtimeDir,
    envPasscode: '',
    envSecret: 'test_session_secret_32_characters_ok',
  });
  assert.equal(validSetup.ok, true);
  assert.equal(validSetup.status, 201);
  assert.ok(validSetup.token);

  const tokenCheck = verifySupervisorSessionToken(validSetup.token, {
    runtimeDir,
    envSecret: 'test_session_secret_32_characters_ok',
  });
  assert.equal(tokenCheck.valid, true);
  assert.equal(tokenCheck.payload?.role, 'supervisor');

  // Tampered token MUST fail verification
  const tamperedToken = `${validSetup.token}tamper`;
  assert.equal(
    verifySupervisorSessionToken(tamperedToken, {
      runtimeDir,
      envSecret: 'test_session_secret_32_characters_ok',
    }).valid,
    false
  );

  // 4. Duplicate setup is blocked with 409
  const duplicateSetup = setupInitialSupervisorPasscode('AnotherPass99', {
    runtimeDir,
    envPasscode: '',
    envSecret: 'test_session_secret_32_characters_ok',
  });
  assert.equal(duplicateSetup.ok, false);
  assert.equal(duplicateSetup.status, 409);

  // 5. Wrong passcode fails with 401 until 5th failure triggers 429 lockout
  const now = 1_750_000_000_000;
  for (let i = 1; i <= 4; i++) {
    const attempt = verifySupervisorPasscodeLogin('wrong-pass', '192.168.1.50', {
      runtimeDir,
      envPasscode: '',
      envSecret: 'test_session_secret_32_characters_ok',
      nowMs: now,
    });
    assert.equal(attempt.ok, false);
    assert.equal(attempt.status, 401);
  }
  const fifthAttempt = verifySupervisorPasscodeLogin('wrong-pass', '192.168.1.50', {
    runtimeDir,
    envPasscode: '',
    envSecret: 'test_session_secret_32_characters_ok',
    nowMs: now,
  });
  assert.equal(fifthAttempt.ok, false);
  assert.equal(fifthAttempt.status, 429);

  // Clean IP can still log in with valid normalized passcode
  const cleanLogin = verifySupervisorPasscodeLogin('123456', '192.168.1.51', {
    runtimeDir,
    envPasscode: '',
    envSecret: 'test_session_secret_32_characters_ok',
    nowMs: now,
  });
  assert.equal(cleanLogin.ok, true);
  assert.equal(cleanLogin.status, 200);
  assert.ok(cleanLogin.token);

  // 6. Configured envPasscode strictly overrides any stored setup record (single secret password only)
  const oldSetupLoginRejected = verifySupervisorPasscodeLogin('123456', '192.168.1.52', {
    runtimeDir,
    envPasscode: 'EnvSecretPass99',
    envSecret: 'test_session_secret_32_characters_ok',
    nowMs: now,
  });
  assert.equal(oldSetupLoginRejected.ok, false);
  assert.equal(oldSetupLoginRejected.status, 401);

  const envSecretLoginOk = verifySupervisorPasscodeLogin('EnvSecretPass99', '192.168.1.52', {
    runtimeDir,
    envPasscode: 'EnvSecretPass99',
    envSecret: 'test_session_secret_32_characters_ok',
    nowMs: now,
  });
  assert.equal(envSecretLoginOk.ok, true);
  assert.equal(envSecretLoginOk.status, 200);
  assert.ok(envSecretLoginOk.token);
});

test('ordersHandler enforces supervisor Bearer auth for master views/actions and strict device ownership for student edits', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { setupInitialSupervisorPasscode, signStudentSessionToken } = await import(
    '../server/supervisorAuth.ts'
  );
  const {
    handleGetOrdersRequest,
    handleCreateOrderRequest,
    handlePatchOrderRequest,
    handleDeleteOrderRequest,
    handleOrderActionRequest,
  } = await import('../server/ordersHandler.ts');

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-orders-test-'));
  t.after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  const envSecret = 'orders_test_secret_at_least_32_chars_long';
  const setup = setupInitialSupervisorPasscode('DormMaster#2026', {
    runtimeDir,
    envPasscode: '',
    envSecret,
  });
  assert.equal(setup.ok, true);
  const supervisorAuthHeaders = { authorization: `Bearer ${setup.token}` };
  const opts = { runtimeDir, envPasscode: '', envSecret };

  const studentAHeaders = {
    authorization: `Bearer ${
      signStudentSessionToken({
        email: 'ahmed@student.test',
        name: 'أحمد سامي',
        room: '404',
        deviceId: 'dev_student_a',
        runtimeDir,
        envPasscode: '',
        envSecret,
      }).token
    }`,
  };
  const studentBHeaders = {
    authorization: `Bearer ${
      signStudentSessionToken({
        email: 'karim@student.test',
        name: 'كريم حسن',
        room: '408',
        deviceId: 'dev_student_b',
        runtimeDir,
        envPasscode: '',
        envSecret,
      }).token
    }`,
  };

  // Two distinct students submit orders
  const createA = handleCreateOrderRequest({
    body: {
      id: 'ord_a1',
      deviceId: 'dev_student_a',
      roommateName: 'أحمد سامي',
      roomNumber: '404',
      itemName: 'شيبسي عائلي',
      quantity: 2,
      unitPrice: 15,
      paymentMethod: 'cash',
      cashPaidAmount: 30,
    },
    headers: studentAHeaders,
    options: opts,
  });
  assert.equal(createA.status, 201);

  const createB = handleCreateOrderRequest({
    body: {
      id: 'ord_b1',
      deviceId: 'dev_student_b',
      roommateName: 'كريم حسن',
      roomNumber: '408',
      itemName: 'بيبسي كانز',
      quantity: 1,
      unitPrice: 15,
      paymentMethod: 'cash',
      cashPaidAmount: 15,
    },
    headers: studentBHeaders,
    options: opts,
  });
  assert.equal(createB.status, 201);

  // Student GET strictly isolates own device and omits allSessionItems
  const studentGet = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_student_a' },
    headers: studentAHeaders,
    options: opts,
  });
  assert.equal(studentGet.status, 200);
  const studentOrders = studentGet.body.orders as RoommateOrderItem[];
  assert.equal(studentOrders.length, 1);
  assert.equal(studentOrders[0].id, 'ord_a1');
  assert.equal('allSessionItems' in studentGet.body, false);

  // Unauthenticated Master GET returns 401
  const unauthMasterGet = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: {},
    options: opts,
  });
  assert.equal(unauthMasterGet.status, 401);

  // Authenticated Master GET returns both students' orders
  const authMasterGet = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(authMasterGet.status, 200);
  assert.equal((authMasterGet.body.orders as RoommateOrderItem[]).length, 2);

  // Cross-student PATCH and DELETE are blocked with 403
  const intruderPatch = handlePatchOrderRequest({
    id: 'ord_a1',
    body: { deviceId: 'dev_student_b', roommateName: 'كريم حسن', roomNumber: 'غرفة 408', quantity: 5 },
    headers: studentBHeaders,
    options: opts,
  });
  assert.equal(intruderPatch.status, 403);

  const intruderDelete = handleDeleteOrderRequest({
    id: 'ord_a1',
    query: { deviceId: 'dev_student_b', roommateName: 'كريم حسن', roomNumber: 'غرفة 408' },
    headers: studentBHeaders,
    options: opts,
  });
  assert.equal(intruderDelete.status, 403);

  // Unauthenticated supervisor actions return 401
  const unauthLock = handleOrderActionRequest({
    action: 'session-status',
    body: { status: 'sent' },
    headers: {},
    options: opts,
  });
  assert.equal(unauthLock.status, 401);

  // Authenticated supervisor sets session status to 'sent', locking student edits
  const authLock = handleOrderActionRequest({
    action: 'session-status',
    body: { status: 'sent' },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(authLock.status, 200);

  const lockedStudentPatch = handlePatchOrderRequest({
    id: 'ord_a1',
    body: { deviceId: 'dev_student_a', roommateName: 'أحمد سامي', roomNumber: 'غرفة 404', quantity: 3 },
    headers: studentAHeaders,
    options: opts,
  });
  assert.equal(lockedStudentPatch.status, 403);

  // Supervisor monotonic updatedAtMs prevents stale out-of-order lock/unlock requests from reverting state
  const lockNewTs = Date.now() + 10_000;
  const unlockToggle = handleOrderActionRequest({
    action: 'lock',
    body: { locked: false, updatedAtMs: lockNewTs },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(unlockToggle.status, 200);
  assert.equal(unlockToggle.body.isOrdersLocked, false);
  assert.equal(unlockToggle.body.sessionStatus, 'open');

  const staleLockEcho = handleOrderActionRequest({
    action: 'lock',
    body: { locked: true, updatedAtMs: lockNewTs - 5_000 },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(staleLockEcho.status, 200);
  assert.equal(staleLockEcho.body.isOrdersLocked, false);
  assert.equal(staleLockEcho.body.sessionStatus, 'open');

  // Supervisor can still clear orders cleanly
  const authClear = handleOrderActionRequest({
    action: 'clear',
    body: { clearedAtMs: Date.now() + 20_000 },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(authClear.status, 200);
});

test('reconcileMasterOrdersFromServer prevents cold or stale serverless polls from wiping Supervisor orders', async () => {
  const { reconcileMasterOrdersFromServer } = await import('./orderAggregator.ts');
  const existingOrders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'ord_syr_1',
      itemName: 'بطاطس كبير',
      quantity: 1,
      unitPrice: 35,
      createdAt: '2026-12-16T21:10:00.000Z',
      updatedAt: '2026-12-16T21:10:00.000Z',
    }),
    createMockOrder({
      id: 'ord_syr_2',
      itemName: 'تومية وسط',
      quantity: 1,
      unitPrice: 5,
      createdAt: '2026-12-16T21:11:00.000Z',
      updatedAt: '2026-12-16T21:11:00.000Z',
    }),
  ];

  // 1. Cold container returns [] with hasPersistedOrdersMutation=false -> MUST preserve existingOrders
  const coldPoll = reconcileMasterOrdersFromServer({
    currentOrders: existingOrders,
    incomingOrders: [],
    incomingOrdersUpdatedAt: 0,
    lastSyncedUpdatedAt: 1_765_900_000_000,
    hasPersistedOrdersMutation: false,
    effectiveClearEpochMs: 0,
    deletedOrderIds: new Set(),
  });
  assert.equal(coldPoll.appliedServerList, false);
  assert.equal(coldPoll.orders.length, 2);
  assert.equal(coldPoll.nextSyncedUpdatedAt, 1_765_900_000_000);

  // 2. Older container snapshot (ordersUpdatedAt < lastSyncedUpdatedAt) -> MUST preserve newer existingOrders
  const stalePoll = reconcileMasterOrdersFromServer({
    currentOrders: existingOrders,
    incomingOrders: [existingOrders[0]],
    incomingOrdersUpdatedAt: 1_765_899_990_000,
    lastSyncedUpdatedAt: 1_765_900_000_000,
    hasPersistedOrdersMutation: true,
    effectiveClearEpochMs: 0,
    deletedOrderIds: new Set(),
  });
  assert.equal(stalePoll.appliedServerList, false);
  assert.equal(stalePoll.orders.length, 2);

  // 3. Genuine Supervisor "مسح الكل" clear epoch wipes orders cleanly
  const clearTs = Date.parse('2026-12-16T21:15:00.000Z');
  const clearedPoll = reconcileMasterOrdersFromServer({
    currentOrders: existingOrders,
    incomingOrders: [],
    incomingOrdersUpdatedAt: clearTs,
    lastSyncedUpdatedAt: 1_765_900_000_000,
    hasPersistedOrdersMutation: true,
    effectiveClearEpochMs: clearTs,
    deletedOrderIds: new Set(),
  });
  assert.equal(clearedPoll.appliedServerList, true);
  assert.equal(clearedPoll.orders.length, 0);
  assert.equal(clearedPoll.nextSyncedUpdatedAt, clearTs);
});

test('ordersHandler persists syrian-menu state across cold reads and tracks hasPersistedOrdersMutation', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { setupInitialSupervisorPasscode, signStudentSessionToken } = await import(
    '../server/supervisorAuth.ts'
  );
  const {
    handleGetOrdersRequest,
    handleCreateOrderRequest,
    handleOrderActionRequest,
  } = await import('../server/ordersHandler.ts');

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-syrian-test-'));
  t.after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  const envSecret = 'syrian_test_secret_at_least_32_chars_long';
  const setup = setupInitialSupervisorPasscode('DormMaster#2026', {
    runtimeDir,
    envPasscode: '',
    envSecret,
  });
  assert.equal(setup.ok, true);
  const supervisorAuthHeaders = { authorization: `Bearer ${setup.token}` };
  const opts = { runtimeDir, envPasscode: '', envSecret };

  const enteringStudentHeaders = {
    authorization: `Bearer ${
      signStudentSessionToken({
        email: 'yassin@student.test',
        name: 'ياسين أحمد',
        room: '404',
        deviceId: 'dev_entering_student',
        runtimeDir,
        envPasscode: '',
        envSecret,
      }).token
    }`,
  };

  // Untouched runtime reports hasPersistedOrdersMutation=false
  const freshGet = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_fresh' },
    options: opts,
  });
  assert.equal(freshGet.status, 200);
  assert.equal(freshGet.body.hasPersistedOrdersMutation, false);
  assert.equal(freshGet.body.isSyrianMenuEnabled, false);

  // Supervisor enables Syrian sandwiches menu -> student GET immediately sees it
  const syrianTs = Date.now() + 5_000;
  const openSyrian = handleOrderActionRequest({
    action: 'syrian-menu',
    body: { enabled: true, updatedAtMs: syrianTs },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(openSyrian.status, 200);
  assert.equal(openSyrian.body.isSyrianMenuEnabled, true);

  // Stale Syrian menu OFF request with older timestamp is rejected
  const staleOff = handleOrderActionRequest({
    action: 'syrian-menu',
    body: { enabled: false, updatedAtMs: syrianTs - 2_000 },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(staleOff.status, 200);
  assert.equal(staleOff.body.isSyrianMenuEnabled, true);

  const studentGet = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_entering_student' },
    headers: enteringStudentHeaders,
    options: opts,
  });
  assert.equal(studentGet.status, 200);
  assert.equal(studentGet.body.isSyrianMenuEnabled, true);

  // Syrian sandwich order advances ordersUpdatedAt and sets hasPersistedOrdersMutation=true
  const createSyrianOrder = handleCreateOrderRequest({
    body: {
      id: 'ord_syrian_1',
      deviceId: 'dev_entering_student',
      roommateName: 'ياسين أحمد',
      roomNumber: '404',
      itemName: 'بطاطس كبير',
      quantity: 1,
      unitPrice: 35,
      paymentMethod: 'cash',
      cashPaidAmount: 35,
    },
    headers: enteringStudentHeaders,
    options: opts,
  });
  assert.equal(createSyrianOrder.status, 201);
  assert.equal(createSyrianOrder.body.hasPersistedOrdersMutation, true);
  assert.equal(Number(createSyrianOrder.body.ordersUpdatedAt) > 0, true);

  const masterGet = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(masterGet.status, 200);
  assert.equal(masterGet.body.hasPersistedOrdersMutation, true);
  assert.equal((masterGet.body.orders as RoommateOrderItem[]).length, 1);
});

test('Syrian sandwich spice variants (حار / عادي) validate, aggregate separately, count as sandwiches, and edit in supervisor modal', async () => {
  const {
    parseSyrianSpiceItemName,
    formatSyrianItemWithSpice,
    findSyrianMenuItem,
    validateOrderItemInput,
    aggregateOrdersForMaster,
    countSandwichesAndSauces,
    applySupervisorStudentEdits,
    calculateRoommateSummaries,
  } = await import('./orderAggregator.ts');

  assert.equal(formatSyrianItemWithSpice('بطاطس كبير', 'حار'), 'بطاطس كبير (حار)');
  assert.equal(formatSyrianItemWithSpice('بطاطس كبير (عادي)', 'حار'), 'بطاطس كبير (حار)');
  assert.deepEqual(parseSyrianSpiceItemName('بطاطس كبير (حار)'), {
    baseItemName: 'بطاطس كبير',
    spiceChoice: 'حار',
  });
  assert.equal(findSyrianMenuItem('بطاطس كبير (حار)')?.id, 'fries_l');
  assert.equal(findSyrianMenuItem('بطاطس كبير (عادي)')?.unitPrice, 35);

  const spicyValid = validateOrderItemInput(
    {
      roommateName: 'زياد محمد',
      roomNumber: '405',
      itemName: 'بطاطس كبير (حار)',
      category: 'meals',
      quantity: 1,
      unitPrice: 999,
      paymentMethod: 'cash',
      cashPaidAmount: 35,
      notes: '',
    },
    { isSyrianMenuEnabled: true }
  );
  assert.equal(spicyValid.valid, true);
  assert.equal(spicyValid.sanitized?.itemName, 'بطاطس كبير (حار)');
  assert.equal(spicyValid.sanitized?.unitPrice, 35);

  const regularValid = validateOrderItemInput(
    {
      roommateName: 'زياد محمد',
      roomNumber: '405',
      itemName: 'بطاطس كبير (عادي)',
      category: 'meals',
      quantity: 2,
      unitPrice: 35,
      paymentMethod: 'cash',
      cashPaidAmount: 70,
      notes: '',
    },
    { isSyrianMenuEnabled: true }
  );
  assert.equal(regularValid.valid, true);
  assert.equal(regularValid.sanitized?.itemName, 'بطاطس كبير (عادي)');

  const orders: RoommateOrderItem[] = [
    createMockOrder({
      id: 'sp1',
      roommateName: 'زياد محمد',
      roomNumber: '405',
      itemName: spicyValid.sanitized!.itemName,
      normalizedItemKey: spicyValid.sanitized!.normalizedItemKey,
      quantity: 1,
      unitPrice: 35,
    }),
    createMockOrder({
      id: 'sp2',
      roommateName: 'زياد محمد',
      roomNumber: '405',
      itemName: regularValid.sanitized!.itemName,
      normalizedItemKey: regularValid.sanitized!.normalizedItemKey,
      quantity: 2,
      unitPrice: 35,
    }),
    createMockOrder({
      id: 'sc1',
      roommateName: 'زياد محمد',
      roomNumber: '405',
      itemName: 'تومية وسط',
      normalizedItemKey: 'تومية وسط',
      quantity: 1,
      unitPrice: 5,
    }),
  ];

  const agg = aggregateOrdersForMaster(orders);
  assert.equal(agg.length, 3);
  assert.equal(agg.some((a) => a.displayName === 'بطاطس كبير (حار)' && a.totalQuantity === 1), true);
  assert.equal(agg.some((a) => a.displayName === 'بطاطس كبير (عادي)' && a.totalQuantity === 2), true);

  const counts = countSandwichesAndSauces(orders);
  assert.equal(counts.sandwichesCount, 3);
  assert.equal(counts.saucesCount, 1);

  const summaries = calculateRoommateSummaries(orders, 0);
  assert.equal(summaries.length, 1);
  const edited = applySupervisorStudentEdits(summaries[0], {
    roommateName: 'زياد محمد',
    roomNumber: 'غرفة 405',
    paymentMethod: 'cash',
    isFullyPaid: false,
    cashPaidAmount: 110,
    items: [
      { id: 'sp1', itemName: 'بطاطس كبير (حار)', quantity: 1, unitPrice: 35 },
      { id: 'sp2', itemName: 'بطاطس كبير (حار)', quantity: 2, unitPrice: 35 },
      { id: 'sc1', itemName: 'تومية وسط', quantity: 1, unitPrice: 5 },
    ],
  });
  assert.equal(edited.valid, true);
  assert.equal(edited.updatedOrders[1].itemName, 'بطاطس كبير (حار)');
});

test('reconcileMasterOrdersFromServer preserves optimistic isPaid ("استلمت") under write guard and merges split-container orders without erasing them', async () => {
  const { reconcileMasterOrdersFromServer, reconcileStudentOrdersFromServer } = await import(
    './orderAggregator.ts'
  );

  const clickMs = 1_766_000_000_000;
  const orderA = createMockOrder({
    id: 'ord_a',
    roommateName: 'أحمد',
    itemName: 'بطاطس وسط',
    isPaid: true,
    updatedAt: new Date(clickMs).toISOString(),
  });
  const orderB = createMockOrder({
    id: 'ord_b',
    roommateName: 'محمود',
    itemName: 'تومية وسط',
    isPaid: false,
    updatedAt: new Date(clickMs - 5_000).toISOString(),
  });

  // 1. Concurrent/stale server poll with equal ordersUpdatedAt & isPaid:false during write guard MUST keep isPaid:true
  const staleOrderA = { ...orderA, isPaid: false, updatedAt: new Date(clickMs - 2_000).toISOString() };
  const guarded = reconcileMasterOrdersFromServer({
    currentOrders: [orderA, orderB],
    incomingOrders: [staleOrderA, orderB],
    incomingOrdersUpdatedAt: clickMs,
    lastSyncedUpdatedAt: clickMs,
    hasPersistedOrdersMutation: true,
    effectiveClearEpochMs: 0,
    deletedOrderIds: new Set(),
    lastLocalOrdersWriteMs: clickMs,
    nowMs: clickMs + 1_500,
  });
  assert.equal(guarded.appliedServerList, false);
  assert.equal(guarded.orders.find((o) => o.id === 'ord_a')?.isPaid, true);

  // 2. Partial split-container response returning only orderB MUST NOT drop orderA unless deletedOrderIds contains ord_a
  const splitContainer = reconcileMasterOrdersFromServer({
    currentOrders: [orderA],
    incomingOrders: [orderB],
    incomingOrdersUpdatedAt: clickMs + 20_000,
    lastSyncedUpdatedAt: clickMs,
    hasPersistedOrdersMutation: true,
    effectiveClearEpochMs: 0,
    deletedOrderIds: new Set(),
    serverDeletedOrderIds: [],
    lastLocalOrdersWriteMs: 0,
    nowMs: clickMs + 25_000,
  });
  assert.equal(splitContainer.appliedServerList, true);
  assert.deepEqual(
    splitContainer.orders.map((o) => o.id).sort(),
    ['ord_a', 'ord_b']
  );

  // 3. Explicit serverDeletedOrderIds removes deleted item permanently while retaining remaining orders
  const withDeleted = reconcileMasterOrdersFromServer({
    currentOrders: [orderA, orderB],
    incomingOrders: [orderB],
    incomingOrdersUpdatedAt: clickMs + 30_000,
    lastSyncedUpdatedAt: clickMs + 20_000,
    hasPersistedOrdersMutation: true,
    effectiveClearEpochMs: 0,
    deletedOrderIds: new Set(),
    serverDeletedOrderIds: ['ord_a'],
    lastLocalOrdersWriteMs: 0,
    nowMs: clickMs + 35_000,
  });
  assert.deepEqual(
    withDeleted.orders.map((o) => o.id),
    ['ord_b']
  );

  // 4. Student reconciliation also retains existing non-deleted items across partial server polls
  const studentReconciled = reconcileStudentOrdersFromServer({
    currentOrders: [orderA],
    incomingOrders: [orderB],
    effectiveClearEpochMs: 0,
    deletedOrderIds: new Set(),
    serverDeletedOrderIds: [],
    lastLocalWriteMs: 0,
    nowMs: clickMs + 40_000,
  });
  assert.deepEqual(
    studentReconciled.map((o) => o.id).sort(),
    ['ord_a', 'ord_b']
  );
});

test('ordersHandler supports atomic batch submission, supervisor-edit, delete-batch, settle-roommate with change, and variable vodafone-cash config', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { setupInitialSupervisorPasscode, signStudentSessionToken } = await import(
    '../server/supervisorAuth.ts'
  );
  const { handleGetOrdersRequest, handleOrderActionRequest } = await import('../server/ordersHandler.ts');

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-atomic-test-'));
  t.after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  const envSecret = 'atomic_test_secret_at_least_32_chars_long';
  const setup = setupInitialSupervisorPasscode('DormMaster#2026', {
    runtimeDir,
    envPasscode: '',
    envSecret,
  });
  assert.equal(setup.ok, true);
  const supervisorAuthHeaders = { authorization: `Bearer ${setup.token}` };
  const opts = { runtimeDir, envPasscode: '', envSecret };

  const studentVfToken = signStudentSessionToken({
    email: 'vf@student.test',
    name: 'يامن',
    room: '404',
    deviceId: 'dev_vf_student',
    runtimeDir,
    envPasscode: '',
    envSecret,
  }).token;
  const studentBatchToken = signStudentSessionToken({
    email: 'omar@student.test',
    name: 'عمر خالد',
    room: '405',
    deviceId: 'dev_batch_1',
    runtimeDir,
    envPasscode: '',
    envSecret,
  }).token;
  const studentBatchHeaders = { authorization: `Bearer ${studentBatchToken}` };

  // 1. Supervisor sets variable Vodafone Cash number and account holder name
  const vfTs = Date.now() + 2_000;
  const setVf = handleOrderActionRequest({
    action: 'vodafone-cash',
    body: { number: '٠١٠٩٨٧٦٥٤٣٢', name: 'يامن الريس', updatedAtMs: vfTs },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(setVf.status, 200);
  assert.equal(setVf.body.vodafoneCashNumber, '01098765432');
  assert.equal(setVf.body.vodafoneCashName, 'يامن الريس');

  // Stale older update is rejected
  const staleVf = handleOrderActionRequest({
    action: 'vodafone-cash',
    body: { number: '01000000000', name: 'قديم', updatedAtMs: vfTs - 1_000 },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(staleVf.status, 200);
  assert.equal(staleVf.body.vodafoneCashNumber, '01098765432');

  // Unauthenticated Student GET omits Vodafone Cash PII & returns empty orders
  const unauthStudentCheck = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_vf_student' },
    options: opts,
  });
  assert.equal(unauthStudentCheck.status, 200);
  assert.equal(unauthStudentCheck.body.vodafoneCashNumber, undefined);
  assert.equal(unauthStudentCheck.body.vodafoneCashName, undefined);
  assert.equal(unauthStudentCheck.body.deletedOrderIds, undefined);
  assert.deepEqual(unauthStudentCheck.body.orders, []);

  // Authenticated Student GET exposes the variable Vodafone Cash number & name
  const studentCheck = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_vf_student' },
    headers: { authorization: `Bearer ${studentVfToken}` },
    options: opts,
  });
  assert.equal(studentCheck.status, 200);
  assert.equal(studentCheck.body.vodafoneCashNumber, '01098765432');
  assert.equal(studentCheck.body.vodafoneCashName, 'يامن الريس');

  // 2. Atomic batch submit inserts multiple orders together with wallet payment method
  const batchRes = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_batch_1',
      paymentMethod: 'wallet',
      cashPaidAmount: 0,
      orders: [
        {
          id: 'ord_batch_1',
          deviceId: 'dev_batch_1',
          roommateName: 'عمر خالد',
          roomNumber: '405',
          itemName: 'شيبسي عائلي',
          quantity: 1,
          unitPrice: 15,
          paymentMethod: 'wallet',
          cashPaidAmount: 0,
        },
        {
          id: 'ord_batch_2',
          deviceId: 'dev_batch_1',
          roommateName: 'عمر خالد',
          roomNumber: '405',
          itemName: 'بيبسي كانز',
          quantity: 2,
          unitPrice: 15,
          paymentMethod: 'wallet',
          cashPaidAmount: 0,
        },
      ],
    },
    headers: studentBatchHeaders,
    options: opts,
  });
  assert.equal(batchRes.status, 200);
  assert.equal((batchRes.body.orders as RoommateOrderItem[]).length, 2);

  // 3. Settle roommate mark_paid with isChangeReturned=false (e.g. cold/split container with snapshot fallback)
  const settlePaid = handleOrderActionRequest({
    action: 'settle-roommate',
    body: {
      orderIds: ['ord_batch_1', 'ord_batch_2'],
      mode: 'mark_paid',
      isChangeReturned: false,
      orderSnapshots: [
        {
          id: 'ord_batch_1',
          deviceId: 'dev_batch_1',
          roommateName: 'عمر خالد',
          roomNumber: 'غرفة 405',
          itemName: 'شيبسي عائلي',
          quantity: 1,
          unitPrice: 15,
          paymentMethod: 'wallet',
          cashPaidAmount: 0,
          isPaid: false,
        },
      ],
    },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(settlePaid.status, 200);
  const masterAfterPay = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  const paidOrders = masterAfterPay.body.orders as RoommateOrderItem[];
  assert.equal(paidOrders.every((o) => o.isPaid === true), true);

  // 4. Atomic supervisor-edit updates one, adds one, deletes one, and records deletedOrderIds
  const supEdit = handleOrderActionRequest({
    action: 'supervisor-edit',
    body: {
      deletedOrderIds: ['ord_batch_2'],
      updatedOrders: [
        {
          id: 'ord_batch_1',
          itemName: 'شيبسي كبير',
          quantity: 2,
          unitPrice: 20,
          roommateName: 'عمر خالد',
          roomNumber: '405',
          paymentMethod: 'cash',
          isPaid: true,
          cashPaidAmount: 50,
          isChangeReturned: false,
        },
      ],
      addedOrders: [
        {
          id: 'ord_batch_3',
          deviceId: 'dev_batch_1',
          roommateName: 'عمر خالد',
          roomNumber: '405',
          itemName: 'تومية وسط',
          quantity: 1,
          unitPrice: 5,
          paymentMethod: 'cash',
          isPaid: true,
          cashPaidAmount: 0,
        },
      ],
    },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(supEdit.status, 200);
  assert.equal((supEdit.body.deletedOrderIds as string[]).includes('ord_batch_2'), true);

  const afterSupEdit = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  const afterEditList = afterSupEdit.body.orders as RoommateOrderItem[];
  assert.deepEqual(
    afterEditList.map((o) => o.id).sort(),
    ['ord_batch_1', 'ord_batch_3']
  );

  // 5. Atomic delete-batch removes remaining items cleanly
  const delBatch = handleOrderActionRequest({
    action: 'delete-batch',
    body: { orderIds: ['ord_batch_1', 'ord_batch_3'] },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal(delBatch.status, 200);
  const afterDel = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: supervisorAuthHeaders,
    options: opts,
  });
  assert.equal((afterDel.body.orders as RoommateOrderItem[]).length, 0);
});

test('batch allows mixed existing non-Syrian + new Syrian items, anchors timestamps past skewed clear epochs, and derives deterministic session keys', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const {
    verifySupervisorPasscodeLogin,
    verifySupervisorSessionToken,
    signStudentSessionToken,
  } = await import('../server/supervisorAuth.ts');
  const {
    handleGetOrdersRequest,
    handleOrderActionRequest,
  } = await import('../server/ordersHandler.ts');

  const runtimeDirA = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-regression-a-'));
  const runtimeDirB = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-regression-b-'));
  t.after(() => {
    fs.rmSync(runtimeDirA, { recursive: true, force: true });
    fs.rmSync(runtimeDirB, { recursive: true, force: true });
  });

  // 1. Without SESSION_SECRET, two containers sharing SUPERVISOR_PASSCODE verify each other's tokens
  const sharedPass = 'DormMaster#2026';
  const loginOnA = verifySupervisorPasscodeLogin(sharedPass, '10.0.0.10', {
    runtimeDir: runtimeDirA,
    envPasscode: sharedPass,
    envSecret: '',
  });
  assert.equal(loginOnA.ok, true);
  assert.ok(loginOnA.token);

  const verifiedOnB = verifySupervisorSessionToken(loginOnA.token, {
    runtimeDir: runtimeDirB,
    envPasscode: sharedPass,
    envSecret: '',
  });
  assert.equal(verifiedOnB.valid, true);

  const authHeaders = { authorization: `Bearer ${loginOnA.token}` };
  const opts = { runtimeDir: runtimeDirA, envPasscode: sharedPass, envSecret: '' };

  // 2. prepareOrdersForSupervisorSubmission refreshes stale pre-clear draft createdAt to submission nowIso
  const staleIso = '2020-01-01T00:00:00.000Z';
  const freshSubmitIso = '2026-12-17T12:00:00.000Z';
  const prep = prepareOrdersForSupervisorSubmission({
    sentOrders: [],
    draftOrders: [
      createMockOrder({
        id: 'ord_stale_draft',
        itemName: 'شيبسي',
        createdAt: staleIso,
        updatedAt: staleIso,
      }),
    ],
    paymentMethod: 'cash',
    totalPreparedCash: 20,
    activeDeliveryFee: 5,
    nowIso: freshSubmitIso,
  });
  assert.equal(prep.mergedAllSentOrders[0].createdAt, freshSubmitIso);

  const studentMixHeaders = {
    authorization: `Bearer ${
      signStudentSessionToken({
        email: 'youssef@student.test',
        name: 'يوسف سامي',
        room: '404',
        deviceId: 'dev_mix_1',
        runtimeDir: runtimeDirA,
        envPasscode: sharedPass,
        envSecret: '',
      }).token
    }`,
  };
  const studentAfterClearHeaders = {
    authorization: `Bearer ${
      signStudentSessionToken({
        email: 'karim@student.test',
        name: 'كريم طارق',
        room: '405',
        deviceId: 'dev_after_clear',
        runtimeDir: runtimeDirA,
        envPasscode: sharedPass,
        envSecret: '',
      }).token
    }`,
  };

  // 3. Student submits normal item BEFORE Syrian menu is enabled
  const firstBatch = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_mix_1',
      paymentMethod: 'cash',
      totalCashPaidAmount: 15,
      orders: [
        {
          id: 'ord_legacy_1',
          deviceId: 'dev_mix_1',
          roommateName: 'يوسف سامي',
          roomNumber: '404',
          itemName: 'شيبسي عائلي',
          quantity: 1,
          unitPrice: 15,
        },
      ],
    },
    headers: studentMixHeaders,
    options: opts,
  });
  assert.equal(firstBatch.status, 200);

  // Supervisor toggles Syrian menu ON
  const syrToggle = handleOrderActionRequest({
    action: 'syrian-menu',
    body: { enabled: true },
    headers: authHeaders,
    options: opts,
  });
  assert.equal(syrToggle.status, 200);

  // Student submits combined batch (existing legacy item + new Syrian sandwich) -> MUST succeed (200)
  const mixedBatch = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_mix_1',
      paymentMethod: 'cash',
      totalCashPaidAmount: 50,
      orders: [
        {
          id: 'ord_legacy_1',
          deviceId: 'dev_mix_1',
          roommateName: 'يوسف سامي',
          roomNumber: '404',
          itemName: 'شيبسي عائلي',
          quantity: 1,
          unitPrice: 15,
        },
        {
          id: 'ord_new_syrian_1',
          deviceId: 'dev_mix_1',
          roommateName: 'يوسف سامي',
          roomNumber: '404',
          itemName: 'بطاطس كبير (حار)',
          quantity: 1,
          unitPrice: 35,
        },
      ],
    },
    headers: studentMixHeaders,
    options: opts,
  });
  assert.equal(mixedBatch.status, 200);

  // New invalid non-Syrian item while Syrian menu is ON MUST still fail (400)
  const invalidNewBatch = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_mix_1',
      paymentMethod: 'cash',
      totalCashPaidAmount: 20,
      orders: [
        {
          id: 'ord_bad_non_syr',
          deviceId: 'dev_mix_1',
          roommateName: 'يوسف سامي',
          roomNumber: '404',
          itemName: 'مولتو شوكولاتة',
          quantity: 1,
          unitPrice: 10,
        },
      ],
    },
    headers: studentMixHeaders,
    options: opts,
  });
  assert.equal(invalidNewBatch.status, 400);

  // 4. Skewed future client clearedAtMs (+1 hour ahead) is clamped to server time so next order survives
  const skewedClear = handleOrderActionRequest({
    action: 'clear',
    body: { clearedAtMs: Date.now() + 3_600_000 },
    headers: authHeaders,
    options: opts,
  });
  assert.equal(skewedClear.status, 200);
  const clampedEpoch = Number(skewedClear.body.lastClearedAtMs);
  assert.equal(clampedEpoch < Date.now() + 10_000, true);

  // Student submits a draft whose client createdAt is older than clear epoch -> server anchors it > lastClearedAtMs
  const postClearBatch = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_after_clear',
      paymentMethod: 'cash',
      totalCashPaidAmount: 35,
      orders: [
        {
          id: 'ord_survives_clear',
          deviceId: 'dev_after_clear',
          roommateName: 'كريم طارق',
          roomNumber: '405',
          itemName: 'بطاطس كبير (عادي)',
          quantity: 1,
          unitPrice: 35,
          createdAt: staleIso,
        },
      ],
    },
    headers: studentAfterClearHeaders,
    options: opts,
  });
  assert.equal(postClearBatch.status, 200);

  const masterCheck = handleGetOrdersRequest({
    query: { mode: 'master' },
    headers: authHeaders,
    options: opts,
  });
  assert.equal(masterCheck.status, 200);
  const masterOrders = masterCheck.body.orders as RoommateOrderItem[];
  const surviving = masterOrders.find((o) => o.id === 'ord_survives_clear');
  assert.ok(surviving);
  assert.equal(filterOrdersAfterClearEpoch(masterOrders, clampedEpoch).length, 1);
});

test('clampClearEpochMs and resolveEffectiveClearEpoch prevent stale or skewed browser epochs from hiding real orders', () => {
  const now = 1_800_000_000_000;
  // Future skewed localStorage timestamp (+1h) is clamped to now + 5s
  assert.equal(clampClearEpochMs(now + 3_600_000, now), now + 5000);
  assert.equal(clampClearEpochMs(0, now), 0);
  assert.equal(clampClearEpochMs(-123, now), 0);

  // Server has active orders on a fresh container (serverEpochMs = 0) while browser cached an old clear epoch -> trust server (0)
  assert.equal(
    resolveEffectiveClearEpoch({
      localEpochMs: now - 10_000,
      serverEpochMs: 0,
      serverHasActiveOrders: true,
      nowMs: now,
    }),
    0
  );

  // Browser clock skewed into future -> immediately trust server epoch
  assert.equal(
    resolveEffectiveClearEpoch({
      localEpochMs: now + 600_000,
      serverEpochMs: now - 5_000,
      serverHasActiveOrders: false,
      nowMs: now,
    }),
    now - 5_000
  );

  // Server legitimately cleared more recently than browser -> advance to server epoch
  assert.equal(
    resolveEffectiveClearEpoch({
      localEpochMs: now - 60_000,
      serverEpochMs: now - 5_000,
      serverHasActiveOrders: false,
      nowMs: now,
    }),
    now - 5_000
  );
});

test('security hardening: unauthenticated writes return 401, student cannot spoof another deviceId, and OTP is generated/hashed/verified strictly on the server', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { signStudentSessionToken, verifyStudentSessionToken } = await import(
    '../server/supervisorAuth.ts'
  );
  const {
    handleGetOrdersRequest,
    handleCreateOrderRequest,
    handlePatchOrderRequest,
    handleDeleteOrderRequest,
    handleOrderActionRequest,
  } = await import('../server/ordersHandler.ts');
  const { handleSendOtpRequest, handleVerifyOtpRequest } = await import('../server/otpService.ts');
  const { loadOtpStoreMap } = await import('../server/ordersStore.ts');

  const runtimeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sakan-security-test-'));
  t.after(() => {
    fs.rmSync(runtimeDir, { recursive: true, force: true });
  });

  const envSecret = 'security_test_secret_at_least_32_chars_long';
  const opts = { runtimeDir, envPasscode: 'DormMaster#2026', envSecret };

  // 1. All unauthenticated student mutations must return 401
  assert.equal(
    handleOrderActionRequest({
      action: 'batch',
      body: { deviceId: 'dev_anon', orders: [] },
      options: opts,
    }).status,
    401
  );
  assert.equal(
    handleOrderActionRequest({
      action: 'student-payment',
      body: { deviceId: 'dev_anon', paymentMethod: 'cash', totalCashPaidAmount: 10 },
      options: opts,
    }).status,
    401
  );
  assert.equal(
    handleCreateOrderRequest({
      body: { deviceId: 'dev_anon', roommateName: 'مجهول', roomNumber: '404', itemName: 'شيبسي', quantity: 1, unitPrice: 10 },
      options: opts,
    }).status,
    401
  );
  assert.equal(
    handlePatchOrderRequest({
      id: 'ord_missing',
      body: { deviceId: 'dev_anon', quantity: 2 },
      options: opts,
    }).status,
    401
  );
  assert.equal(
    handleDeleteOrderRequest({
      id: 'ord_missing',
      query: { deviceId: 'dev_anon' },
      options: opts,
    }).status,
    401
  );

  // 2. Server-side OTP generation ignores client-supplied code/expiresAt, stores only codeHash, and issues a signed student token
  let generatedCode = '';
  const sendRes = await handleSendOtpRequest({
    body: {
      email: 'student.sec@example.com',
      name: 'طالب أمان',
      room: '404',
      code: '111111', // attacker-supplied code must be ignored
      expiresAt: Date.now() + 999_999_999,
    },
    runtimeDir,
    skipEmailDispatch: true,
    onGeneratedForTest: (c) => {
      generatedCode = c;
    },
  });
  assert.equal(sendRes.status, 200);
  assert.match(generatedCode, /^\d{6}$/);
  assert.notEqual(generatedCode, '111111');
  assert.equal(sendRes.body.code, undefined);
  assert.equal(sendRes.body.passcode, undefined);

  const otpRecord = loadOtpStoreMap(runtimeDir)['student.sec@example.com'];
  assert.ok(otpRecord);
  assert.equal(otpRecord.code, undefined);
  assert.equal(typeof otpRecord.codeHash, 'string');
  assert.equal(otpRecord.codeHash?.length, 64);

  // Attacker-supplied code fails verification
  const wrongVerify = await handleVerifyOtpRequest({
    body: { email: 'student.sec@example.com', code: '111111', deviceId: 'dev_student_a' },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(wrongVerify.status, 400);

  // Real generated code succeeds and issues signed Student Bearer token
  const okVerify = await handleVerifyOtpRequest({
    body: { email: 'student.sec@example.com', code: generatedCode, deviceId: 'dev_student_a' },
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  });
  assert.equal(okVerify.status, 200);
  assert.equal(okVerify.body.verified, true);
  assert.equal(typeof okVerify.body.token, 'string');
  const verifiedPayload = verifyStudentSessionToken(String(okVerify.body.token), opts);
  assert.equal(verifiedPayload.valid, true);
  assert.equal(verifiedPayload.payload?.deviceId, 'dev_student_a');

  // 3. Student A cannot read or overwrite Student B's orders by spoofing deviceId
  const tokenB = signStudentSessionToken({
    email: 'student.b@example.com',
    name: 'طالب ب',
    room: '405',
    deviceId: 'dev_student_b',
    runtimeDir,
    envSecret,
    envPasscode: 'DormMaster#2026',
  }).token;
  const studentBHeaders = { authorization: `Bearer ${tokenB}` };
  const studentAHeaders = { authorization: `Bearer ${String(okVerify.body.token)}` };

  const bOrder = handleOrderActionRequest({
    action: 'batch',
    body: {
      deviceId: 'dev_student_b',
      paymentMethod: 'cash',
      totalCashPaidAmount: 15,
      orders: [
        {
          id: 'ord_secret_b',
          deviceId: 'dev_student_b',
          roommateName: 'طالب ب',
          roomNumber: '405',
          itemName: 'شيبسي عائلي',
          quantity: 1,
          unitPrice: 15,
        },
      ],
    },
    headers: studentBHeaders,
    options: opts,
  });
  assert.equal(bOrder.status, 200);

  const spoofedGet = handleGetOrdersRequest({
    query: { mode: 'student', deviceId: 'dev_student_b' },
    headers: studentAHeaders,
    options: opts,
  });
  assert.equal(spoofedGet.status, 200);
  assert.deepEqual(spoofedGet.body.orders, []);

  const spoofedDelete = handleDeleteOrderRequest({
    id: 'ord_secret_b',
    query: { deviceId: 'dev_student_b' },
    headers: studentAHeaders,
    options: opts,
  });
  assert.equal(spoofedDelete.status, 403);
});




