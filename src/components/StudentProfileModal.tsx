import React, { useState, useEffect } from 'react';
import { DORM_ROOMS, type DormRoom } from '../types/orders';
import {
  evaluateProfileEditCooldown,
  isOwnerAccountEmail,
  validateStudentProfileInput,
} from '../utils/emailOtpService';

interface StudentProfileModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentName: string;
  currentRoom: string;
  currentEmail: string;
  lastEditedAtMs: number | null;
  onSaveProfile: (newName: string, newRoom: DormRoom) => void;
}

export const StudentProfileModal: React.FC<StudentProfileModalProps> = ({
  isOpen,
  onClose,
  currentName,
  currentRoom,
  currentEmail,
  lastEditedAtMs,
  onSaveProfile,
}) => {
  const [nameInput, setNameInput] = useState<string>(currentName);
  const [roomInput, setRoomInput] = useState<string>(currentRoom || DORM_ROOMS[0]);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [savedSuccess, setSavedSuccess] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setNameInput(currentName);
      setRoomInput(currentRoom || DORM_ROOMS[0]);
      setErrorMsg('');
      setSavedSuccess(false);
    }
  }, [isOpen, currentName, currentRoom]);

  if (!isOpen) return null;

  const isOwner = isOwnerAccountEmail(currentEmail);
  const cooldown = evaluateProfileEditCooldown(lastEditedAtMs, Date.now(), currentEmail);
  const nextDateLabel = new Date(cooldown.nextAllowedAtMs).toLocaleDateString('ar-EG', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!cooldown.canEdit) {
      setErrorMsg(cooldown.messageAr);
      return;
    }

    const check = validateStudentProfileInput(nameInput, roomInput, DORM_ROOMS);
    if (!check.valid) {
      setErrorMsg(check.errorAr || 'يرجى كتابة الاسم ثنائي باللغة العربية واختيار رقم الغرفة.');
      return;
    }

    onSaveProfile(check.sanitizedName, check.sanitizedRoom as DormRoom);
    setErrorMsg('');
    setSavedSuccess(true);
    window.setTimeout(() => {
      onClose();
    }, 900);
  };

  return (
    <div
      id="student-profile-modal"
      role="dialog"
      aria-modal="true"
      aria-label="بيانات الطالب — الاسم والغرفة"
      dir="rtl"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 backdrop-blur-xs p-4"
      onClick={onClose}
    >
      <div
        className="w-full max-w-md rounded-2xl bg-white border border-slate-200 p-5 sm:p-6 space-y-4 shadow-2xl text-right"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <h2 className="text-base sm:text-lg font-extrabold text-slate-900">
              ⚙️ بيانات حسابك في السكن
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {isOwner
                ? 'تقدر تشوف اسمك وغرفتك وتعدلهم في أي وقت بدون انتظار أسبوع'
                : 'تقدر تشوف اسمك وغرفتك هنا وتعدلهم مرة واحدة كل أسبوع'}
            </p>
          </div>
          <button
            type="button"
            aria-label="إغلاق إعدادات الحساب"
            onClick={onClose}
            className="min-w-[36px] min-h-[36px] px-2.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Current Saved Profile Summary Box */}
        <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200/80 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 font-semibold">الاسم المسجّل حالياً:</span>
            <span className="font-extrabold text-slate-900 text-sm">
              {currentName || 'غير مسجل'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-500 font-semibold">رقم الغرفة:</span>
            <span className="font-extrabold text-amber-900 px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200">
              {currentRoom || 'غير محدد'}
            </span>
          </div>
          {currentEmail && (
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70">
              <span className="text-slate-500 font-semibold">البريد الإلكتروني:</span>
              <span dir="ltr" className="font-mono text-[11px] font-semibold text-slate-700 truncate max-w-[200px]">
                {currentEmail}
              </span>
            </div>
          )}
        </div>

        {/* Weekly Edit Cooldown Notice */}
        <div
          className={`p-3 rounded-xl border text-xs font-bold ${
            cooldown.canEdit
              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800'
              : 'bg-amber-50/80 border-amber-200 text-amber-900'
          }`}
        >
          {cooldown.canEdit ? (
            <span>✅ {cooldown.messageAr}</span>
          ) : (
            <div className="space-y-1">
              <div>⏳ {cooldown.messageAr}</div>
              <div className="text-[11px] opacity-85">
                التعديل القادم متاح بداية من: {nextDateLabel}
              </div>
            </div>
          )}
        </div>

        {/* Weekly Edit Form */}
        <form onSubmit={handleSubmit} className="space-y-3">
          <div className="space-y-1">
            <label
              htmlFor="profile-edit-name"
              className="block text-xs font-extrabold text-slate-700"
            >
              تعديل الاسم (ثنائي بالعربي فقط)
            </label>
            <input
              id="profile-edit-name"
              type="text"
              disabled={!cooldown.canEdit}
              value={nameInput}
              onChange={(e) => {
                setNameInput(e.target.value);
                setErrorMsg('');
              }}
              placeholder="مثال: أحمد محمد"
              className="w-full h-10 px-3 text-sm font-bold bg-slate-50 border border-slate-300 rounded-xl text-slate-900 disabled:opacity-55 focus:outline-none focus:ring-2 focus:ring-amber-500"
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="profile-edit-room"
              className="block text-xs font-extrabold text-slate-700"
            >
              تعديل رقم الغرفة
            </label>
            <select
              id="profile-edit-room"
              disabled={!cooldown.canEdit}
              value={DORM_ROOMS.includes(roomInput as DormRoom) ? roomInput : DORM_ROOMS[0]}
              onChange={(e) => {
                setRoomInput(e.target.value);
                setErrorMsg('');
              }}
              className="w-full h-10 px-3 text-sm font-bold bg-slate-50 border border-slate-300 rounded-xl text-slate-900 disabled:opacity-55 focus:outline-none focus:ring-2 focus:ring-amber-500 cursor-pointer"
            >
              {DORM_ROOMS.map((room) => (
                <option key={room} value={room}>
                  {room}
                </option>
              ))}
            </select>
          </div>

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-bold text-rose-700">
              {errorMsg}
            </div>
          )}

          {savedSuccess && (
            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-bold text-emerald-700">
              تم تحديث اسمك وغرفتك بنجاح ✅
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-1">
            <button
              id="profile-edit-save-btn"
              type="submit"
              disabled={!cooldown.canEdit}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-amber-400 hover:bg-amber-300 disabled:opacity-45 disabled:cursor-not-allowed text-slate-950 text-sm font-extrabold transition-colors cursor-pointer"
            >
              حفظ التعديلات
            </button>
            <button
              type="button"
              onClick={onClose}
              className="min-h-[42px] px-4 py-2 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-sm font-bold transition-colors cursor-pointer"
            >
              إغلاق
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
