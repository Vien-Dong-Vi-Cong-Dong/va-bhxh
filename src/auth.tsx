/**
 * Màn hình đăng nhập bằng Google (Google Identity Services).
 * Chỉ tài khoản có trong tab "Phân quyền" (không bị Khóa) mới vào được – máy chủ kiểm tra.
 */
import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, LockKeyhole, ShieldCheck } from 'lucide-react';
import type { Lang } from './i18n';
import logoMark from './assets/vd-mark.png';

export interface AuthUser {
  email: string;
  hoTen: string;
  vaiTro: string;
  picture?: string;
}
export interface AuthConfig {
  enabled: boolean;
  clientId: string | null;
  allowedDomain: string | null;
}

type GoogleId = {
  initialize: (o: Record<string, unknown>) => void;
  renderButton: (el: HTMLElement, o: Record<string, unknown>) => void;
  disableAutoSelect: () => void;
};
const gis = () => (window as unknown as { google?: { accounts?: { id?: GoogleId } } }).google?.accounts?.id;

let gisLoading: Promise<void> | null = null;
function loadGis(): Promise<void> {
  if (gis()) return Promise.resolve();
  if (!gisLoading) {
    gisLoading = new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://accounts.google.com/gsi/client';
      s.async = true;
      s.onload = () => resolve();
      s.onerror = () => {
        gisLoading = null;
        reject(new Error('gis'));
      };
      document.head.appendChild(s);
    });
  }
  return gisLoading;
}

export async function fetchAuth(): Promise<{ config: AuthConfig; user: AuthUser | null }> {
  const config = (await fetch('/api/auth/config').then((r) => r.json())) as AuthConfig;
  if (!config.enabled) return { config, user: null };
  const r = await fetch('/api/auth/me', { credentials: 'same-origin' });
  const j = await r.json().catch(() => ({}));
  return { config, user: r.ok ? (j.user as AuthUser) : null };
}

export async function logout() {
  try {
    gis()?.disableAutoSelect();
  } catch { /* ignore */ }
  await fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin' }).catch(() => {});
  try { sessionStorage.setItem('vd.signedOut', '1'); } catch { /* ignore */ }
  location.reload();
}

/** Phiên hết hạn / tài khoản bị khóa giữa chừng: máy chủ trả 401 auth_required → quay về màn hình đăng nhập. */
export function watchSessionExpiry(onExpired: () => void) {
  const orig = window.fetch.bind(window);
  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const res = await orig(input, init);
    if (res.status === 401) {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (/\/api\/(rpc|users)/.test(url)) onExpired();
    }
    return res;
  };
}

const TXT = {
  vi: {
    title: 'Đăng nhập',
    sub: 'Hệ thống Quản lý Bảo hiểm xã hội',
    hint: 'Dùng tài khoản Google đã được cấp quyền trong mục Phân quyền.',
    domain: (d: string) => `Chỉ chấp nhận tài khoản @${d}.`,
    loading: 'Đang kiểm tra đăng nhập…',
    verifying: 'Đang xác thực tài khoản…',
    gisFail: 'Không tải được dịch vụ đăng nhập Google. Kiểm tra kết nối mạng rồi tải lại trang.',
    noClient: 'Hệ thống chưa được cấu hình đăng nhập Google (thiếu Client ID). Vui lòng liên hệ quản trị viên.',
    secure: 'Xác thực bởi Google · Phiên được mã hóa',
    noAccess: 'Chưa có quyền? Liên hệ quản trị viên để được thêm vào danh sách phân quyền.',
    expired: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
    signedOut: 'Bạn đã đăng xuất an toàn. Hẹn gặp lại!',
    denied: (e: string) => `Tài khoản ${e} không có trong danh sách phân quyền hoặc đã bị khóa. Vui lòng liên hệ quản trị viên.`,
  },
  en: {
    title: 'Sign in',
    sub: 'Social Insurance Management System',
    hint: 'Use a Google account that has been granted access under Permissions.',
    domain: (d: string) => `Only @${d} accounts are accepted.`,
    loading: 'Checking your session…',
    verifying: 'Verifying your account…',
    gisFail: 'Could not load Google Sign-In. Check your connection and reload the page.',
    noClient: 'Google sign-in is not configured yet (missing Client ID). Please contact an administrator.',
    secure: 'Secured by Google · Encrypted session',
    noAccess: 'No access yet? Ask an administrator to add you to the permission list.',
    expired: 'Your session has expired. Please sign in again.',
    signedOut: 'You have been signed out safely. See you soon!',
    denied: (e: string) => `${e} is not on the permission list or has been locked. Please contact an administrator.`,
  },
};

export function LoginScreen({
  config,
  lang,
  theme,
  expired,
  tools,
  onSignedIn,
}: {
  config: AuthConfig;
  lang: Lang;
  theme: 'light' | 'dark';
  expired?: boolean;
  tools: React.ReactNode;
  onSignedIn: (u: AuthUser) => void;
}) {
  const t = TXT[lang];
  const btnRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string>(expired ? t.expired : '');
  const [signedOut, setSignedOut] = useState<boolean>(() => {
    try {
      const v = sessionStorage.getItem('vd.signedOut') === '1';
      sessionStorage.removeItem('vd.signedOut');
      return v;
    } catch { return false; }
  });
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    if (!config.clientId) {
      setError(t.noClient);
      return;
    }
    let alive = true;
    loadGis()
      .then(() => {
        if (!alive || !btnRef.current) return;
        const id = gis()!;
        id.initialize({
          client_id: config.clientId,
          ux_mode: 'popup',
          auto_select: false,
          cancel_on_tap_outside: true,
          hd: config.allowedDomain || undefined,
          callback: async (resp: { credential?: string }) => {
            setBusy(true);
            setError('');
            setSignedOut(false);
            try {
              const r = await fetch('/api/auth/google', {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ credential: resp.credential }),
              });
              const j = await r.json().catch(() => ({}));
              if (r.status === 403 && j.code === 'not_authorized') throw new Error(TXT[lang].denied(j.email || ''));
              if (!r.ok) throw new Error(j.error || 'HTTP ' + r.status);
              onSignedIn(j.user as AuthUser);
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
              setBusy(false);
            }
          },
        });
        btnRef.current.innerHTML = '';
        id.renderButton(btnRef.current, {
          type: 'standard',
          theme: theme === 'dark' ? 'filled_black' : 'outline',
          size: 'large',
          shape: 'pill',
          text: 'signin_with',
          logo_alignment: 'left',
          locale: lang,
          width: 320,
        });
        setReady(true);
      })
      .catch(() => alive && setError(t.gisFail));
    return () => {
      alive = false;
    };
    // Vẽ lại nút khi đổi ngôn ngữ / giao diện
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [config.clientId, lang, theme]);

  return (
    <div className="login" data-no-i18n>
      <div className="login-tools">{tools}</div>
      <div className="login-card" role="main">
        <div className="login-logo">
          <img src={logoMark} alt="Viễn Đông" />
        </div>
        <div className="login-brand">Viễn Đông</div>
        <h1>{t.title}</h1>
        <p className="login-sub">{t.sub}</p>

        <div className="login-btn-wrap">
          <div ref={btnRef} className="login-gbtn" aria-busy={!ready} />
          {!ready && !error && (
            <div className="login-wait">
              <Loader2 className="spin" /> {t.loading}
            </div>
          )}
          {busy && (
            <div className="login-wait">
              <Loader2 className="spin" /> {t.verifying}
            </div>
          )}
        </div>

        {signedOut && !error && (
          <div className="login-ok" role="status">
            <CheckCircle2 />
            <span>{t.signedOut}</span>
          </div>
        )}

        {error && (
          <div className="login-err" role="alert">
            <AlertCircle />
            <span>{error}</span>
          </div>
        )}

        <p className="login-hint">
          <LockKeyhole />
          <span>
            {t.hint}
            {config.allowedDomain ? ' ' + t.domain(config.allowedDomain) : ''}
          </span>
        </p>
        <div className="login-foot">
          <ShieldCheck /> {t.secure}
        </div>
      </div>
      <p className="login-note">{t.noAccess}</p>
      <p className="login-company">CÔNG TY CỔ PHẦN ĐẦU TƯ PHÁT TRIỂN THƯƠNG MẠI VIỄN ĐÔNG</p>
    </div>
  );
}
