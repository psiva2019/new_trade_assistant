"use client";

import { useState } from "react";
import { ArrowRight, Mail, Lock } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { GlossyCard } from "@/components/GlossyCard";
import { GlossyButton } from "@/components/GlossyButton";

const GOOGLE_CLIENT_ID =
  process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ||
  "64201390494-56499f357on65fs18t78shhqvh2g84gi.apps.googleusercontent.com";

export default function Login() {
  const { signIn } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleGoogleSignIn = async () => {
    setLoading(true);
    setError(null);

    // Manual: open Google auth in a popup, then exchange token with our backend.
    const width = 600;
    const height = 700;
    const left = (window.screen.width - width) / 2;
    const top = (window.screen.height - height) / 2;

    const popup = window.open(
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=${GOOGLE_CLIENT_ID}&redirect_uri=http://localhost:3001/login/callback&response_type=token&scope=openid%20email%20profile`,
      "google-signin",
      `width=${width},height=${height},left=${left},top=${top}`
    );

    if (!popup) {
      setError("Popup blocked. Please allow popups for this site.");
      setLoading(false);
      return;
    }

    const poll = setInterval(() => {
      try {
        if (popup.closed) {
          clearInterval(poll);
          setLoading(false);
          return;
        }
        const url = popup.location.href;
        if (url.includes("access_token=")) {
          clearInterval(poll);
          popup.close();
          const hash = new URLSearchParams(url.split("#")[1]);
          const accessToken = hash.get("access_token");
          if (!accessToken) {
            setError("No access token from Google.");
            setLoading(false);
            return;
          }
          // Fetch user info from Google
          fetch(`https://www.googleapis.com/oauth2/v1/userinfo?alt=json&access_token=${accessToken}`)
            .then((r) => r.json())
            .then(async (profile) => {
              // Exchange Google access token for our JWT via backend
              const res = await fetch(`${process.env.NEXT_PUBLIC_API_URL || "http://localhost:3000"}/api/auth/google`, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ credential: accessToken }),
              });
              if (!res.ok) {
                const text = await res.text();
                setError(`Sign-in failed: ${text}`);
                setLoading(false);
                return;
              }
              const data = await res.json();
              signIn(data.token, { id: data.user.id, email: data.user.email, name: data.user.name });
              window.location.assign("/dashboard");
            })
            .catch((err) => {
              setError(err.message);
              setLoading(false);
            });
        }
      } catch {
        // cross-origin; keep polling until closed
      }
    }, 500);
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
          disabled={loading}
          className="w-full mb-6"
        >
          {loading ? "Signing in..." : "Sign in with Google"}
          <ArrowRight className="ml-2 w-4 h-4" />
        </GlossyButton>

        <p className="text-sm text-gray-500 text-center">
          By signing in you agree to our terms. Your API keys are encrypted and stored securely.
        </p>
      </GlossyCard>
    </div>
  );
}
