import React, { useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  Eye,
  EyeOff,
  Loader2,
  Lock,
  Mail,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../contexts/AuthContext';
import { INSTAGRAM_CONTACT_URL, INSTAGRAM_HANDLE } from '../firebase';

export const LoginGate: React.FC = () => {
  const { loginWithEmail, forcedLogoutMessage } = useAuth();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMessage(null);

    const trimmedEmail = email.trim();
    if (!trimmedEmail || !password) {
      setErrorMessage('يرجى إدخال البريد الإلكتروني وكلمة المرور.');
      return;
    }

    setIsSubmitting(true);
    try {
      await loginWithEmail(trimmedEmail, password);
    } catch (err) {
      setErrorMessage(
        err instanceof Error && err.message
          ? err.message
          : 'تعذر تسجيل الدخول. تحقق من بيانات الحساب.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      dir="rtl"
      className="min-h-screen bg-[#070A12] text-slate-100 flex flex-col justify-between px-4 py-8 sm:px-6 relative overflow-hidden"
    >
      {/* Subtle scientific grid backdrop */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-25"
        style={{
          backgroundImage:
            'radial-gradient(circle at 50% 0%, rgba(6, 182, 212, 0.22), transparent 55%), linear-gradient(to right, rgba(30, 41, 59, 0.35) 1px, transparent 1px), linear-gradient(to bottom, rgba(30, 41, 59, 0.35) 1px, transparent 1px)',
          backgroundSize: '100% 100%, 48px 48px, 48px 48px',
        }}
      />

      <header className="relative z-10 max-w-md w-full mx-auto text-center pt-4">
        <div className="font-display text-2xl sm:text-3xl font-extrabold tracking-tight text-slate-100">
          مدار البحث
        </div>
        <p className="mt-2 text-sm text-slate-400">
          محرك البحث العلمي العميق وتحميل المقالات المجانية بصيغة PDF
        </p>
      </header>

      <main className="relative z-10 max-w-md w-full mx-auto my-8">
        <div className="rounded-2xl border border-slate-800 bg-[#0C1220] p-6 sm:p-8 shadow-2xl shadow-black/50">
          <div className="mb-6">
            <h1 className="font-display text-xl font-bold text-slate-100">
              تسجيل الدخول إلى المنصة
            </h1>
            <p className="mt-1.5 text-xs text-slate-400 leading-relaxed">
              أدخل البريد الإلكتروني وكلمة المرور المخصّصين لحسابك للوصول إلى محركات البحث
              العلمية الـ 22.
            </p>
          </div>

          {forcedLogoutMessage && (
            <div className="mb-5 p-3.5 rounded-xl border border-amber-500/40 bg-amber-950/35 text-amber-200 text-xs leading-relaxed flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-400" />
              <span>{forcedLogoutMessage}</span>
            </div>
          )}

          {errorMessage && (
            <div className="mb-5 p-3.5 rounded-xl border border-rose-500/40 bg-rose-950/35 text-rose-200 text-xs leading-relaxed flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{errorMessage}</span>
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label
                htmlFor="login-email"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                البريد الإلكتروني
              </label>
              <div className="relative">
                <Mail className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-email"
                  type="email"
                  dir="ltr"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="name@example.com"
                  className="w-full pr-10 pl-3.5 py-2.5 bg-[#090E1A] border border-slate-700/80 focus:border-cyan-400 rounded-lg text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none transition-colors text-left"
                />
              </div>
            </div>

            <div>
              <label
                htmlFor="login-password"
                className="block text-xs font-semibold text-slate-300 mb-1.5"
              >
                كلمة المرور
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-500 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="login-password"
                  type={showPassword ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full pr-10 pl-10 py-2.5 bg-[#090E1A] border border-slate-700/80 focus:border-cyan-400 rounded-lg text-sm text-slate-100 placeholder:text-slate-600 focus:outline-none transition-colors text-left"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'إخفاء كلمة المرور' : 'إظهار كلمة المرور'}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-300 cursor-pointer"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={isSubmitting}
              className="w-full py-3 px-4 bg-cyan-500 hover:bg-cyan-400 disabled:bg-cyan-700 text-slate-950 font-bold text-sm rounded-lg transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              {isSubmitting ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>جاري التحقق من الحساب...</span>
                </>
              ) : (
                <span>تسجيل الدخول</span>
              )}
            </button>
          </form>

          {/* Closed registration notice — Instagram contact only */}
          <div className="mt-6 pt-5 border-t border-slate-800/90 space-y-3">
            <div className="text-xs text-slate-300 leading-relaxed">
              <span className="font-semibold text-slate-100 block mb-1">
                لا يوجد إنشاء حساب مباشر من الموقع
              </span>
              لا يمكن لأي شخص الحصول على بريد إلكتروني وكلمة مرور إلا عبر التواصل المباشر معنا
              على حساب إنستغرام الرسمي.
            </div>

            <a
              href={INSTAGRAM_CONTACT_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 px-4 rounded-lg border border-pink-500/40 bg-pink-500/10 hover:bg-pink-500/20 text-pink-200 hover:text-pink-100 text-xs font-semibold transition-colors flex items-center justify-center gap-2"
            >
              <span>تواصل معنا عبر إنستغرام للحصول على حساب</span>
              <span dir="ltr" className="font-mono text-pink-300">
                {INSTAGRAM_HANDLE}
              </span>
              <ExternalLink className="w-3.5 h-3.5 shrink-0" />
            </a>

            <div className="flex items-start gap-2 pt-1 text-[11px] text-slate-500 leading-relaxed">
              <ShieldCheck className="w-4 h-4 text-cyan-500/80 shrink-0 mt-0.5" />
              <span>
                حماية الجهاز الواحد مفعّلة: عند تسجيل الدخول بنفس الإيميل من جهاز آخر سيتم
                تسجيل الخروج تلقائياً من الجهاز الأول.
              </span>
            </div>
          </div>
        </div>
      </main>

      <footer className="relative z-10 text-center text-xs text-slate-600 pb-2">
        مدار البحث — بوابة دخول محمية عبر Firebase
      </footer>
    </div>
  );
};
