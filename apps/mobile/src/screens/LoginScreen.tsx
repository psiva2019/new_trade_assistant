import { useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from "react-native";
import type { Palette } from "../theme";
import { apiGet, DEFAULT_API_URL, exchangeGoogleToken, redeemPairCode, setApiUrl, setToken } from "../api";

interface Props {
  palette: Palette;
  initialApiUrl: string;
  onAuthenticated: (apiUrl: string) => void;
}

export function LoginScreen({ palette, initialApiUrl, onAuthenticated }: Props) {
  const [apiUrl, setApiUrlInput] = useState(initialApiUrl || DEFAULT_API_URL);
  const [pairCode, setPairCode] = useState("");
  const [jwtToken, setJwtToken] = useState("");
  const [googleIdToken, setGoogleIdToken] = useState("");
  const [mode, setMode] = useState<"pair" | "jwt" | "google">("pair");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleConnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const cleanedUrl = await setApiUrl(apiUrl);
      if (mode === "pair") {
        const code = pairCode.replace(/\D/g, "");
        if (code.length !== 6) throw new Error("Enter the 6-digit pairing code from Web Settings");
        await redeemPairCode(code);
      } else if (mode === "google") {
        if (!googleIdToken.trim()) throw new Error("Paste a Google ID token first");
        await exchangeGoogleToken(googleIdToken.trim());
      } else {
        if (!jwtToken.trim()) throw new Error("Paste your JWT session token first");
        await setToken(jwtToken.trim());
        // Verify token works against the server
        await apiGet("/api/settings");
      }
      onAuthenticated(cleanedUrl);
    } catch (err: any) {
      setError(err?.message ?? "Sign-in failed");
    } finally {
      setBusy(false);
    }
  };

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: palette.bg }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <View style={styles.brand}>
          <View style={[styles.logo, { backgroundColor: palette.primary }]}>
            <Text style={styles.logoText}>BT</Text>
          </View>
          <Text style={[styles.title, { color: palette.text }]}>Binance Trader</Text>
          <Text style={[styles.subtitle, { color: palette.textSubtle }]}>
            Multi-agent crypto trading assistant for iPhone
          </Text>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: palette.surface, borderColor: palette.border },
          ]}
        >
          <Text style={[styles.label, { color: palette.textSubtle }]}>API Server URL</Text>
          <TextInput
            value={apiUrl}
            onChangeText={setApiUrlInput}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={DEFAULT_API_URL}
            placeholderTextColor={palette.textSubtle}
            style={[
              styles.input,
              {
                backgroundColor: palette.inputBg,
                borderColor: palette.border,
                color: palette.text,
              },
            ]}
          />

          <View style={[styles.segmented, { backgroundColor: palette.surfaceAlt, borderColor: palette.border }]}>
            {(["pair", "jwt", "google"] as const).map((tab) => {
              const active = mode === tab;
              return (
                <TouchableOpacity
                  key={tab}
                  onPress={() => {
                    setMode(tab);
                    setError(null);
                  }}
                  style={[
                    styles.segmentBtn,
                    active && { backgroundColor: palette.primary },
                  ]}
                >
                  <Text
                    style={{
                      fontSize: 12,
                      fontWeight: "600",
                      color: active ? palette.primaryText : palette.textMuted,
                    }}
                  >
                    {tab === "pair" ? "6-Digit Code" : tab === "jwt" ? "Session JWT" : "Google ID"}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>

          {mode === "pair" ? (
            <>
              <Text style={[styles.label, { color: palette.textSubtle }]}>
                6-Digit Link Code (from Web Settings)
              </Text>
              <TextInput
                value={pairCode}
                onChangeText={(v) => setPairCode(v.replace(/\D/g, "").slice(0, 6))}
                keyboardType="number-pad"
                maxLength={6}
                placeholder="123456"
                placeholderTextColor={palette.textSubtle}
                style={[
                  styles.input,
                  {
                    backgroundColor: palette.inputBg,
                    borderColor: palette.border,
                    color: palette.text,
                    fontSize: 24,
                    fontWeight: "800",
                    textAlign: "center",
                    letterSpacing: 8,
                    paddingVertical: 14,
                  },
                ]}
              />
              <Text style={[styles.hint, { color: palette.textSubtle }]}>
                On the web dashboard, open Settings → Link iPhone App to generate a 6-digit code (valid for 5 minutes).
              </Text>
            </>
          ) : mode === "jwt" ? (
            <>
              <Text style={[styles.label, { color: palette.textSubtle }]}>
                Session JWT (from web dashboard)
              </Text>
              <TextInput
                value={jwtToken}
                onChangeText={setJwtToken}
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                numberOfLines={3}
                placeholder="Paste token from localStorage.getItem('token')"
                placeholderTextColor={palette.textSubtle}
                style={[
                  styles.input,
                  styles.textarea,
                  {
                    backgroundColor: palette.inputBg,
                    borderColor: palette.border,
                    color: palette.text,
                  },
                ]}
              />
              <Text style={[styles.hint, { color: palette.textSubtle }]}>
                Tip: Sign in on h7nda-3001.aiccloud.online, open DevTools console, run copy(localStorage.getItem('token')), and paste here. Stored securely in iOS Keychain.
              </Text>
            </>
          ) : (
            <>
              <Text style={[styles.label, { color: palette.textSubtle }]}>Google ID Token</Text>
              <TextInput
                value={googleIdToken}
                onChangeText={setGoogleIdToken}
                autoCapitalize="none"
                autoCorrect={false}
                multiline
                numberOfLines={3}
                placeholder="Paste Google OAuth id_token credential"
                placeholderTextColor={palette.textSubtle}
                style={[
                  styles.input,
                  styles.textarea,
                  {
                    backgroundColor: palette.inputBg,
                    borderColor: palette.border,
                    color: palette.text,
                  },
                ]}
              />
            </>
          )}

          {error && (
            <View style={[styles.errorBox, { backgroundColor: palette.dangerBg, borderColor: palette.danger }]}>
              <Text style={{ color: palette.danger, fontSize: 12 }}>{error}</Text>
            </View>
          )}

          <TouchableOpacity
            onPress={handleConnect}
            disabled={busy}
            style={[styles.primaryBtn, { backgroundColor: palette.primary, opacity: busy ? 0.7 : 1 }]}
          >
            {busy ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Text style={styles.primaryBtnText}>Connect &amp; Sign In</Text>
            )}
          </TouchableOpacity>
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { flexGrow: 1, justifyContent: "center", padding: 20 },
  brand: { alignItems: "center", marginBottom: 24 },
  logo: {
    width: 56,
    height: 56,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 12,
  },
  logoText: { color: "#fff", fontSize: 20, fontWeight: "800" },
  title: { fontSize: 26, fontWeight: "800", letterSpacing: -0.3 },
  subtitle: { fontSize: 13, marginTop: 4, textAlign: "center" },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  label: { fontSize: 11, fontWeight: "700", textTransform: "uppercase", letterSpacing: 0.6 },
  input: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 13,
  },
  textarea: { minHeight: 74, textAlignVertical: "top" },
  hint: { fontSize: 11, lineHeight: 16 },
  segmented: {
    flexDirection: "row",
    borderRadius: 12,
    borderWidth: 1,
    padding: 3,
    gap: 4,
    marginTop: 4,
  },
  segmentBtn: {
    flex: 1,
    paddingVertical: 8,
    borderRadius: 9,
    alignItems: "center",
  },
  errorBox: {
    borderWidth: 1,
    borderRadius: 10,
    padding: 10,
  },
  primaryBtn: {
    borderRadius: 12,
    paddingVertical: 13,
    alignItems: "center",
    marginTop: 4,
  },
  primaryBtnText: { color: "#fff", fontSize: 15, fontWeight: "700" },
});
