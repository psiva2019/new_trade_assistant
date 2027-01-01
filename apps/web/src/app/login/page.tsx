"use client";

import { useEffect, useRef, useState } from "react";
import { Moon, Sun } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";

const GOOGLE_CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
  "64201390494-56499f357on65fs18t78shhqvh2g84gi.apps.googleusercontent.com";

const API_URL =
  process.env.NEXT_PUBLIC_API_URL || "https://h7nda-3000.aiccloud.online";

declare global {
  interface Window {
    google?: any;
  }
}

export default function Login() {
  const { signIn } = useAuth();
  const { isDark, palette, toggleTheme } = useTheme();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [gisReady, setGisReady] = useState(false);
  const initialized = useRef(false);
  const googleButtonRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      if (params.get("expired") === "1") setSessionExpired(true);
    }
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => setGisReady(true);
    document.head.appendChild(script);
    return () => {
      if (script.parentNode) script.parentNode.removeChild(script);
    };
  }, []);

  useEffect(() => {
    if (!gisReady || !window.google || !googleButtonRef.current || initialized.current) {
      return;
    }

    window.google.accounts.id.initialize({
      client_id: GOOGLE_CLIENT_ID,
      callback: (response: any) => {
        const credential = response.credential;
        if (!credential) {
          setError("Google sign-in did not return an ID token.");
          setLoading(false);
          return;
        }

        setLoading(true);
        setError(null);
        fetch(`${API_URL}/api/auth/google`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ credential }),
        })
          .then(async (res) => {
            if (!res.ok) {
              const text = await res.text();
              throw new Error(`Sign-in failed: ${text}`);
            }
            return res.json();
          })
          .then((data) => {
            signIn(data.token, {
              id: data.user.id,
              email: data.user.email,
              name: data.user.name,
            });
            window.location.assign("/dashboard");
          })
          .catch((err) => {
            setError(err.message);
            setLoading(false);
          });
      },
    });

    window.google.accounts.id.renderButton(googleButtonRef.current, {
      theme: isDark ? "filled_black" : "filled_blue",
      size: "large",
      shape: "pill",
      text: "signin_with",
      width: Math.min(300, googleButtonRef.current.clientWidth || 300),
    });
    initialized.current = true;
  }, [gisReady, signIn, isDark]);

  return (
    <div
      className="min-h-[100dvh] flex flex-col justify-center px-5 py-10 relative"
      style={{ backgroundColor: palette.bg }}
    >
      <button
        type="button"
        onClick={toggleTheme}
        aria-label={isDark ? "Switch to light theme" : "Switch to black theme"}
        className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1.5 text-[12px] font-bold"
        style={{
          backgroundColor: palette.surfaceAlt,
          borderColor: palette.border,
          color: palette.text,
        }}
      >
        {isDark ? <Sun className="w-3.5 h-3.5 text-amber-400" /> : <Moon className="w-3.5 h-3.5" />}
        <span>{isDark ? "Light" : "Black"}</span>
      </button>

      <div className="w-full max-w-[400px] mx-auto">
        <div className="flex flex-col items-center mb-6">
          <div
            className="w-14 h-14 rounded-2xl flex items-center justify-center text-white text-[20px] font-extrabold mb-3 shadow-lg"
            style={{ backgroundColor: palette.primary }}
          >
            BT
          </div>
          <h1 className="text-[26px] font-extrabold tracking-tight" style={{ color: palette.text }}>
            Binance Trader
          </h1>
          <p className="text-[13px] mt-1 text-center" style={{ color: palette.textSubtle }}>
            Multi-agent crypto trading assistant
          </p>
        </div>

        <div
          className="rounded-[20px] border p-5 space-y-4"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          {sessionExpired && !error && (
            <div
              className="rounded-xl border px-3.5 py-2.5 text-[12px]"
              style={{
                backgroundColor: palette.warningBg,
                borderColor: palette.warning,
                color: palette.warning,
              }}
            >
              Your session expired — please sign in again to continue.
            </div>
          )}

          {error && (
            <div
              className="rounded-xl border px-3.5 py-2.5 text-[12px]"
              style={{
                backgroundColor: palette.dangerBg,
                borderColor: palette.danger,
                color: palette.danger,
              }}
            >
              {error}
            </div>
          )}

          <div className="text-center">
            <p className="text-[13px] font-semibold" style={{ color: palette.textMuted }}>
              Sign in with your Google account
            </p>
          </div>

          <div className="min-h-11 flex justify-center">
            {gisReady ? (
              <div
                ref={googleButtonRef}
                className={loading ? "pointer-events-none opacity-50" : ""}
              />
            ) : (
              <p className="text-[12px] py-2" style={{ color: palette.textSubtle }}>
                Loading Google sign-in...
              </p>
            )}
          </div>

          <p className="text-center text-[11px]" style={{ color: palette.textSubtle }}>
            Tip: On iPhone Safari, tap Share → Add to Home Screen for full-screen app mode.
          </p>
        </div>
      </div>
    </div>
  );
}
