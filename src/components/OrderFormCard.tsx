import React, { useState, useEffect } from 'react';
import {
  SYRIAN_SANDWICHES_MENU,
  SYRIAN_SPICE_CHOICES,
  type DormRoom,
  type OrderCategory,
  type PaymentMethod,
  type RoommateOrderItem,
  type SyrianMenuOption,
  type SyrianSpiceChoice,
} from '../types/orders';
import {
  validateOrderItemInput,
  findSyrianMenuItem,
  formatSyrianItemWithSpice,
  parseSyrianSpiceItemName,
} from '../utils/orderAggregator';
import {
  isReservedPlaceholderName,
  normalizeDormRoomInput,
  toEnglishDigits,
} from '../utils/emailOtpService';

export const SAVED_STUDENT_NAME_KEY = 'sakan_saved_student_name_v10';
export const SAVED_STUDENT_ROOM_KEY = 'sakan_saved_student_room_v10';
export const SAVED_STUDENT_EMAIL_KEY = 'sakan_saved_student_email_v10';

interface OrderFormCardProps {
  formRef?: React.RefObject<HTMLFormElement | null>;
  nameInputRef?: React.RefObject<HTMLInputElement | null>;
  isOrdersLocked?: boolean;
  isDeliveryEnabled?: boolean;
  deliveryFee?: number;
  isSyrianMenuEnabled?: boolean;
  savedStudentName?: string;
  savedStudentRoom?: DormRoom | '';
  savedStudentEmail?: string;
  ordersCount?: number;
  draftOrdersCount?: number;
  studentOrders?: RoommateOrderItem[];
  deleteSignal?: number;
  onEditStudentProfile?: () => void;
  onJumpToSubmit?: () => void;
  onDecrementSyrianItem?: (itemName: string) => Promise<void> | void;
  onAddOrder: (orderData: {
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
  }) => Promise<void> | void;
}

export const OrderFormCard: React.FC<OrderFormCardProps> = ({
  formRef,
  nameInputRef,
  isOrdersLocked = false,
  isDeliveryEnabled = false,
  deliveryFee = 0,
  isSyrianMenuEnabled = false,
  savedStudentName,
  savedStudentRoom,
  ordersCount = 0,
  draftOrdersCount = 0,
  studentOrders = [],
  deleteSignal = 0,
  onJumpToSubmit,
  onDecrementSyrianItem,
  onAddOrder,
}) => {
  const [roommateName, setRoommateName] = useState<string>(() => {
    if (savedStudentName && !isReservedPlaceholderName(savedStudentName)) {
      return savedStudentName;
    }
    try {
      const stored = localStorage.getItem(SAVED_STUDENT_NAME_KEY) || '';
      return isReservedPlaceholderName(stored) ? '' : stored;
    } catch {
      return '';
    }
  });

  const [roomNumber, setRoomNumber] = useState<string>(() => {
    const normalizedProp = savedStudentRoom ? normalizeDormRoomInput(savedStudentRoom) : '';
    if (normalizedProp) {
      return normalizedProp;
    }
    try {
      const stored = localStorage.getItem(SAVED_STUDENT_ROOM_KEY) || '';
      return normalizeDormRoomInput(stored) || '';
    } catch {
      return '';
    }
  });

  const [, setIsEditingProfileInline] = useState<boolean>(false);
  const [inputNonce, setInputNonce] = useState<number>(() => Date.now());

  const [itemName, setItemName] = useState<string>('');
  const [quantity, setQuantity] = useState<number>(1);
  const [unitPrice, setUnitPrice] = useState<string>('15');
  const [selectedSpiceByOptId, setSelectedSpiceByOptId] = useState<
    Record<string, SyrianSpiceChoice>
  >({});

  const [validationError, setValidationError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Clear success message immediately if an order is deleted or if no orders remain
  useEffect(() => {
    if (deleteSignal > 0) {
      setSuccessMessage(null);
    }
  }, [deleteSignal]);

  useEffect(() => {
    if (ordersCount === 0) {
      setSuccessMessage(null);
    }
  }, [ordersCount]);

  useEffect(() => {
    if (savedStudentName !== undefined && savedStudentName !== roommateName) {
      setRoommateName(savedStudentName);
    }
  }, [savedStudentName]);

  useEffect(() => {
    if (savedStudentRoom !== undefined && savedStudentRoom !== roomNumber) {
      setRoomNumber(savedStudentRoom);
    }
  }, [savedStudentRoom]);

  // When Supervisor enables Syrian Sandwiches menu, ensure selected item is from the Syrian menu
  useEffect(() => {
    if (isSyrianMenuEnabled) {
      const existingMatch = findSyrianMenuItem(itemName);
      if (existingMatch) {
        setItemName(existingMatch.itemName);
        setUnitPrice(String(existingMatch.unitPrice));
      } else {
        const defaultOption = SYRIAN_SANDWICHES_MENU[0];
        setItemName(defaultOption.itemName);
        setUnitPrice(String(defaultOption.unitPrice));
      }
      setValidationError(null);
    }
  }, [isSyrianMenuEnabled]);

  useEffect(() => {
    try {
      const trimmed = roommateName.trim();
      if (trimmed && !isReservedPlaceholderName(trimmed)) {
        localStorage.setItem(SAVED_STUDENT_NAME_KEY, trimmed);
      }
    } catch {
      // ignore
    }
  }, [roommateName]);

  useEffect(() => {
    try {
      const normalized = normalizeDormRoomInput(roomNumber);
      if (normalized) {
        localStorage.setItem(SAVED_STUDENT_ROOM_KEY, normalized);
      }
    } catch {
      // ignore
    }
  }, [roomNumber]);

  const normalizedActiveRoom = normalizeDormRoomInput(roomNumber);
  const hasSavedProfile = Boolean(
    roommateName.trim() && !isReservedPlaceholderName(roommateName) && normalizedActiveRoom
  );

  const numericUnitPrice = Number(unitPrice) > 0 ? Number(unitPrice) : 0;
  const lineTotal = Math.round(quantity * numericUnitPrice * 100) / 100;
  const activeDeliveryAmount =
    isDeliveryEnabled && deliveryFee > 0 ? Math.round(deliveryFee * 100) / 100 : 0;

  const getSelectedSpiceForOption = (opt: SyrianMenuOption): SyrianSpiceChoice =>
    selectedSpiceByOptId[opt.id] || 'عادي';

  const getEffectiveSyrianItemName = (opt: SyrianMenuOption): string =>
    opt.section === 'sandwiches'
      ? formatSyrianItemWithSpice(opt.itemName, getSelectedSpiceForOption(opt))
      : opt.itemName;

  const handleIncrementSyrianOption = async (opt: SyrianMenuOption) => {
    setValidationError(null);
    setSuccessMessage(null);

    if (isOrdersLocked) {
      setValidationError('الطلبات مقفولة حالياً من المشرف — لا يمكن إضافة طلبات جديدة.');
      return;
    }

    const effectiveItemName = getEffectiveSyrianItemName(opt);
    const validation = validateOrderItemInput(
      {
        roommateName,
        roomNumber,
        itemName: effectiveItemName,
        category: 'meals',
        quantity: 1,
        unitPrice: opt.unitPrice,
        paymentMethod: 'cash',
        cashPaidAmount: opt.unitPrice,
        notes: '',
      },
      { isSyrianMenuEnabled: true }
    );

    if (!validation.valid || !validation.sanitized) {
      setValidationError(validation.error || 'يرجى التأكد من كتابة الاسم ورقم الغرفة أولاً.');
      return;
    }

    setItemName(validation.sanitized.itemName);
    setUnitPrice(String(opt.unitPrice));
    await onAddOrder(validation.sanitized);
  };

  const handleDecrementSyrianOption = async (opt: SyrianMenuOption) => {
    setValidationError(null);
    setSuccessMessage(null);
    if (isOrdersLocked) {
      setValidationError('الطلبات مقفولة حالياً من المشرف — لا يمكن تعديل الطلبات.');
      return;
    }
    if (onDecrementSyrianItem) {
      let targetName = getEffectiveSyrianItemName(opt);
      if (opt.section === 'sandwiches') {
        const activeSpice = getSelectedSpiceForOption(opt);
        const hasExact = studentOrders.some((o) => o.itemName === targetName);
        if (
          !hasExact &&
          activeSpice === 'عادي' &&
          studentOrders.some((o) => o.itemName === opt.itemName)
        ) {
          targetName = opt.itemName;
        }
      }
      await onDecrementSyrianItem(targetName);
    }
  };

  const handleQuantityChange = (newQty: number) => {
    const clamped = Math.max(1, Math.min(100, newQty));
    setQuantity(clamped);
  };

  const handleUnitPriceChange = (val: string) => {
    if (isSyrianMenuEnabled) return;
    const eng = toEnglishDigits(val).replace(/[^0-9.]/g, '');
    setUnitPrice(eng);
  };

  const executeOrderSubmit = async (): Promise<boolean> => {
    setValidationError(null);
    setSuccessMessage(null);

    if (isOrdersLocked) {
      setValidationError('الطلبات مقفولة حالياً من المشرف — لا يمكن إضافة طلبات جديدة.');
      return false;
    }

    const validation = validateOrderItemInput(
      {
        roommateName,
        roomNumber,
        itemName,
        category: 'snacks',
        quantity,
        unitPrice,
        paymentMethod: 'cash',
        cashPaidAmount: lineTotal,
        notes: '',
      },
      { isSyrianMenuEnabled }
    );

    if (!validation.valid || !validation.sanitized) {
      setValidationError(validation.error || 'بيانات الطلب غير مكتملة.');
      return false;
    }

    if (!isSyrianMenuEnabled) {
      setItemName('');
    }
    setInputNonce(Date.now());
    await onAddOrder(validation.sanitized);

    const addedSummary = `${validation.sanitized.quantity} × ${validation.sanitized.itemName}`;
    setSuccessMessage(
      `تمت إضافة (${addedSummary}) لقائمتك — لسه متبعتش للمشرف، لما تخلص اضغط على زر «إرسال الطلب للمشرف» تحت علشان يوصله ويتحفظ.`
    );
    setQuantity(1);
    setIsEditingProfileInline(false);
    return true;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await executeOrderSubmit();
  };

  return (
    <div id="order-form" className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6">
      <div className="pb-4 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-bold text-slate-900">نسخة الطلاب — سجل طلباتك</h1>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {isSyrianMenuEnabled && (
            <span className="px-2.5 py-1 rounded-xl bg-emerald-600 text-white border border-emerald-500 text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs">
              <span className="w-2 h-2 rounded-full bg-white" />
              <span>🌯 سندوتشات سوري</span>
            </span>
          )}
          <span
            className={`px-2.5 py-1 rounded-xl text-xs font-bold font-mono tabular-nums inline-flex items-center gap-1.5 border transition-colors ${
              activeDeliveryAmount > 0
                ? 'bg-emerald-600 text-white border-emerald-500 shadow-xs'
                : 'bg-slate-100 text-slate-400 border-slate-200'
            }`}
          >
            <span
              className={`w-2 h-2 rounded-full ${
                activeDeliveryAmount > 0 ? 'bg-white' : 'bg-slate-400'
              }`}
            />
            <span>
              {activeDeliveryAmount > 0 ? `🛵 الدليفري ${activeDeliveryAmount} ج.م` : '🛵 الدليفري'}
            </span>
          </span>
          {isOrdersLocked && (
            <span className="px-2.5 py-1 rounded-xl bg-rose-600 text-white border border-rose-500 text-xs font-bold inline-flex items-center gap-1.5">
              <span className="w-2 h-2 rounded-full bg-rose-200" />
              <span>مقفول</span>
            </span>
          )}
        </div>
      </div>

      {isOrdersLocked && (
        <div
          role="alert"
          className="mt-4 p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs sm:text-sm font-bold text-rose-800"
        >
          تم قفل الطلبات من المشرف — انتهى وقت إضافة طلبات جديدة لهذا الأوردر.
        </div>
      )}

      <form ref={formRef} onSubmit={handleSubmit} autoComplete="off" className="mt-4 space-y-4" noValidate>
        {!hasSavedProfile && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="sm:col-span-2">
              <label htmlFor="roommate-name-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                اسمك <span className="text-rose-600">*</span>
              </label>
              <input
                ref={nameInputRef}
                id="roommate-name-input"
                type="text"
                lang="ar"
                dir="rtl"
                required
                disabled={isOrdersLocked}
                placeholder="الاسم ثنائي"
                value={roommateName}
                onChange={(e) => {
                  const rawVal = toEnglishDigits(e.target.value);
                  if (/[a-zA-Z0-9]/.test(rawVal)) {
                    setRoommateName(rawVal.replace(/[a-zA-Z0-9]/g, ''));
                    setValidationError('يرجى كتابة الاسم باللغة العربية فقط.');
                    return;
                  }
                  setRoommateName(rawVal);
                  setValidationError(null);
                }}
                className="w-full h-11 px-3.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>

            <div>
              <label htmlFor="room-number-select" className="block text-xs font-semibold text-slate-700 mb-1.5">
                رقم الغرفة <span className="text-rose-600">*</span>
              </label>
              <input
                id="room-number-select"
                type="text"
                inputMode="numeric"
                dir="ltr"
                required
                disabled={isOrdersLocked}
                placeholder="رقم الغرفة"
                value={roomNumber}
                onChange={(e) => {
                  const engDigits = toEnglishDigits(e.target.value).replace(/[^0-9]/g, '');
                  setRoomNumber(engDigits);
                  setValidationError(null);
                }}
                className="w-full h-11 px-3.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-xl text-slate-900 font-semibold focus:outline-none focus:ring-2 focus:ring-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>
          </div>
        )}

        {/* Item Selection: Either Syrian Sandwiches Menu Stepper List ONLY or Normal Free Input */}
        {isSyrianMenuEnabled ? (
          <div id="syrian-sandwiches-menu-picker" className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
              <div>
                <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
                  سندوتشات سوري
                </h2>
                <p className="text-xs text-slate-500">
                  اضغط + لإضافة الصنف لطلباتك أو − لتقليل الكمية مباشرة
                </p>
              </div>
            </div>

            <div className="divide-y divide-slate-100">
              {SYRIAN_SANDWICHES_MENU.map((opt) => {
                const isSandwich = opt.section === 'sandwiches';
                const activeSpice = getSelectedSpiceForOption(opt);
                const spicyName = formatSyrianItemWithSpice(opt.itemName, 'حار');
                const spicyQty = isSandwich
                  ? studentOrders
                      .filter((o) => o.itemName === spicyName)
                      .reduce((sum, o) => sum + o.quantity, 0)
                  : 0;
                const regularQty = isSandwich
                  ? studentOrders
                      .filter((o) => {
                        const parsed = parseSyrianSpiceItemName(o.itemName);
                        return (
                          parsed.baseItemName === opt.itemName &&
                          (parsed.spiceChoice === 'عادي' || parsed.spiceChoice === null)
                        );
                      })
                      .reduce((sum, o) => sum + o.quantity, 0)
                  : 0;
                const currentQty = isSandwich
                  ? activeSpice === 'حار'
                    ? spicyQty
                    : regularQty
                  : studentOrders
                      .filter((o) => o.itemName === opt.itemName)
                      .reduce((sum, o) => sum + o.quantity, 0);
                const breakdownSummary = [
                  spicyQty > 0 ? `${spicyQty} حار` : '',
                  regularQty > 0 ? `${regularQty} عادي` : '',
                ]
                  .filter(Boolean)
                  .join(' • ');

                return (
                  <div
                    key={opt.id}
                    id={`syrian-opt-${opt.id}`}
                    className="py-3.5 flex items-center justify-between gap-2 sm:grid sm:grid-cols-[1fr_auto_1fr] sm:items-center sm:gap-4"
                  >
                    <div className="flex-1 min-w-0 sm:justify-self-start">
                      <div className="text-sm sm:text-base font-bold text-slate-900 leading-snug">
                        {opt.itemName}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs font-mono tabular-nums text-slate-500 mt-0.5">
                        <span>{opt.unitPrice} ج.م</span>
                        {isSandwich && breakdownSummary && (
                          <span className="text-[11px] font-sans font-bold text-amber-700">
                            ({breakdownSummary})
                          </span>
                        )}
                      </div>
                    </div>

                    {isSandwich ? (
                      <div
                        role="group"
                        aria-label={`اختيار حار أو عادي لـ ${opt.itemName}`}
                        className="flex items-center gap-1.5 shrink-0 sm:justify-self-center"
                      >
                        {SYRIAN_SPICE_CHOICES.map((spice) => {
                          const isSelected = activeSpice === spice;
                          const activeClass =
                            spice === 'حار'
                              ? 'bg-rose-600 text-white border-rose-500 ring-2 ring-rose-500/35 shadow-xs font-extrabold'
                              : 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-500/35 shadow-xs font-extrabold';
                          return (
                            <button
                              key={spice}
                              type="button"
                              id={`syrian-spice-${opt.id}-${spice === 'حار' ? 'spicy' : 'regular'}`}
                              aria-pressed={isSelected}
                              disabled={isOrdersLocked}
                              onClick={() => {
                                setSelectedSpiceByOptId((prev) => ({
                                  ...prev,
                                  [opt.id]: spice,
                                }));
                              }}
                              className={`min-w-[42px] sm:min-w-[54px] h-8 sm:h-9 px-2 sm:px-3 rounded-lg border text-xs sm:text-sm transition-all cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center ${
                                isSelected
                                  ? activeClass
                                  : 'bg-slate-100 text-slate-500 border-slate-300 hover:bg-slate-200 font-bold'
                              }`}
                            >
                              {spice}
                            </button>
                          );
                        })}
                      </div>
                    ) : (
                      <div className="hidden sm:block" aria-hidden="true" />
                    )}

                    <div dir="ltr" className="flex items-center gap-1.5 sm:gap-2.5 shrink-0 sm:justify-self-end">
                      <button
                        type="button"
                        aria-label={`تقليل كمية ${opt.itemName} ${isSandwich ? activeSpice : ''}`.trim()}
                        disabled={isOrdersLocked || currentQty <= 0}
                        onClick={() => handleDecrementSyrianOption(opt)}
                        className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl border border-amber-400/45 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center text-lg font-bold transition-colors cursor-pointer"
                      >
                        −
                      </button>

                      <span
                        className={`w-6 sm:w-7 text-center font-mono tabular-nums text-sm font-extrabold ${
                          currentQty > 0 ? 'text-amber-700' : 'text-slate-700'
                        }`}
                      >
                        {currentQty}
                      </span>

                      <button
                        type="button"
                        aria-label={`زيادة كمية ${opt.itemName} ${isSandwich ? activeSpice : ''}`.trim()}
                        disabled={isOrdersLocked}
                        onClick={() => handleIncrementSyrianOption(opt)}
                        className="w-9 h-9 sm:w-10 sm:h-10 rounded-xl border border-amber-400/45 bg-amber-50 text-amber-800 hover:bg-amber-100 disabled:opacity-35 disabled:cursor-not-allowed flex items-center justify-center text-lg font-bold transition-colors cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            {validationError && (
              <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800">
                {validationError}
              </div>
            )}

            {draftOrdersCount > 0 && !isOrdersLocked && (
              <div
                id="syrian-drafts-reminder"
                className="p-3 rounded-xl bg-amber-50 border border-amber-200 flex flex-wrap items-center justify-between gap-2"
              >
                <span className="text-xs font-bold text-amber-900">
                  ⏳ معاك {draftOrdersCount} صنف في القائمة لسه متبعتوش للمشرف
                </span>
                {onJumpToSubmit && (
                  <button
                    type="button"
                    onClick={onJumpToSubmit}
                    className="min-h-[34px] px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-extrabold transition-colors cursor-pointer"
                  >
                    اكمل واضغط إرسال للمشرف ↓
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          <>
            {/* Item Name (Direct Input Only — No Browser Autocomplete History) */}
            <div>
              <label
                htmlFor={`sakan-item-field-${inputNonce}`}
                className="block text-xs font-semibold text-slate-700 mb-1.5"
              >
                الطلب (اسم الصنف) <span className="text-rose-600">*</span>
              </label>
              <input
                id={`sakan-item-field-${inputNonce}`}
                name={`sakan_item_field_${inputNonce}`}
                type="text"
                lang="ar"
                dir="rtl"
                required
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="off"
                spellCheck={false}
                aria-autocomplete="none"
                data-form-type="other"
                data-lpignore="true"
                disabled={isOrdersLocked}
                placeholder="اسم الصنف"
                value={itemName}
                onChange={(e) => {
                  const rawVal = toEnglishDigits(e.target.value);
                  if (/[a-zA-Z]/.test(rawVal)) {
                    const stripped = rawVal.replace(/[a-zA-Z]/g, '');
                    setItemName(stripped);
                    setValidationError('يرجى كتابة الطلب باللغة العربية فقط (والأرقام بالإنجليزي).');
                    return;
                  }
                  setItemName(rawVal);
                  setValidationError(null);
                }}
                className="w-full h-11 px-3.5 text-sm bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 disabled:bg-slate-100 disabled:text-slate-400"
              />
            </div>

            {/* Quantity + Unit Price + Item Subtotal */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
              <div>
                <label htmlFor="item-quantity-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  الكمية
                </label>
                <div className="flex items-center h-11 border border-slate-300 rounded-xl overflow-hidden bg-white">
                  <button
                    type="button"
                    aria-label="زيادة الكمية"
                    disabled={isOrdersLocked}
                    onClick={() => handleQuantityChange(quantity + 1)}
                    className="min-w-[44px] h-full flex items-center justify-center text-base font-bold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-40"
                  >
                    +
                  </button>
                  <input
                    id="item-quantity-input"
                    type="text"
                    inputMode="numeric"
                    dir="ltr"
                    disabled={isOrdersLocked}
                    value={quantity}
                    onChange={(e) => {
                      const eng = toEnglishDigits(e.target.value).replace(/[^0-9]/g, '');
                      handleQuantityChange(Number(eng) || 1);
                    }}
                    className="w-full h-full text-center font-mono tabular-nums text-sm font-bold text-slate-900 focus:outline-none"
                  />
                  <button
                    type="button"
                    aria-label="تقليل الكمية"
                    disabled={isOrdersLocked}
                    onClick={() => handleQuantityChange(quantity - 1)}
                    className="min-w-[44px] h-full flex items-center justify-center text-base font-bold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-40"
                  >
                    −
                  </button>
                </div>
              </div>

              <div>
                <label htmlFor="unit-price-input" className="block text-xs font-semibold text-slate-700 mb-1.5">
                  السعر للواحدة (ج.م)
                </label>
                <input
                  id="unit-price-input"
                  type="text"
                  inputMode="decimal"
                  dir="ltr"
                  disabled={isOrdersLocked}
                  placeholder="15"
                  value={unitPrice}
                  onChange={(e) => handleUnitPriceChange(e.target.value)}
                  className="w-full h-11 px-3.5 text-sm font-mono tabular-nums bg-white border border-slate-300 rounded-xl focus:outline-none focus:ring-2 focus:ring-slate-900 disabled:bg-slate-100 disabled:text-slate-600"
                />
              </div>

              <div className="h-11 px-3.5 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-between">
                <span className="text-xs font-medium text-slate-600">سعر الصنف:</span>
                <span className="text-base font-bold font-mono tabular-nums text-slate-900">
                  {lineTotal} ج.م
                </span>
              </div>
            </div>

            {validationError && (
              <div role="alert" className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-800">
                {validationError}
              </div>
            )}

            {successMessage && (
              <div role="status" className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-emerald-800">
                {successMessage}
              </div>
            )}

            <div className="pt-1 flex justify-center">
              <button
                id="order-form-submit-btn"
                type="submit"
                disabled={isOrdersLocked}
                className="w-full h-12 rounded-xl bg-slate-900 hover:bg-slate-800 active:scale-[0.99] text-white font-bold text-sm sm:text-base flex items-center justify-center gap-2 transition-all shadow-md disabled:bg-slate-300 disabled:text-slate-500 disabled:cursor-not-allowed cursor-pointer"
              >
                {isOrdersLocked ? (
                  <span>الطلبات مقفولة حالياً من المشرف</span>
                ) : (
                  <span>إضافة لطلباتك ({lineTotal} ج.م)</span>
                )}
              </button>
            </div>
          </>
        )}
      </form>
    </div>
  );
};

