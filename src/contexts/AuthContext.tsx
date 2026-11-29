import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  User,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  updateProfile,
} from 'firebase/auth';
import { auth } from '../firebase';

export type AuthStatus = 'loading' | 'unauthenticated' | 'authenticated';

interface AuthContextValue {
  user: User | null;
  status: AuthStatus;
  forcedLogoutMessage: string | null;
  clearNotices: () => void;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const SESSION_STORAGE_PREFIX = 'madar_active_session_';
const SESSION_HINT_KEY = 'madar_auth_hint';
const SID_TAG_PREFIX = 'sid:';
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const WATCH_INTERVAL_MS = 7000;

function getSessionStorageKey(uid: string): string {
  return `${SESSION_STORAGE_PREFIX}${uid}`;
}

function generateSessionId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/[^A-Za-z0-9_-]/g, '');
  }
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function readStoredSessionId(uid: string): string | null {
  try {
    const val = window.localStorage.getItem(getSessionStorageKey(uid));
    return val && SESSION_ID_PATTERN.test(val) ? val : null;
  } catch {
    return null;
  }
}

function writeStoredSessionId(uid: string, sessionId: string): void {
  try {
    window.localStorage.setItem(getSessionStorageKey(uid), sessionId);
    window.localStorage.setItem(SESSION_HINT_KEY, '1');
  } catch {
    // Ignore storage quota errors
  }
}

function clearStoredSessionId(uid?: string | null): void {
  try {
    if (uid) {
      window.localStorage.removeItem(getSessionStorageKey(uid));
    }
    window.localStorage.removeItem(SESSION_HINT_KEY);
  } catch {
    // Ignore storage errors
  }
}

function hasSessionHint(): boolean {
  try {
    return window.localStorage.getItem(SESSION_HINT_KEY) === '1';
  } catch {
    return false;
  }
}

function extractRemoteSessionId(displayName: string | null | undefined): string | null {
  if (!displayName || !displayName.startsWith(SID_TAG_PREFIX)) {
    return null;
  }
  const sid = displayName.slice(SID_TAG_PREFIX.length);
  return SESSION_ID_PATTERN.test(sid) ? sid : null;
}

export function mapFirebaseAuthError(error: unknown): string {
  const code =
    typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code || '')
      : '';

  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return 'البريد الإلكتروني أو كلمة المرور غير صحيحة. تأكد من البيانات وحاول مجدداً.';
    case 'auth/invalid-email':
      return 'صيغة البريد الإلكتروني غير صحيحة.';
    case 'auth/user-disabled':
      return 'تم تعطيل هذا الحساب. يرجى التواصل معنا عبر إنستغرام.';
    case 'auth/too-many-requests':
      return 'تم حظر المحاولات مؤقتاً بسبب كثرة المحاولات الخاطئة. انتظر قليلاً ثم أعد المحاولة.';
    case 'auth/network-request-failed':
      return 'تعذر الاتصال بالخادم. تحقق من اتصالك بالإنترنت وحاول مجدداً.';
    case 'auth/operation-not-allowed':
      return 'تسجيل الدخول بالبريد الإلكتروني وكلمة المرور غير مفعّل في إعدادات Firebase Authentication.';
    case 'auth/unauthorized-domain':
      return 'هذا النطاق غير مضاف في Authorized Domains داخل إعدادات Firebase Authentication.';
    default:
      return error instanceof Error && error.message
        ? `تعذر تسجيل الدخول: ${error.message}`
        : 'تعذر تسجيل الدخول حالياً. حاول مرة أخرى.';
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  // Show login gate instantly on first visit if there is no previous session hint
  const [status, setStatus] = useState<AuthStatus>(() =>
    hasSessionHint() ? 'loading' : 'unauthenticated'
  );
  const [forcedLogoutMessage, setForcedLogoutMessage] = useState<string | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const focusCleanupRef = useRef<(() => void) | null>(null);
  const isManualLoginInFlightRef = useRef(false);
  const activeLocalSessionRef = useRef<string | null>(null);
  const isCheckingRef = useRef(false);

  const stopSessionWatcher = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    if (focusCleanupRef.current) {
      focusCleanupRef.current();
      focusCleanupRef.current = null;
    }
  }, []);

  const forceRemoteSignOut = useCallback(
    async (uid: string, reason: string) => {
      stopSessionWatcher();
      activeLocalSessionRef.current = null;
      clearStoredSessionId(uid);
      setForcedLogoutMessage(reason);
      setUser(null);
      setStatus('unauthenticated');
      try {
        await signOut(auth);
      } catch {
        // Local state already signed out
      }
    },
    [stopSessionWatcher]
  );

  const checkRemoteSession = useCallback(
    async (uid: string, expectedSessionId: string) => {
      if (isCheckingRef.current || isManualLoginInFlightRef.current) return;
      const current = auth.currentUser;
      if (!current || current.uid !== uid) return;

      isCheckingRef.current = true;
      try {
        await current.reload();
        const refreshed = auth.currentUser;
        if (!refreshed || refreshed.uid !== uid) return;
        const remoteSid = extractRemoteSessionId(refreshed.displayName);
        const localSid = activeLocalSessionRef.current || readStoredSessionId(uid) || expectedSessionId;

        if (remoteSid && localSid && remoteSid !== localSid) {
          await forceRemoteSignOut(
            uid,
            'تم تسجيل الخروج تلقائياً من هذا الجهاز لأنه تم تسجيل الدخول بنفس الإيميل من جهاز آخر.'
          );
        }
      } catch {
        // Ignore transient network hiccups during background check
      } finally {
        isCheckingRef.current = false;
      }
    },
    [forceRemoteSignOut]
  );

  const startSessionWatcher = useCallback(
    (uid: string, localSessionId: string) => {
      stopSessionWatcher();
      activeLocalSessionRef.current = localSessionId;

      pollTimerRef.current = window.setInterval(() => {
        if (document.visibilityState === 'visible') {
          void checkRemoteSession(uid, localSessionId);
        }
      }, WATCH_INTERVAL_MS);

      const onVisibilityOrFocus = () => {
        if (document.visibilityState === 'visible') {
          void checkRemoteSession(uid, localSessionId);
        }
      };

      window.addEventListener('focus', onVisibilityOrFocus);
      document.addEventListener('visibilitychange', onVisibilityOrFocus);

      focusCleanupRef.current = () => {
        window.removeEventListener('focus', onVisibilityOrFocus);
        document.removeEventListener('visibilitychange', onVisibilityOrFocus);
      };
    },
    [checkRemoteSession, stopSessionWatcher]
  );

  useEffect(() => {
    const unsubAuth = onAuthStateChanged(auth, (firebaseUser) => {
      if (isManualLoginInFlightRef.current) {
        return;
      }

      if (!firebaseUser) {
        stopSessionWatcher();
        activeLocalSessionRef.current = null;
        clearStoredSessionId();
        setUser(null);
        setStatus('unauthenticated');
        return;
      }

      const uid = firebaseUser.uid;
      let localSid = readStoredSessionId(uid);
      const cachedRemoteSid = extractRemoteSessionId(firebaseUser.displayName);

      // Immediate mismatch detection without waiting
      if (cachedRemoteSid && (!localSid || cachedRemoteSid !== localSid)) {
        void forceRemoteSignOut(
          uid,
          'تم تسجيل الخروج من هذا الجهاز لأنه تم تسجيل الدخول بنفس الإيميل من جهاز آخر.'
        );
        return;
      }

      if (!localSid) {
        localSid = generateSessionId();
        writeStoredSessionId(uid, localSid);
      }

      const confirmedSid = localSid;
      activeLocalSessionRef.current = confirmedSid;
      setUser(firebaseUser);
      setForcedLogoutMessage(null);
      setStatus('authenticated');

      // Background sync & single-device check (never blocks initial UI render)
      void (async () => {
        try {
          await firebaseUser.reload();
          const refreshed = auth.currentUser;
          if (!refreshed || refreshed.uid !== uid) return;
          const remoteSid = extractRemoteSessionId(refreshed.displayName);
          if (remoteSid && remoteSid !== confirmedSid) {
            await forceRemoteSignOut(
              uid,
              'تم تسجيل الخروج من هذا الجهاز لأنه تم تسجيل الدخول بنفس الإيميل من جهاز آخر.'
            );
            return;
          }
          if (!remoteSid) {
            await updateProfile(refreshed, { displayName: `${SID_TAG_PREFIX}${confirmedSid}` });
          }
        } catch {
          // Ignore transient offline error
        }
        if (activeLocalSessionRef.current === confirmedSid) {
          startSessionWatcher(uid, confirmedSid);
        }
      })();
    });

    return () => {
      unsubAuth();
      stopSessionWatcher();
    };
  }, [forceRemoteSignOut, startSessionWatcher, stopSessionWatcher]);

  const loginWithEmail = useCallback(
    async (email: string, password: string) => {
      setForcedLogoutMessage(null);
      isManualLoginInFlightRef.current = true;
      stopSessionWatcher();

      try {
        const credential = await signInWithEmailAndPassword(auth, email.trim(), password);
        const uid = credential.user.uid;
        const newSessionId = generateSessionId();
        writeStoredSessionId(uid, newSessionId);
        activeLocalSessionRef.current = newSessionId;

        // Unlock the main workspace IMMEDIATELY after Auth succeeds (~250ms)
        setUser(credential.user);
        setStatus('authenticated');

        // Stamp active session ID on Firebase Auth profile in background so previous devices auto-logout
        void (async () => {
          try {
            await updateProfile(credential.user, {
              displayName: `${SID_TAG_PREFIX}${newSessionId}`,
            });
          } catch {
            // Silent fallback
          }
          if (activeLocalSessionRef.current === newSessionId) {
            startSessionWatcher(uid, newSessionId);
          }
        })();
      } catch (error) {
        setStatus('unauthenticated');
        throw new Error(mapFirebaseAuthError(error));
      } finally {
        isManualLoginInFlightRef.current = false;
      }
    },
    [startSessionWatcher, stopSessionWatcher]
  );

  const logout = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    stopSessionWatcher();
    activeLocalSessionRef.current = null;
    clearStoredSessionId(uid);
    setForcedLogoutMessage(null);
    setUser(null);
    setStatus('unauthenticated');
    await signOut(auth);
  }, [stopSessionWatcher]);

  const clearNotices = useCallback(() => {
    setForcedLogoutMessage(null);
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        status,
        forcedLogoutMessage,
        clearNotices,
        loginWithEmail,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used inside AuthProvider');
  }
  return ctx;
}
