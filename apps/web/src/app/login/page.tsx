"use client";

import { useEffect, useState } from "react";
import { ArrowRight, Mail } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { GlossyCard } from "@/components/GlossyCard";
import { GlossyButton } from "@/components/GlossyButton";

const GOOGLE_CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
  "64201390494-56499f357on65fs18t78shhqvh2g84gi.apps.googleusercontent.com";

const API_URL =
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000";

declare global {
  interface Window {
    google?: any;
  }
}

export default function Login() {
  const { signIn } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gisReady, setGisReady] = useState(false);

  useEffect(() => {
    // Load Google Identity Services script
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.defer = true;
    script.onload = () => setGisReady(true);
    document.head.appendChild(script);
    return () => {
      document.head.removeChild(script);
    };
  }, []);

  const handleGoogleSignIn = () => {
    if (!window.google || !gisReady) {
      setError("Google sign-in is still loading. Please try again.");
      return;
    }
    setLoading(true);
    setError(null);

    window.google.accounts.id.authorize({
      client_id: GOOGLE_CLIENT_ID,
      callback: (response: any) => {
        if (response.error) {
          setError(response.error || "Google sign-in failed");
          setLoading(false);
          return;
        }
        const credential = response.credential;
        if (!credential) {
          setError("No ID token from Google.");
          setLoading(false);
          return;
        }
        // Exchange Google ID token for our JWT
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
      prompt: "select_account",
      scope: "openid email profile",
    });
  };

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 via-indigo-50 to-blue-50 flex items-center justify-center px-4">
      <GlossyCard className="w-full max-w-md p-8 md:p-12">
        <div className="text-center mb-8">
          <div className="w-16 h-16 rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-600 flex items-center justify-center mx-auto mb-4 shadow-[0_8px_24px_rgba(59,130,246,0.35)]">
            <Mail className="w-8 h-8 text-white" />
          </div>
          <h1 className="text-2xl font-bold text-gray-800">Welcome back</h1>
          <p className="text-gray-500 mt-2">Sign in to your trading dashboard</p>
        </div>

        {error && (
          <div className="bg-rose-50 border border-rose-200 rounded-xl p-4 mb-6 text-rose-700 text-sm flex items-center gap-2">
            <span>⚠️</span> {error}
          </div>
        )}

        <GlossyButton
          onClick={handleGoogleSignIn}
          disabled={loading || !gisReady}
          className="w-full mb-6"
        >
          {loading ? "Signing in..." : gisReady ? "Sign in with Google" : "Loading Google..."}
          <ArrowRight className="ml-2 w-4 h-4" />
        </GlossyButton>

        <p className="text-sm text-gray-500 text-center">
          By signing in you agree to our terms. Your API keys are encrypted and stored securely.
        </p>
      </GlossyCard>
    </div>
  );
}
