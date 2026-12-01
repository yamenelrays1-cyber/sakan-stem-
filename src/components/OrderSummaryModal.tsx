import React, { useState } from 'react';
import type { RoommateOrderItem } from '../types/orders';
import {
  aggregateOrdersForMaster,
  buildCompactItemsSummary,
  buildWhatsAppShareUrl,
  compareOrderItemsBySectionAndPrice,
  countSandwichesAndSauces,
} from '../utils/orderAggregator';

interface OrderSummaryModalProps {
  isOpen: boolean;
  onClose: () => void;
  orders: RoommateOrderItem[];
}

export const OrderSummaryModal: React.FC<OrderSummaryModalProps> = ({
  isOpen,
  onClose,
  orders,
}) => {
  const [copiedRecently, setCopiedRecently] = useState(false);

  if (!isOpen) return null;

  const compactSummary = buildCompactItemsSummary(orders);
  const aggregatedItems = [...aggregateOrdersForMaster(orders)].sort((a, b) =>
    compareOrderItemsBySectionAndPrice(
      { itemName: a.displayName, unitPrice: a.unitPrice },
      { itemName: b.displayName, unitPrice: b.unitPrice }
    )
  );
  const { sandwichesCount, saucesCount } = countSandwichesAndSauces(orders);
  const readyText = compactSummary || 'لا توجد طلبات مسجلة حالياً';
  const whatsappUrl = buildWhatsAppShareUrl(readyText);
  const textareaRows = Math.min(13, Math.max(5, aggregatedItems.length + 4));

  const handleCopyText = async () => {
    if (!compactSummary) return;
    try {
      await navigator.clipboard.writeText(compactSummary);
    } catch {
      // ignore clipboard errors
    }
    setCopiedRecently(true);
    window.setTimeout(() => setCopiedRecently(false), 2500);
  };

  return (
    <div
      id="order-summary-modal"
      role="dialog"
      aria-modal="true"
      aria-label="ملخص الطلب المجمّع"
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4 shadow-2xl text-right"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-lg font-extrabold text-slate-900">
              📋 ملخص الطلب المجمّع
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              السندوتشات الأول من الأرخص للأغلى وبعدها الصوصات — تحت بعض جاهز للنسخ
            </p>
          </div>
          <button
            type="button"
            aria-label="إغلاق ملخص الطلب"
            onClick={onClose}
            className="min-w-[36px] min-h-[36px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Sandwiches & Sauces Totals Strip */}
        <div className="grid grid-cols-2 gap-2.5">
          <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200/80 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-amber-900">إجمالي السندوتشات</span>
            <span className="text-lg font-extrabold font-mono tabular-nums text-amber-900">
              {sandwichesCount}
            </span>
          </div>
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80 flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-700">إجمالي الصوصات</span>
            <span className="text-lg font-extrabold font-mono tabular-nums text-slate-900">
              {saucesCount}
            </span>
          </div>
        </div>

        {/* Ready-to-copy aggregated text box (stacked vertically line-by-line) */}
        <div className="space-y-1.5">
          <label
            htmlFor="order-summary-ready-textarea"
            className="block text-xs font-extrabold text-slate-700"
          >
            النص المجمّع الجاهز للمطعم:
          </label>
          <textarea
            id="order-summary-ready-textarea"
            readOnly
            rows={textareaRows}
            value={readyText}
            className="w-full p-3.5 rounded-xl bg-slate-50 border border-slate-300 text-sm sm:text-base font-extrabold text-slate-900 leading-relaxed focus:outline-none"
          />
        </div>

        {/* Vertically stacked breakdown list (Sandwiches cheapest->expensive, then Sauces) */}
        {aggregatedItems.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-xs font-bold text-slate-600">
              تفاصيل الأصناف المجمّعة ({aggregatedItems.length}):
            </div>
            <div className="flex flex-col gap-1.5 max-h-48 overflow-y-auto p-2 rounded-xl bg-slate-50 border border-slate-200/80">
              {aggregatedItems.map((item) => (
                <div
                  key={item.normalizedKey}
                  className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-white border border-slate-200 text-xs font-bold text-slate-800"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <strong className="font-mono tabular-nums text-amber-800">
                      {item.totalQuantity} ×
                    </strong>
                    <span>{item.displayName}</span>
                  </span>
                  <span className="font-mono tabular-nums text-slate-500">
                    ({item.unitPrice} ج.م · الإجمالي {item.totalCost} ج.م)
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Action Buttons: "انسخ" & "ابعت واتساب" */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2">
          <button
            id="order-summary-copy-btn"
            type="button"
            disabled={!compactSummary}
            onClick={handleCopyText}
            className="min-h-[44px] px-4 py-2.5 rounded-xl bg-slate-900 hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold transition-colors cursor-pointer flex items-center justify-center gap-2"
          >
            <span>{copiedRecently ? 'تم النسخ ✅' : 'انسخ'}</span>
          </button>

          <a
            id="order-summary-whatsapp-link"
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label="ابعت واتساب"
            className={`min-h-[44px] px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-sm font-extrabold transition-colors flex items-center justify-center gap-2 ${
              !compactSummary ? 'pointer-events-none opacity-50' : 'cursor-pointer'
            }`}
          >
            <span>ابعت واتساب</span>
          </a>
        </div>
      </div>
    </div>
  );
};
