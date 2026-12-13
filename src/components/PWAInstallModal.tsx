import React from 'react';

interface PWAInstallModalProps {
  isOpen: boolean;
  onClose: () => void;
  isInstallable: boolean;
  onTriggerNativeInstall: () => Promise<boolean>;
}

export const PWAInstallModal: React.FC<PWAInstallModalProps> = ({
  isOpen,
  onClose,
  isInstallable,
  onTriggerNativeInstall,
}) => {
  if (!isOpen) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="تثبيت تطبيق طلبات السكن على الموبايل"
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        dir="rtl"
        className="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 shadow-2xl space-y-4"
      >
        <div className="flex items-center justify-between pb-3 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <img
              src="/assets/aistudio/image_ed84b54b.png"
              alt="أيقونة طلبات السكن"
              referrerPolicy="no-referrer"
              className="w-10 h-10 rounded-xl object-cover border border-amber-400/30 shrink-0"
            />
            <div>
              <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
                تثبيت تطبيق طلبات السكن (PWA)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                يفتح مباشرة من الشاشة الرئيسية كأي تطبيق أصلي وبدون ملفات خارجية
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] px-3 text-xs font-bold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200 rounded-xl transition-colors cursor-pointer shrink-0"
          >
            إغلاق
          </button>
        </div>

        <div className="space-y-3 text-xs sm:text-sm text-slate-700 leading-relaxed">
          {isInstallable && (
            <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 space-y-2.5">
              <div className="font-extrabold text-emerald-950">
                1. تثبيت فوري بضغطة واحدة:
              </div>
              <p className="text-xs text-emerald-900">
                متصفحك يدعم التثبيت المباشر — اضغط الزر بالأسفل لإضافة التطبيق فوراً على شاشة جهازك.
              </p>
              <button
                id="pwa-direct-install-btn"
                type="button"
                onClick={async () => {
                  const accepted = await onTriggerNativeInstall();
                  if (accepted) onClose();
                }}
                className="w-full min-h-[44px] px-4 py-2.5 text-xs sm:text-sm font-extrabold text-white bg-emerald-700 hover:bg-emerald-800 rounded-xl transition-colors cursor-pointer"
              >
                تثبيت التطبيق على الشاشة الرئيسية الآن
              </button>
            </div>
          )}

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="font-extrabold text-slate-900">
              📱 على أندرويد (Google Chrome):
            </div>
            <p className="text-xs text-slate-600">
              اضغط على قائمة المتصفح <strong dir="ltr">(⋮)</strong> في الأعلى ثم اختر{' '}
              <strong>«تثبيت التطبيق»</strong> أو <strong>«إضافة إلى الشاشة الرئيسية»</strong>.
            </p>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
            <div className="font-extrabold text-slate-900">
              🍏 على آيفون (Safari):
            </div>
            <p className="text-xs text-slate-600">
              اضغط على زر المشاركة <strong>(Share)</strong> بالأسفل ثم اختر{' '}
              <strong>«إضافة إلى الشاشة الرئيسية (Add to Home Screen)»</strong>.
            </p>
          </div>

        </div>

        <div className="pt-1 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="min-h-[40px] px-5 py-2 text-xs font-bold text-white bg-slate-900 hover:bg-slate-800 rounded-xl transition-colors cursor-pointer"
          >
            تمام
          </button>
        </div>
      </div>
    </div>
  );
};
