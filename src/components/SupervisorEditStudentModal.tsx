import React, { useState } from 'react';
import {
  DORM_ROOMS,
  SYRIAN_SANDWICHES_MENU,
  SYRIAN_SPICE_CHOICES,
  type PaymentMethod,
  type RoommateFinancialSummary,
  type SupervisorEditedItemDraft,
  type SupervisorStudentEditDraft,
} from '../types/orders';
import { toEnglishDigits } from '../utils/emailOtpService';
import {
  compareOrderItemsBySectionAndPrice,
  findSyrianMenuItem,
  formatSyrianItemWithSpice,
  parseSyrianSpiceItemName,
} from '../utils/orderAggregator';

interface SupervisorEditStudentModalProps {
  summary: RoommateFinancialSummary;
  isSyrianMenuEnabled?: boolean;
  onClose: () => void;
  onSave: (summary: RoommateFinancialSummary, draft: SupervisorStudentEditDraft) => Promise<void> | void;
}

export const SupervisorEditStudentModal: React.FC<SupervisorEditStudentModalProps> = ({
  summary,
  isSyrianMenuEnabled = false,
  onClose,
  onSave,
}) => {
  const [roommateName, setRoommateName] = useState<string>(summary.roommateName);
  const [roomNumber, setRoomNumber] = useState<string>(summary.roomNumber);
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>(
    summary.paymentMethod === 'cash' ? 'cash' : 'wallet'
  );
  const [isFullyPaid, setIsFullyPaid] = useState<boolean>(summary.isFullyPaid);
  const [cashPaidText, setCashPaidText] = useState<string>(
    summary.paymentMethod === 'cash' ? String(summary.cashPaidAmount) : ''
  );
  const [items, setItems] = useState<SupervisorEditedItemDraft[]>(() =>
    [...summary.items]
      .sort(compareOrderItemsBySectionAndPrice)
      .map((item) => ({
        id: item.id,
        itemName: item.itemName,
        quantity: item.quantity,
        unitPrice: item.unitPrice,
      }))
  );
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [isSaving, setIsSaving] = useState<boolean>(false);

  const itemsSubtotal = Math.round(
    items.reduce((sum, item) => {
      const q = Number.isFinite(item.quantity) && item.quantity > 0 ? item.quantity : 0;
      const p = Number.isFinite(item.unitPrice) && item.unitPrice > 0 ? item.unitPrice : 0;
      return sum + q * p;
    }, 0) * 100
  ) / 100;
  const totalRequired = Math.round((itemsSubtotal + summary.deliveryShare) * 100) / 100;
  const parsedCash = Number(toEnglishDigits(cashPaidText || '0'));
  const cleanCash =
    paymentMethod === 'cash' && Number.isFinite(parsedCash) && parsedCash >= 0
      ? Math.round(parsedCash * 100) / 100
      : 0;
  const calculatedChange =
    paymentMethod === 'cash'
      ? Math.max(0, Math.round((cleanCash - totalRequired) * 100) / 100)
      : 0;

  const handleUpdateItem = (
    idx: number,
    patch: Partial<SupervisorEditedItemDraft>
  ) => {
    setItems((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, ...patch } : item))
    );
    setErrorMsg('');
  };

  const handleRemoveItem = (idx: number) => {
    setItems((prev) => prev.filter((_, i) => i !== idx));
    setErrorMsg('');
  };

  const handleAddItem = () => {
    const defaultItem = SYRIAN_SANDWICHES_MENU[0];
    const defaultName = defaultItem
      ? defaultItem.section === 'sandwiches'
        ? formatSyrianItemWithSpice(defaultItem.itemName, 'عادي')
        : defaultItem.itemName
      : formatSyrianItemWithSpice('بطاطس وسط', 'عادي');
    setItems((prev) => [
      ...prev,
      {
        itemName: defaultName,
        quantity: 1,
        unitPrice: defaultItem ? defaultItem.unitPrice : 30,
      },
    ]);
    setErrorMsg('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const validItems = items.filter(
      (i) => i.itemName.trim().length > 0 && i.quantity >= 1 && i.unitPrice > 0
    );
    if (!roommateName.trim() || roommateName.trim().length < 2) {
      setErrorMsg('يرجى كتابة اسم الطالب بشكل صحيح.');
      return;
    }
    if (validItems.length === 0) {
      setErrorMsg('لازم يكون في صنف واحد على الأقل بكمية وسعر صحيحين.');
      return;
    }
    setIsSaving(true);
    setErrorMsg('');
    try {
      await onSave(summary, {
        roommateName: roommateName.trim(),
        roomNumber: roomNumber.trim() || summary.roomNumber,
        paymentMethod,
        isFullyPaid,
        cashPaidAmount: paymentMethod === 'cash' ? cleanCash : 0,
        items: validItems,
      });
      onClose();
    } catch {
      setErrorMsg('حدث خطأ أثناء حفظ التعديلات. حاول مرة أخرى.');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <div
      id="supervisor-edit-student-modal"
      role="dialog"
      aria-modal="true"
      aria-label={`تعديل طلبات وحساب ${summary.roommateName}`}
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-3 sm:p-4"
      onClick={onClose}
    >
      <form
        onSubmit={handleSubmit}
        className="w-full max-w-2xl max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 p-4 sm:p-6 space-y-4 shadow-2xl text-right"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
              ✏️ تعديل طلبات وحساب الطالب
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              عدّل الأصناف أو الكميات أو طريقة الدفع أو الفلوس المدفوعة أو تراجع عن استلام الفلوس
            </p>
          </div>
          <button
            type="button"
            aria-label="إغلاق نافذة التعديل"
            onClick={onClose}
            className="min-w-[36px] min-h-[36px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Student Name & Room */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div className="space-y-1">
            <label
              htmlFor="edit-student-name"
              className="block text-xs font-bold text-slate-700"
            >
              اسم الطالب
            </label>
            <input
              id="edit-student-name"
              type="text"
              value={roommateName}
              onChange={(e) => setRoommateName(e.target.value)}
              className="w-full h-10 px-3 text-sm font-bold bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="edit-student-room"
              className="block text-xs font-bold text-slate-700"
            >
              رقم الغرفة
            </label>
            <select
              id="edit-student-room"
              value={DORM_ROOMS.includes(roomNumber as (typeof DORM_ROOMS)[number]) ? roomNumber : roomNumber}
              onChange={(e) => setRoomNumber(e.target.value)}
              className="w-full h-10 px-3 text-sm font-bold bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer"
            >
              {!DORM_ROOMS.includes(roomNumber as (typeof DORM_ROOMS)[number]) && roomNumber && (
                <option value={roomNumber}>{roomNumber}</option>
              )}
              {DORM_ROOMS.map((room) => (
                <option key={room} value={room}>
                  {room}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Ordered Items Editor */}
        <div className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-slate-700">
              الأصناف المطلوبة ({items.length}):
            </span>
            <button
              type="button"
              onClick={handleAddItem}
              className="px-2.5 py-1 text-xs font-bold text-amber-900 bg-amber-100 hover:bg-amber-200 border border-amber-300 rounded-lg transition-colors cursor-pointer"
            >
              + إضافة صنف
            </button>
          </div>

          <div className="space-y-2 max-h-60 overflow-y-auto p-2.5 rounded-xl bg-slate-50 border border-slate-200/80">
            {items.map((item, idx) => {
              const matchedMenu = findSyrianMenuItem(item.itemName);
              const { baseItemName, spiceChoice } = parseSyrianSpiceItemName(item.itemName);
              const showSpiceToggle = matchedMenu?.section !== 'sauces_extras';

              return (
              <div
                key={item.id || `new_${idx}`}
                className="p-2.5 rounded-xl bg-white border border-slate-200 flex flex-col sm:flex-row sm:items-center gap-2"
              >
                <div className="flex-1 space-y-1">
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      aria-label={`اسم الصنف رقم ${idx + 1}`}
                      value={item.itemName}
                      onChange={(e) => handleUpdateItem(idx, { itemName: e.target.value })}
                      placeholder="اسم الصنف..."
                      className="flex-1 min-w-0 h-9 px-2.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none"
                    />
                    {showSpiceToggle && (
                      <div
                        role="group"
                        aria-label={`اختيار حار أو عادي للصنف رقم ${idx + 1}`}
                        className="flex items-center gap-1 shrink-0"
                      >
                        {SYRIAN_SPICE_CHOICES.map((spice) => {
                          const isSelected = spiceChoice === spice;
                          const activeClass =
                            spice === 'حار'
                              ? 'bg-rose-600 text-white border-rose-500 ring-2 ring-rose-500/35 font-extrabold'
                              : 'bg-emerald-600 text-white border-emerald-500 ring-2 ring-emerald-500/35 font-extrabold';
                          return (
                            <button
                              key={spice}
                              type="button"
                              id={`supervisor-edit-spice-${idx}-${spice === 'حار' ? 'spicy' : 'regular'}`}
                              aria-pressed={isSelected}
                              onClick={() => {
                                if (!baseItemName) return;
                                handleUpdateItem(idx, {
                                  itemName: formatSyrianItemWithSpice(item.itemName, spice),
                                });
                              }}
                              className={`min-w-[42px] h-9 px-2 rounded-lg border text-xs transition-all cursor-pointer flex items-center justify-center ${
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
                    )}
                  </div>
                  {isSyrianMenuEnabled && (
                    <select
                      aria-label={`اختيار من قائمة السوري للصنف رقم ${idx + 1}`}
                      value={matchedMenu?.itemName || ''}
                      onChange={(e) => {
                        const matched = SYRIAN_SANDWICHES_MENU.find(
                          (m) => m.itemName === e.target.value
                        );
                        if (matched) {
                          const nextName =
                            matched.section === 'sandwiches'
                              ? formatSyrianItemWithSpice(matched.itemName, spiceChoice || 'عادي')
                              : matched.itemName;
                          handleUpdateItem(idx, {
                            itemName: nextName,
                            unitPrice: matched.unitPrice,
                          });
                        }
                      }}
                      className="w-full h-8 px-2 text-[11px] font-bold bg-slate-50 border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
                    >
                      <option value="">اختر بسرعة من قائمة السوري...</option>
                      {SYRIAN_SANDWICHES_MENU.map((opt) => (
                        <option key={opt.id} value={opt.itemName}>
                          {opt.itemName} — {opt.unitPrice} ج.م
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <label className="text-[11px] font-bold text-slate-500">العدد:</label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    aria-label={`كمية الصنف رقم ${idx + 1}`}
                    value={item.quantity}
                    onChange={(e) => {
                      const val = Math.max(1, Math.min(100, Number(toEnglishDigits(e.target.value)) || 1));
                      handleUpdateItem(idx, { quantity: val });
                    }}
                    className="w-14 h-9 px-1.5 text-center text-xs font-mono tabular-nums font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-900"
                  />

                  <label className="text-[11px] font-bold text-slate-500">السعر:</label>
                  <input
                    type="number"
                    min="0.5"
                    step="0.5"
                    aria-label={`سعر الصنف رقم ${idx + 1}`}
                    value={item.unitPrice}
                    onChange={(e) => {
                      const val = Math.max(0, Number(toEnglishDigits(e.target.value)) || 0);
                      handleUpdateItem(idx, { unitPrice: val });
                    }}
                    className="w-16 h-9 px-1.5 text-center text-xs font-mono tabular-nums font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-900"
                  />

                  <button
                    type="button"
                    aria-label={`حذف الصنف ${item.itemName}`}
                    onClick={() => handleRemoveItem(idx)}
                    className="h-9 px-2.5 text-xs font-bold text-rose-700 bg-rose-50 hover:bg-rose-100 rounded-lg transition-colors cursor-pointer"
                  >
                    حذف
                  </button>
                </div>
              </div>
              );
            })}
          </div>
        </div>

        {/* Payment Method, Status (Undo Paid), and Paid Cash Amount */}
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold text-slate-700">طريقة الدفع:</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setPaymentMethod('cash');
                    if (!cashPaidText || Number(cashPaidText) === 0) {
                      setCashPaidText(String(totalRequired));
                    }
                  }}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-extrabold rounded-xl border transition-colors cursor-pointer ${
                    paymentMethod === 'cash'
                      ? 'bg-emerald-600 text-white border-emerald-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  💵 كاش
                </button>
                <button
                  type="button"
                  onClick={() => setPaymentMethod('wallet')}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-extrabold rounded-xl border transition-colors cursor-pointer ${
                    paymentMethod !== 'cash'
                      ? 'bg-rose-600 text-white border-rose-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  📱 فودافون كاش
                </button>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-extrabold text-slate-700">حالة استلام الفلوس:</div>
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setIsFullyPaid(true)}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-extrabold rounded-xl border transition-colors cursor-pointer ${
                    isFullyPaid
                      ? 'bg-emerald-600 text-white border-emerald-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  تم الاستلام ✅
                </button>
                <button
                  type="button"
                  onClick={() => setIsFullyPaid(false)}
                  className={`min-h-[38px] px-3 py-1.5 text-xs font-extrabold rounded-xl border transition-colors cursor-pointer ${
                    !isFullyPaid
                      ? 'bg-amber-600 text-white border-amber-500'
                      : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                  }`}
                >
                  لسه مدفعش ❌
                </button>
              </div>
            </div>
          </div>

          {paymentMethod === 'cash' && (
            <div className="space-y-1.5 pt-2 border-t border-slate-200/80">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label
                  htmlFor="edit-student-cash-paid"
                  className="text-xs font-extrabold text-slate-700"
                >
                  الفلوس المدفوعة من الطالب (ج.م):
                </label>
                <button
                  type="button"
                  onClick={() => setCashPaidText(String(totalRequired))}
                  className="text-[11px] font-bold text-amber-800 hover:underline cursor-pointer"
                >
                  ضبط بالظبط ({totalRequired} ج.م)
                </button>
              </div>
              <input
                id="edit-student-cash-paid"
                type="text"
                inputMode="decimal"
                dir="ltr"
                value={cashPaidText}
                onChange={(e) =>
                  setCashPaidText(toEnglishDigits(e.target.value).replace(/[^0-9.]/g, ''))
                }
                placeholder={String(totalRequired)}
                className="w-full h-10 px-3 text-sm font-mono tabular-nums font-bold bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
              />
            </div>
          )}

          {/* Live Financial Preview */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 pt-2 border-t border-slate-200/80 text-xs">
            <div className="p-2 rounded-lg bg-white border border-slate-200">
              <div className="text-[11px] text-slate-500">المطلوب الجديد</div>
              <div className="font-mono tabular-nums font-extrabold text-slate-900 text-sm">
                {totalRequired} ج.م
              </div>
            </div>
            {summary.deliveryShare > 0 && (
              <div className="p-2 rounded-lg bg-white border border-slate-200">
                <div className="text-[11px] text-slate-500">منهم دليفري</div>
                <div className="font-mono tabular-nums font-bold text-amber-800 text-sm">
                  {summary.deliveryShare} ج.م
                </div>
              </div>
            )}
            {paymentMethod === 'cash' && (
              <div className="p-2 rounded-lg bg-amber-50/70 border border-amber-200">
                <div className="text-[11px] text-amber-900">الباقي للطالب</div>
                <div className="font-mono tabular-nums font-extrabold text-amber-900 text-sm">
                  {calculatedChange} ج.م
                </div>
              </div>
            )}
          </div>
        </div>

        {errorMsg && (
          <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700">
            {errorMsg}
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-1">
          <button
            id="supervisor-edit-save-btn"
            type="submit"
            disabled={isSaving}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-extrabold transition-colors cursor-pointer"
          >
            {isSaving ? 'جاري الحفظ...' : 'حفظ التعديلات ✅'}
          </button>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-bold transition-colors cursor-pointer"
          >
            إلغاء
          </button>
        </div>
      </form>
    </div>
  );
};
