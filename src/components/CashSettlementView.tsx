import React, { useState } from 'react';
import {
  type RoommateFinancialSummary,
  type SupervisorStudentEditDraft,
} from '../types/orders';
import { toEnglishDigits } from '../utils/emailOtpService';
import { compareOrderItemsBySectionAndPrice } from '../utils/orderAggregator';
import { SupervisorEditStudentModal } from './SupervisorEditStudentModal';

interface CashSettlementViewProps {
  roommateSummaries: RoommateFinancialSummary[];
  onMarkRoommatePaid: (summary: RoommateFinancialSummary) => void;
  onReturnRoommateChange: (summary: RoommateFinancialSummary) => void;
  onUpdateRoommateChange: (summary: RoommateFinancialSummary, changeAmount: number) => void;
  onEditRoommateOrders?: (
    summary: RoommateFinancialSummary,
    draft: SupervisorStudentEditDraft
  ) => Promise<void> | void;
  isSyrianMenuEnabled?: boolean;
  onDeleteOrder: (orderId: string) => void;
  onDeleteOrdersBatch?: (orderIds: string[]) => void;
}

type PaymentTab = 'all' | 'unpaid' | 'paid' | 'has_change' | 'cash' | 'vodafone_cash';

export const CashSettlementView: React.FC<CashSettlementViewProps> = ({
  roommateSummaries,
  onMarkRoommatePaid,
  onReturnRoommateChange,
  onUpdateRoommateChange,
  onEditRoommateOrders,
  isSyrianMenuEnabled = false,
  onDeleteOrder,
  onDeleteOrdersBatch,
}) => {
  const [paymentTab, setPaymentTab] = useState<PaymentTab>('all');
  const [selectedRoom, setSelectedRoom] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [editingChangeKey, setEditingChangeKey] = useState<string | null>(null);
  const [changeDraftValue, setChangeDraftValue] = useState<string>('');
  const [editingStudentSummary, setEditingStudentSummary] =
    useState<RoommateFinancialSummary | null>(null);

  const activeRooms = Array.from(
    new Set(roommateSummaries.map((s) => s.roomNumber).filter(Boolean))
  );

  const unpaidCount = roommateSummaries.filter((s) => !s.isFullyPaid).length;
  const paidCount = roommateSummaries.filter((s) => s.isFullyPaid).length;
  const changeDueCount = roommateSummaries.filter((s) => s.changeDue > 0).length;
  const cashCount = roommateSummaries.filter((s) => s.paymentMethod === 'cash').length;
  const vodafoneCount = roommateSummaries.filter((s) => s.paymentMethod !== 'cash').length;
  const cleanSearch = searchQuery.trim().toLowerCase();

  const visibleSummaries = roommateSummaries.filter((s) => {
    if (selectedRoom !== 'all' && s.roomNumber !== selectedRoom) return false;
    if (paymentTab === 'unpaid' && s.isFullyPaid) return false;
    if (paymentTab === 'paid' && !s.isFullyPaid) return false;
    if (paymentTab === 'has_change' && s.changeDue <= 0) return false;
    if (paymentTab === 'cash' && s.paymentMethod !== 'cash') return false;
    if (paymentTab === 'vodafone_cash' && s.paymentMethod === 'cash') return false;
    if (cleanSearch) {
      const nameMatch = s.roommateName.toLowerCase().includes(cleanSearch);
      const roomMatch = s.roomNumber.toLowerCase().includes(cleanSearch);
      const itemMatch = s.items.some((item) =>
        item.itemName.toLowerCase().includes(cleanSearch)
      );
      if (!nameMatch && !roomMatch && !itemMatch) return false;
    }
    return true;
  });

  const startEditingChange = (rowKey: string, currentChange: number) => {
    setEditingChangeKey(rowKey);
    setChangeDraftValue(currentChange > 0 ? String(currentChange) : '');
  };

  const commitChangeEdit = (summary: RoommateFinancialSummary) => {
    const parsed = Number(toEnglishDigits(changeDraftValue));
    const cleanVal =
      Number.isFinite(parsed) && parsed >= 0 ? Math.round(parsed * 100) / 100 : 0;
    onUpdateRoommateChange(summary, cleanVal);
    setEditingChangeKey(null);
    setChangeDraftValue('');
  };

  const renderChangeSection = (summary: RoommateFinancialSummary, rowKey: string) => {
    const isVodafoneCash = summary.paymentMethod !== 'cash';
    const isEditing = editingChangeKey === rowKey;

    if (isVodafoneCash) {
      return <span className="text-xs text-slate-400">تحويل — لا يوجد باقي</span>;
    }

    if (!summary.isFullyPaid) {
      return summary.changeDue > 0 ? (
        <div className="text-xs font-mono tabular-nums text-amber-800 font-semibold">
          باقي متوقع: {summary.changeDue} ج.م
        </div>
      ) : (
        <span className="text-xs text-slate-400">— بعد استلام الفلوس</span>
      );
    }

    if (isEditing) {
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <input
            type="text"
            inputMode="decimal"
            dir="ltr"
            aria-label={`قيمة الباقي لـ ${summary.roommateName}`}
            placeholder="0"
            value={changeDraftValue}
            onChange={(e) => {
              const cleaned = toEnglishDigits(e.target.value).replace(/[^0-9.]/g, '');
              setChangeDraftValue(cleaned);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitChangeEdit(summary);
              } else if (e.key === 'Escape') {
                setEditingChangeKey(null);
              }
            }}
            autoFocus
            className="w-16 h-8 px-2 text-center text-xs font-mono tabular-nums bg-white border border-amber-400 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-amber-500"
          />
          <span className="text-[11px] font-bold text-slate-600">ج.م</span>
          <button
            type="button"
            onClick={() => commitChangeEdit(summary)}
            className="h-8 px-2.5 text-xs font-bold text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors cursor-pointer"
          >
            حفظ
          </button>
          <button
            type="button"
            onClick={() => setEditingChangeKey(null)}
            className="h-8 px-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            إلغاء
          </button>
        </div>
      );
    }

    if (summary.changeDue > 0) {
      return (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center px-2 py-1 rounded-lg bg-amber-100 border border-amber-300 text-xs font-extrabold text-amber-900 font-mono tabular-nums">
            باقي ليه: {summary.changeDue} ج.م
          </span>
          <button
            type="button"
            onClick={() => onReturnRoommateChange(summary)}
            className="min-h-[32px] px-2.5 py-1 text-xs font-bold text-emerald-900 bg-emerald-100 hover:bg-emerald-200 border border-emerald-300 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            تم تسليم الباقي ✅
          </button>
          <button
            type="button"
            onClick={() => startEditingChange(rowKey, summary.changeDue)}
            className="min-h-[32px] px-2 py-1 text-[11px] font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
          >
            تعديل
          </button>
        </div>
      );
    }

    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs font-bold text-emerald-700">خالص (مفيش باقي)</span>
        <button
          type="button"
          onClick={() => startEditingChange(rowKey, 0)}
          className="min-h-[30px] px-2 py-1 text-[11px] font-bold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
        >
          + تسجيل باقي
        </button>
      </div>
    );
  };

  return (
    <section
      id="cash-settlement"
      aria-label="الاسم والأوض والطلبات والباقي"
      className="bg-white border border-slate-200 rounded-2xl p-5 sm:p-6"
    >
      <div className="pb-3.5 border-b border-slate-100 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-slate-900">
              الاسم والأوض والطلبات والباقي
            </h2>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 w-full sm:w-auto">
            <select
              aria-label="فلترة حسب الأوضة في جدول الحساب"
              value={selectedRoom}
              onChange={(e) => setSelectedRoom(e.target.value)}
              className="h-8 px-2.5 text-xs font-bold bg-slate-50 border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900 cursor-pointer"
            >
              <option value="all">كل الأوض ({roommateSummaries.length})</option>
              {activeRooms.map((room) => {
                const count = roommateSummaries.filter((s) => s.roomNumber === room).length;
                return (
                  <option key={room} value={room}>
                    {room} ({count})
                  </option>
                );
              })}
            </select>
            <input
              type="search"
              aria-label="بحث في جدول الحساب"
              placeholder="بحث بالاسم أو الطلب..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="h-8 min-w-0 flex-1 sm:flex-none sm:w-48 px-2.5 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-slate-900"
            />
          </div>
        </div>

        {/* In-box filter ALWAYS visible at the top of this section */}
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <button
            type="button"
            onClick={() => setPaymentTab('all')}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
              paymentTab === 'all'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            الكل ({roommateSummaries.length})
          </button>
          <button
            type="button"
            onClick={() => setPaymentTab('unpaid')}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
              paymentTab === 'unpaid'
                ? 'bg-amber-700 text-white border-amber-700'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            لسه مدفعش ({unpaidCount})
          </button>
          <button
            type="button"
            onClick={() => setPaymentTab('paid')}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
              paymentTab === 'paid'
                ? 'bg-emerald-700 text-white border-emerald-700'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            تم الاستلام ({paidCount})
          </button>
          <button
            type="button"
            onClick={() => setPaymentTab('has_change')}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
              paymentTab === 'has_change'
                ? 'bg-amber-600 text-white border-amber-600'
                : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
            }`}
          >
            ليهم باقي ({changeDueCount})
          </button>
          <button
            type="button"
            onClick={() => setPaymentTab('cash')}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
              paymentTab === 'cash'
                ? 'bg-slate-900 text-white border-slate-900'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            كاش ({cashCount})
          </button>
          <button
            type="button"
            onClick={() => setPaymentTab('vodafone_cash')}
            className={`min-h-[32px] px-2.5 py-1 text-xs font-bold rounded-lg border transition-colors cursor-pointer ${
              paymentTab === 'vodafone_cash'
                ? 'bg-rose-700 text-white border-rose-700'
                : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
            }`}
          >
            فودافون كاش ({vodafoneCount})
          </button>
        </div>
      </div>

      {roommateSummaries.length === 0 ? (
        <div className="py-8 text-center text-xs text-slate-500">
          لسه مفيش طلبات متسجلة.
        </div>
      ) : visibleSummaries.length === 0 ? (
        <div className="py-6 text-center space-y-2">
          <p className="text-xs text-slate-500">لا توجد طلبات مطابقة لهذا التصنيف حالياً.</p>
          <button
            type="button"
            onClick={() => {
              setPaymentTab('all');
              setSelectedRoom('all');
              setSearchQuery('');
            }}
            className="px-3 py-1.5 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg cursor-pointer"
          >
            عرض الكل ({roommateSummaries.length})
          </button>
        </div>
      ) : (
        <>
          {/* Mobile Stacked List (Zero horizontal scroll on 390px phones) */}
          <div className="mt-2 divide-y divide-slate-100 md:hidden">
            {visibleSummaries.map((summary) => {
              const isVodafoneCash = summary.paymentMethod !== 'cash';
              const rowKey = `${summary.roommateName}_${summary.roomNumber}`;
              const groupedItemsMap = new Map<
                string,
                { key: string; itemName: string; quantity: number; unitPrice: number }
              >();
              for (const item of summary.items) {
                const cleanPrice = Math.round(item.unitPrice * 100) / 100;
                const groupKey = `${item.normalizedItemKey || item.itemName.trim()}__${cleanPrice}`;
                const existing = groupedItemsMap.get(groupKey);
                if (existing) {
                  existing.quantity += item.quantity;
                } else {
                  groupedItemsMap.set(groupKey, {
                    key: groupKey,
                    itemName: item.itemName,
                    quantity: item.quantity,
                    unitPrice: cleanPrice,
                  });
                }
              }
              const groupedItems = Array.from(groupedItemsMap.values()).sort(
                compareOrderItemsBySectionAndPrice
              );

              return (
                <div key={`mob_${rowKey}`} className="py-4 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-sm">
                      <span className="font-extrabold text-slate-900">{summary.roommateName}</span>
                      <span className="text-xs font-bold px-2 py-0.5 rounded-md bg-slate-100 text-slate-700">
                        {summary.roomNumber}
                      </span>
                    </div>
                    <span className="font-mono tabular-nums font-bold text-slate-900 text-sm">
                      المطلوب: {summary.totalRequired} ج.م
                    </span>
                  </div>

                  {/* Student's Ordered Items (الطلبات تحت بعض بالترتيب: السندوتشات ثم الصوصات) */}
                  <div className="flex flex-col items-start gap-1.5 text-xs">
                    <span className="font-bold text-slate-700">الطلبات:</span>
                    {groupedItems.map((item) => (
                      <span
                        key={item.key}
                        className="inline-flex flex-wrap items-center gap-1 max-w-full break-words px-2.5 py-1 rounded-lg bg-slate-50 border border-slate-200 font-semibold text-slate-900"
                      >
                        <strong className="font-mono tabular-nums text-amber-800 shrink-0">
                          {item.quantity} ×
                        </strong>
                        <span className="break-words">{item.itemName}</span>
                        <span className="text-slate-500 font-mono tabular-nums shrink-0">
                          (سعر {item.unitPrice} ج.م)
                        </span>
                      </span>
                    ))}
                    {summary.deliveryShare > 0 && (
                      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 font-bold text-amber-900 font-mono tabular-nums">
                        + دليفري: {summary.deliveryShare} ج.م
                      </span>
                    )}
                  </div>

                  {/* Payment status line */}
                  <div className="text-xs flex flex-wrap items-center gap-x-2 gap-y-1">
                    {summary.isFullyPaid ? (
                      <span className="font-bold text-emerald-700">
                        {isVodafoneCash
                          ? `فودافون كاش — تم الاستلام (${summary.totalRequired} ج.م) ✅`
                          : `كاش — تم استلام الفلوس (${summary.totalRequired} ج.م) ✅`}
                      </span>
                    ) : isVodafoneCash ? (
                      <span className="font-bold text-rose-700">
                        فودافون كاش — لسه محولش ({summary.totalRequired} ج.م)
                      </span>
                    ) : (
                      <span className="font-bold text-amber-800">
                        دفع كاش — لسه مدفعش ·{' '}
                        {summary.cashPaidAmount > summary.totalRequired
                          ? `محضر ${summary.cashPaidAmount} ج.م`
                          : `مطلوب منه: ${summary.totalRequired} ج.م`}
                      </span>
                    )}
                  </div>

                  {/* Dedicated independent Change (الباقي) box after receiving money */}
                  {summary.isFullyPaid && !isVodafoneCash && (
                    <div className="p-2.5 rounded-xl bg-amber-50/60 border border-amber-200/80 space-y-1.5">
                      <div className="text-[11px] font-extrabold text-amber-900">
                        خانة الباقي للطالب:
                      </div>
                      {renderChangeSection(summary, `mob_${rowKey}`)}
                    </div>
                  )}

                  <div className="flex items-center gap-2 pt-1">
                    {!summary.isFullyPaid ? (
                      <button
                        type="button"
                        onClick={() => onMarkRoommatePaid(summary)}
                        className="flex-1 min-h-[40px] px-3 py-2 text-xs font-bold text-emerald-900 bg-emerald-100 hover:bg-emerald-200 rounded-xl transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {isVodafoneCash ? 'تم استلام التحويل ✅' : 'استلمت الفلوس ✅'}
                      </button>
                    ) : (
                      <span className="flex-1 py-2 text-xs font-bold text-emerald-700">
                        تم استلام الفلوس ✅
                      </span>
                    )}

                    {onEditRoommateOrders && (
                      <button
                        type="button"
                        onClick={() => setEditingStudentSummary(summary)}
                        className="min-h-[40px] px-3 py-2 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer"
                      >
                        تعديل ✏️
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        const ids = summary.items.map((item) => item.id);
                        if (onDeleteOrdersBatch) {
                          onDeleteOrdersBatch(ids);
                        } else {
                          for (const id of ids) onDeleteOrder(id);
                        }
                      }}
                      className="min-h-[40px] px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50 rounded-xl transition-colors cursor-pointer"
                    >
                      حذف
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Desktop Table (6 compact columns — zero horizontal scrolling needed) */}
          <div className="hidden md:block mt-4 overflow-x-auto">
            <table className="w-full text-right border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs font-bold text-slate-600">
                  <th className="py-3 pl-2">الطالب والأوضة</th>
                  <th className="py-3 px-2">الطلبات</th>
                  <th className="py-3 px-2">المطلوب</th>
                  <th className="py-3 px-2">استلام الفلوس</th>
                  <th className="py-3 px-2">خانة الباقي لوحده</th>
                  <th className="py-3 pr-2 text-left">تعديل / حذف</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-sm">
                {visibleSummaries.map((summary) => {
                  const isVodafoneCash = summary.paymentMethod !== 'cash';
                  const rowKey = `${summary.roommateName}_${summary.roomNumber}`;
                  const groupedItemsMap = new Map<
                    string,
                    { key: string; itemName: string; quantity: number; unitPrice: number }
                  >();
                  for (const item of summary.items) {
                    const cleanPrice = Math.round(item.unitPrice * 100) / 100;
                    const groupKey = `${item.normalizedItemKey || item.itemName.trim()}__${cleanPrice}`;
                    const existing = groupedItemsMap.get(groupKey);
                    if (existing) {
                      existing.quantity += item.quantity;
                    } else {
                      groupedItemsMap.set(groupKey, {
                        key: groupKey,
                        itemName: item.itemName,
                        quantity: item.quantity,
                        unitPrice: cleanPrice,
                      });
                    }
                  }
                  const groupedItems = Array.from(groupedItemsMap.values()).sort(
                    compareOrderItemsBySectionAndPrice
                  );

                  return (
                    <tr key={rowKey} className="hover:bg-slate-50/80 transition-colors">
                      <td className="py-3 pl-2 align-top whitespace-nowrap">
                        <div className="font-bold text-slate-900 text-sm">
                          {summary.roommateName}
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 mt-0.5">
                          {summary.roomNumber}
                        </div>
                      </td>

                      <td className="py-3 px-2 align-top">
                        <div className="flex flex-col items-start gap-1 text-[11px] text-slate-900">
                          {groupedItems.map((item) => (
                            <span
                              key={item.key}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-50 border border-slate-200 font-semibold whitespace-nowrap"
                            >
                              <strong className="font-mono tabular-nums text-amber-800">
                                {item.quantity} ×
                              </strong>
                              <span>{item.itemName}</span>
                              <span className="text-slate-500 font-mono tabular-nums">
                                ({item.unitPrice} ج.م)
                              </span>
                            </span>
                          ))}
                          {summary.deliveryShare > 0 && (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 font-bold text-amber-900 font-mono tabular-nums whitespace-nowrap">
                              + دليفري: {summary.deliveryShare} ج.م
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-2 align-top font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                        {summary.totalRequired} ج.م
                      </td>

                      {/* Step 1: Receive Money Column (استلام الفلوس) */}
                      <td className="py-3 px-2 align-top whitespace-nowrap">
                        {!summary.isFullyPaid ? (
                          <div className="flex flex-col items-start gap-1.5">
                            <span
                              className={`text-[11px] font-bold ${
                                isVodafoneCash ? 'text-rose-700' : 'text-amber-800'
                              }`}
                            >
                              {isVodafoneCash
                                ? 'فودافون كاش — لسه محولش'
                                : summary.cashPaidAmount > summary.totalRequired
                                  ? `كاش (محضر ${summary.cashPaidAmount} ج.م)`
                                  : 'كاش — لسه مدفعش'}
                            </span>
                            <button
                              type="button"
                              onClick={() => onMarkRoommatePaid(summary)}
                              className="min-h-[32px] px-2.5 py-1 text-xs font-bold text-emerald-900 bg-emerald-100 hover:bg-emerald-200 rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                            >
                              {isVodafoneCash ? 'تم استلام التحويل ✅' : 'استلمت الفلوس ✅'}
                            </button>
                          </div>
                        ) : (
                          <span className="text-xs font-bold text-emerald-700 whitespace-nowrap">
                            {isVodafoneCash
                              ? `فودافون كاش ✅`
                              : `كاش — تم الاستلام ✅`}
                          </span>
                        )}
                      </td>

                      {/* Step 2: Dedicated Independent Change Column (خانة الباقي لوحده) */}
                      <td className="py-3 px-2 align-top">
                        {renderChangeSection(summary, `desk_${rowKey}`)}
                      </td>

                      <td className="py-3 pr-2 align-top text-left whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {onEditRoommateOrders && (
                            <button
                              type="button"
                              aria-label={`تعديل طلبات وحساب ${summary.roommateName}`}
                              onClick={() => setEditingStudentSummary(summary)}
                              className="min-h-[32px] px-2.5 py-1 text-xs font-bold text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                            >
                              تعديل ✏️
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              const ids = summary.items.map((item) => item.id);
                              if (onDeleteOrdersBatch) {
                                onDeleteOrdersBatch(ids);
                              } else {
                                for (const id of ids) onDeleteOrder(id);
                              }
                            }}
                            className="min-h-[32px] px-2 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                          >
                            حذف
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {editingStudentSummary && onEditRoommateOrders && (
        <SupervisorEditStudentModal
          summary={editingStudentSummary}
          isSyrianMenuEnabled={isSyrianMenuEnabled}
          onClose={() => setEditingStudentSummary(null)}
          onSave={onEditRoommateOrders}
        />
      )}
    </section>
  );
};
