import React, { useState, useEffect } from 'react';
import type { SessionFinancialSummary } from '../types/orders';
import { toEnglishDigits } from '../utils/emailOtpService';

interface SessionToolbarProps {
  financials: SessionFinancialSummary;
  onClearAllOrders: () => void;
  onCopyMasterSummary: () => void;
  copiedSummaryRecently: boolean;
  isOrdersLocked: boolean;
  onToggleOrdersLock: () => void;
  isDeliveryEnabled: boolean;
  deliveryFee: number;
  onUpdateDeliverySettings: (enabled: boolean, fee: number) => void;
  isSyrianMenuEnabled?: boolean;
  onToggleSyrianMenu?: () => void;
  vodafoneCashNumber?: string;
  vodafoneCashName?: string;
  onUpdateVodafoneCashSettings?: (number: string, name: string) => void;
}

export const SessionToolbar: React.FC<SessionToolbarProps> = ({
  financials,
  onClearAllOrders,
  onCopyMasterSummary,
  copiedSummaryRecently,
  isOrdersLocked,
  onToggleOrdersLock,
  isDeliveryEnabled,
  deliveryFee,
  onUpdateDeliverySettings,
  isSyrianMenuEnabled = false,
  onToggleSyrianMenu,
  vodafoneCashNumber = '',
  vodafoneCashName = '',
  onUpdateVodafoneCashSettings,
}) => {
  const [confirmingClear, setConfirmingClear] = useState(false);
  const [feeInput, setFeeInput] = useState<string>(String(deliveryFee || 5));
  const [vfNumberDraft, setVfNumberDraft] = useState<string>(vodafoneCashNumber);
  const [vfNameDraft, setVfNameDraft] = useState<string>(vodafoneCashName);
  const [isEditingVf, setIsEditingVf] = useState<boolean>(false);
  const [vfSavedRecently, setVfSavedRecently] = useState<boolean>(false);

  useEffect(() => {
    setFeeInput(String(deliveryFee));
  }, [deliveryFee]);

  useEffect(() => {
    if (!isEditingVf) {
      setVfNumberDraft(vodafoneCashNumber);
    }
  }, [vodafoneCashNumber, isEditingVf]);

  useEffect(() => {
    if (!isEditingVf) {
      setVfNameDraft(vodafoneCashName);
    }
  }, [vodafoneCashName, isEditingVf]);

  const commitVodafoneCash = (rawNum: string = vfNumberDraft, rawName: string = vfNameDraft) => {
    const cleanNum = toEnglishDigits(rawNum).replace(/[^0-9+\-\s]/g, '').trim();
    const cleanName = rawName.trim();
    setVfNumberDraft(cleanNum);
    setVfNameDraft(cleanName);
    onUpdateVodafoneCashSettings?.(cleanNum, cleanName);
    setVfSavedRecently(true);
    window.setTimeout(() => setVfSavedRecently(false), 2200);
  };

  const handleToggleDelivery = () => {
    const nextEnabled = !isDeliveryEnabled;
    const parsed = Number(toEnglishDigits(feeInput));
    const validFee =
      Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : deliveryFee > 0 ? deliveryFee : 5;
    setFeeInput(String(validFee));
    onUpdateDeliverySettings(nextEnabled, validFee);
  };

  const handleFeeInputChange = (val: string) => {
    const eng = toEnglishDigits(val).replace(/[^0-9.]/g, '');
    setFeeInput(eng);
    const parsed = Number(eng);
    if (Number.isFinite(parsed) && parsed >= 0) {
      onUpdateDeliverySettings(isDeliveryEnabled, Math.round(parsed * 100) / 100);
    }
  };

  return (
    <section
      aria-label="ملخص حساب الأوردر للمشرف"
      className="bg-white border-b border-slate-200 px-4 sm:px-8 py-5"
    >
      <div className="max-w-5xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-xl font-bold text-slate-900">
              نسخة المشرف — الطلبات والحساب
            </h1>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* الطلبات: ينور أخضر لما مفتوح، وأحمر لما مقفول */}
            <button
              type="button"
              onClick={onToggleOrdersLock}
              className={`min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs font-extrabold rounded-xl transition-all cursor-pointer inline-flex items-center justify-center gap-1.5 border whitespace-nowrap ${
                !isOrdersLocked
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500 shadow-xs'
                  : 'bg-rose-600 hover:bg-rose-500 text-white border-rose-500 shadow-xs'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  !isOrdersLocked ? 'bg-white' : 'bg-rose-200'
                }`}
              />
              <span>{!isOrdersLocked ? 'الطلبات مفتوحة' : 'الطلبات مقفولة'}</span>
            </button>

            {/* سندوتشات سوري: ينور أخضر لما يتفعل */}
            <button
              id="supervisor-syrian-menu-toggle-btn"
              type="button"
              onClick={onToggleSyrianMenu}
              className={`min-h-[38px] px-2.5 sm:px-3 py-1.5 text-xs font-extrabold rounded-xl transition-all cursor-pointer inline-flex items-center justify-center gap-1.5 border whitespace-nowrap ${
                isSyrianMenuEnabled
                  ? 'bg-emerald-600 hover:bg-emerald-500 text-white border-emerald-500 shadow-xs'
                  : 'bg-slate-800 hover:bg-slate-700 text-slate-300 border-slate-700'
              }`}
            >
              <span
                className={`w-2 h-2 rounded-full shrink-0 ${
                  isSyrianMenuEnabled ? 'bg-white' : 'bg-slate-500'
                }`}
              />
              <span>🌯 سندوتشات سوري</span>
            </button>

            {/* الدليفري + تحديد السعر + خانة فلوس الدليفري المتجمعة تحته */}
            <div className="flex flex-col items-stretch gap-1">
              <div
                className={`min-h-[38px] p-1 rounded-xl border flex items-center gap-1.5 transition-all ${
                  isDeliveryEnabled
                    ? 'bg-emerald-600 border-emerald-500 text-white shadow-xs'
                    : 'bg-slate-800 border-slate-700 text-slate-300'
                }`}
              >
                <button
                  id="supervisor-delivery-toggle-btn"
                  type="button"
                  onClick={handleToggleDelivery}
                  className="px-2 py-1 text-xs font-extrabold rounded-lg transition-colors whitespace-nowrap cursor-pointer inline-flex items-center gap-1.5"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      isDeliveryEnabled ? 'bg-white' : 'bg-slate-500'
                    }`}
                  />
                  <span>🛵 الدليفري</span>
                </button>
                <div className="flex items-center gap-1 pr-2 border-r border-white/20">
                  <input
                    id="supervisor-delivery-fee-input"
                    type="number"
                    min="0"
                    step="0.5"
                    aria-label="سعر الدليفري"
                    value={feeInput}
                    onChange={(e) => handleFeeInputChange(e.target.value)}
                    onBlur={() => {
                      const parsed = Number(feeInput);
                      const valid =
                        Number.isFinite(parsed) && parsed >= 0
                          ? Math.round(parsed * 100) / 100
                          : 0;
                      setFeeInput(String(valid));
                      onUpdateDeliverySettings(isDeliveryEnabled, valid);
                    }}
                    className={`w-12 sm:w-14 h-7 px-1 text-center font-mono tabular-nums text-xs font-extrabold rounded-lg focus:outline-none ${
                      isDeliveryEnabled
                        ? 'bg-white text-emerald-950'
                        : 'bg-slate-900 text-slate-200 border border-slate-700'
                    }`}
                  />
                  <span className="text-[11px] font-bold pl-1">ج.م</span>
                </div>
              </div>

              <div
                id="supervisor-delivery-collected-box"
                className="px-2.5 py-1 rounded-lg bg-amber-50/80 border border-amber-200/80 text-[11px] font-bold text-amber-900 flex flex-wrap items-center justify-between gap-1"
              >
                <span>فلوس الدليفري المتجمعة:</span>
                <span className="font-mono tabular-nums font-extrabold">
                  {financials.totalDeliveryCollected} ج.م
                  {financials.totalDeliveryExpected > 0 &&
                    financials.totalDeliveryExpected !== financials.totalDeliveryCollected && (
                      <span className="font-normal opacity-80">
                        {' '}
                        (من {financials.totalDeliveryExpected})
                      </span>
                    )}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={onCopyMasterSummary}
              className="min-h-[38px] px-3 py-1.5 text-xs font-extrabold text-slate-950 bg-amber-400 hover:bg-amber-300 rounded-xl transition-colors cursor-pointer inline-flex items-center justify-center whitespace-nowrap"
            >
              {copiedSummaryRecently ? 'تم النسخ ✅' : 'نسخ القائمة'}
            </button>

            {!confirmingClear ? (
              <button
                type="button"
                onClick={() => setConfirmingClear(true)}
                className="min-h-[38px] px-3 py-1.5 text-xs font-bold text-rose-300 bg-rose-950/80 border border-rose-500/40 hover:bg-rose-900/80 rounded-xl transition-colors cursor-pointer inline-flex items-center justify-center whitespace-nowrap"
              >
                مسح الكل
              </button>
            ) : (
              <div className="flex items-center justify-center gap-1.5 bg-rose-950/90 border border-rose-500/50 px-2 py-1 rounded-xl">
                <span className="text-xs font-bold text-rose-200">
                  تأكيد؟
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onClearAllOrders();
                    setConfirmingClear(false);
                  }}
                  className="min-h-[30px] px-2.5 py-1 text-xs font-bold text-white bg-rose-700 hover:bg-rose-800 rounded-lg transition-colors cursor-pointer"
                >
                  نعم
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmingClear(false)}
                  className="min-h-[30px] px-2 py-1 text-xs font-semibold text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors cursor-pointer"
                >
                  إلغاء
                </button>
              </div>
            )}
          </div>
        </div>

        {/* 6-Column Financial Summary Strip (الكاش + فودافون كاش المستلم + المطلوب تحصيله كاش وفودافون كاش = الإجمالي) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 pt-2 border-t border-slate-100">
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="text-[11px] text-slate-500">إجمالي المطلوب كله</div>
            <div className="text-lg font-bold font-mono tabular-nums text-slate-900 mt-0.5">
              {financials.grandTotal} <span className="text-xs font-normal text-slate-500">ج.م</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="text-[11px] text-slate-500">الكاش المستلم فعلياً</div>
            <div className="text-lg font-bold font-mono tabular-nums text-emerald-700 mt-0.5">
              {financials.totalCashCollected} <span className="text-xs font-normal text-slate-500">ج.م</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-rose-50/80 border border-rose-200/80">
            <div className="text-[11px] text-rose-800 font-medium">فودافون كاش المستلم</div>
            <div className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-0.5">
              {financials.totalDigitalCollected} <span className="text-xs font-normal text-rose-600">ج.م</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
            <div className="text-[11px] text-slate-500">مطلوب تحصيله (كاش)</div>
            <div className="text-lg font-bold font-mono tabular-nums text-amber-800 mt-0.5">
              {financials.unpaidCashAmount} <span className="text-xs font-normal text-slate-500">ج.م</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-rose-50/60 border border-rose-200/80">
            <div className="text-[11px] text-rose-800 font-medium">مطلوب تحصيله (فودافون كاش)</div>
            <div className="text-lg font-bold font-mono tabular-nums text-rose-700 mt-0.5">
              {financials.unpaidDigitalAmount} <span className="text-xs font-normal text-rose-600">ج.م</span>
            </div>
          </div>

          <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200/80">
            <div className="text-[11px] text-amber-900 font-medium">إجمالي الباقي للطلاب</div>
            <div className="text-lg font-bold font-mono tabular-nums text-amber-900 mt-0.5">
              {financials.totalChangeToReturn} <span className="text-xs font-normal text-amber-700">ج.م</span>
            </div>
          </div>
        </div>

        {/* Supervisor Editable Vodafone Cash Number & Account Holder Name */}
        <div
          id="supervisor-vodafone-cash-box"
          className="p-3.5 rounded-xl bg-rose-50/60 border border-rose-200/80 flex flex-col md:flex-row md:items-center justify-between gap-3"
        >
          <div className="space-y-0.5 shrink-0">
            <div className="text-xs font-extrabold text-rose-900">
              📱 رقم تحويل فودافون كاش للمشرف
            </div>
            <div className="text-[11px] text-rose-800/80">
              متغير — يظهر للطلاب تلقائياً عند اختيار «فودافون كاش».
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 md:justify-end">
            <input
              id="supervisor-vodafone-number-input"
              type="tel"
              inputMode="tel"
              dir="ltr"
              aria-label="رقم فودافون كاش للتحويل"
              placeholder="010xxxxxxxx"
              value={vfNumberDraft}
              onFocus={() => setIsEditingVf(true)}
              onChange={(e) => {
                const eng = toEnglishDigits(e.target.value).replace(/[^0-9+\-\s]/g, '');
                setVfNumberDraft(eng);
                setVfSavedRecently(false);
              }}
              onBlur={() => {
                setIsEditingVf(false);
                if (vfNumberDraft.trim() !== vodafoneCashNumber || vfNameDraft.trim() !== vodafoneCashName) {
                  commitVodafoneCash(vfNumberDraft, vfNameDraft);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  setIsEditingVf(false);
                  commitVodafoneCash(vfNumberDraft, vfNameDraft);
                }
              }}
              className="w-40 sm:w-44 h-9 px-3 text-center font-mono tabular-nums text-xs sm:text-sm font-bold bg-white border border-rose-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
            <input
              id="supervisor-vodafone-name-input"
              type="text"
              aria-label="الاسم المسجل لرقم فودافون كاش"
              placeholder="اسم صاحب الرقم..."
              value={vfNameDraft}
              onFocus={() => setIsEditingVf(true)}
              onChange={(e) => {
                setVfNameDraft(e.target.value);
                setVfSavedRecently(false);
              }}
              onBlur={() => {
                setIsEditingVf(false);
                if (vfNumberDraft.trim() !== vodafoneCashNumber || vfNameDraft.trim() !== vodafoneCashName) {
                  commitVodafoneCash(vfNumberDraft, vfNameDraft);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  setIsEditingVf(false);
                  commitVodafoneCash(vfNumberDraft, vfNameDraft);
                }
              }}
              className="w-44 sm:w-52 h-9 px-3 text-xs sm:text-sm font-bold bg-white border border-rose-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-rose-500"
            />
            <button
              id="supervisor-vodafone-save-btn"
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setIsEditingVf(false);
                commitVodafoneCash(vfNumberDraft, vfNameDraft);
              }}
              className={`min-h-[36px] px-3.5 py-1.5 text-xs font-extrabold rounded-xl transition-colors whitespace-nowrap cursor-pointer ${
                vfSavedRecently
                  ? 'bg-emerald-600 text-white'
                  : 'bg-rose-700 hover:bg-rose-600 text-white'
              }`}
            >
              {vfSavedRecently ? 'تم الحفظ ✅' : 'حفظ الرقم'}
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
