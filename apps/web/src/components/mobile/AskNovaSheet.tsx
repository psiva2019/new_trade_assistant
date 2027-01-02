"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  AudioLines,
  Check,
  Copy,
  FileText,
  Loader2,
  Mic,
  MicOff,
  Minus,
  RotateCcw,
  Send,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { apiDelete, apiGet, apiPost } from "@/lib/api";
import type { Palette } from "@/lib/theme";
import { InfoTip } from "./InfoTip";

export interface ChatMessageItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  input_mode?: "text" | "voice";
  model?: string | null;
  sources?: string[];
  latency_ms?: number | null;
  total_tokens?: number | null;
  created_at?: string;
}

export interface NovaBackgroundStatus {
  sending: boolean;
  listening: boolean;
  speaking: boolean;
  hasUnread: boolean;
  elapsedSec: number;
}

interface AskNovaSheetProps {
  open: boolean;
  minimized: boolean;
  onMinimize: () => void;
  onClose: () => void;
  onStatusChange?: (status: NovaBackgroundStatus) => void;
  palette: Palette;
}

const DEFAULT_QUICK_PROMPTS = [
  "Why no entries in the last 10 hours?",
  "Show my open and pending positions",
  "Summarize my recent PnL and closed trades",
  "Any recent alerts, errors, or SL hits?",
  "What did the AI agents decide recently?",
  "Are any market events pausing trading?",
];

function stripForSpeech(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/_([^_]+)_/g, "$1")
    .replace(/^#+\s+/gm, "")
    .replace(/^[-*•]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function getSpeechRecognitionCtor(): (new () => any) | null {
  if (typeof window === "undefined") return null;
  const w = window as any;
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

/**
 * Copy text to clipboard with textarea fallback so copy works reliably on iOS Safari.
 */
async function copyToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // fall through to legacy fallback
    }
  }
  if (typeof document === "undefined") return false;
  try {
    const el = document.createElement("textarea");
    el.value = text;
    el.setAttribute("readonly", "");
    el.style.position = "fixed";
    el.style.left = "-9999px";
    el.style.opacity = "0";
    document.body.appendChild(el);
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}

function formatTimeShort(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/**
 * Lightweight inline formatter for **bold** and `code` inside assistant bubbles.
 */
function renderInlineMarkdown(text: string, isUser: boolean, palette: Palette) {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return parts.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={idx} className="font-extrabold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={idx}
          className="px-1 py-0.5 rounded text-[12px] font-mono"
          style={{
            backgroundColor: isUser ? "rgba(255,255,255,0.2)" : palette.surfaceAlt,
            color: isUser ? "#fff" : palette.text,
          }}
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={idx}>{part}</span>;
  });
}

export function AskNovaSheet({
  open,
  minimized,
  onMinimize,
  onClose,
  onStatusChange,
  palette,
}: AskNovaSheetProps) {
  const [messages, setMessages] = useState<ChatMessageItem[]>([]);
  const [quickPrompts, setQuickPrompts] = useState<string[]>(DEFAULT_QUICK_PROMPTS);
  const [assistantTitle, setAssistantTitle] = useState("Ask Nova");
  const [aiConfigured, setAiConfigured] = useState<boolean | null>(null);
  const [activeModel, setActiveModel] = useState<string | null>(null);
  const [dedicatedModel, setDedicatedModel] = useState(false);
  const [input, setInput] = useState("");
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [sending, setSending] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const [hasUnread, setHasUnread] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Copy feedback
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [copiedAll, setCopiedAll] = useState(false);

  // Voice states
  const [voiceMode, setVoiceMode] = useState(false);
  const [autoSpeak, setAutoSpeak] = useState(true);
  const [listening, setListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState("");
  const [speakingId, setSpeakingId] = useState<string | null>(null);
  const [speechSupported, setSpeechSupported] = useState(true);

  const recognitionRef = useRef<any>(null);
  const startingMicRef = useRef(false);
  const transcriptRef = useRef("");
  const scrollEndRef = useRef<HTMLDivElement | null>(null);
  const loadedOnceRef = useRef(false);
  const voiceModeRef = useRef(voiceMode);
  const autoSpeakRef = useRef(autoSpeak);
  const openRef = useRef(open);
  const minimizedRef = useRef(minimized);

  useEffect(() => {
    voiceModeRef.current = voiceMode;
  }, [voiceMode]);

  useEffect(() => {
    autoSpeakRef.current = autoSpeak;
  }, [autoSpeak]);

  useEffect(() => {
    openRef.current = open;
    minimizedRef.current = minimized;
    if (open && !minimized) {
      setHasUnread(false);
    }
  }, [open, minimized]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      setSpeechSupported(Boolean(getSpeechRecognitionCtor()));
    }
  }, []);

  // Elapsed timer while Nova is thinking (great feedback when minimized or waiting on thinking models)
  useEffect(() => {
    if (!sending) {
      setElapsedSec(0);
      return;
    }
    const started = Date.now();
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [sending]);

  // Publish live background status to dashboard floating pill
  useEffect(() => {
    onStatusChange?.({
      sending,
      listening,
      speaking: Boolean(speakingId),
      hasUnread,
      elapsedSec,
    });
  }, [sending, listening, speakingId, hasUnread, elapsedSec, onStatusChange]);

  const stopSpeaking = useCallback(() => {
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
    setSpeakingId(null);
  }, []);

  const speakText = useCallback(
    (text: string, id: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      stopSpeaking();
      const cleaned = stripForSpeech(text);
      if (!cleaned) return;
      try {
        const utter = new SpeechSynthesisUtterance(cleaned);
        utter.rate = 1.03;
        utter.pitch = 1.0;
        utter.onend = () => setSpeakingId((cur) => (cur === id ? null : cur));
        utter.onerror = () => setSpeakingId((cur) => (cur === id ? null : cur));
        setSpeakingId(id);
        window.speechSynthesis.speak(utter);
      } catch {
        setSpeakingId(null);
      }
    },
    [stopSpeaking]
  );

  const teardownRecognition = useCallback((abortFirst = false) => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      rec.onstart = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        if (abortFirst && typeof rec.abort === "function") {
          rec.abort();
        } else if (typeof rec.stop === "function") {
          rec.stop();
        }
      } catch {
        // ignore
      }
    }
    startingMicRef.current = false;
  }, []);

  const stopListening = useCallback(() => {
    const spoken = transcriptRef.current.trim();
    const hadRec = Boolean(recognitionRef.current);
    if (hadRec && spoken) {
      // Let onend fire naturally so spoken transcript is delivered
      try {
        recognitionRef.current.stop();
      } catch {
        teardownRecognition(true);
      }
    } else {
      teardownRecognition(true);
      setListening(false);
      setInterimTranscript("");
    }
  }, [teardownRecognition]);

  // Load history the first time Nova opens; keep state alive across minimize/restore!
  useEffect(() => {
    if (!open) {
      // Only stop voice when truly closed (not minimized)
      if (!minimized) {
        stopListening();
        stopSpeaking();
        setVoiceMode(false);
      }
      return;
    }
    if (loadedOnceRef.current) return;
    loadedOnceRef.current = true;
    let cancelled = false;
    setLoadingHistory(true);
    setError(null);
    Promise.all([
      apiGet("/api/chat/info").catch(() => null),
      apiGet("/api/chat/history?limit=40"),
    ])
      .then(([info, hist]) => {
        if (cancelled) return;
        if (info?.assistantTitle) setAssistantTitle(info.assistantTitle);
        if (Array.isArray(info?.quickPrompts) && info.quickPrompts.length > 0) {
          setQuickPrompts(info.quickPrompts);
        }
        if (typeof info?.aiConfigured === "boolean") setAiConfigured(info.aiConfigured);
        if (typeof info?.model === "string") setActiveModel(info.model);
        if (typeof info?.dedicatedModel === "boolean") setDedicatedModel(info.dedicatedModel);
        setMessages(Array.isArray(hist?.messages) ? hist.messages : []);
      })
      .catch((err: any) => {
        loadedOnceRef.current = false;
        if (!cancelled) setError(err?.message ?? "Failed to load chat history");
      })
      .finally(() => {
        if (!cancelled) setLoadingHistory(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, minimized, stopListening, stopSpeaking]);

  useEffect(() => {
    if (!open || minimized) return;
    scrollEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending, open, minimized]);

  const handleCopyMessage = useCallback(async (id: string, text: string) => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 1800);
    }
  }, []);

  const handleCopyAll = useCallback(async () => {
    if (messages.length === 0) return;
    const transcript = messages
      .map((m) => `${m.role === "user" ? "You" : "Nova"}:\n${m.content}`)
      .join("\n\n---\n\n");
    const ok = await copyToClipboard(transcript);
    if (ok) {
      setCopiedAll(true);
      window.setTimeout(() => setCopiedAll(false), 1800);
    }
  }, [messages]);

  const sendMessage = useCallback(
    async (rawText: string, mode: "text" | "voice" = "text") => {
      const text = rawText.trim();
      if (!text || sending) return;
      setError(null);
      setInput("");
      setInterimTranscript("");
      stopSpeaking();

      const tempId = `temp-${Date.now()}`;
      setMessages((prev) => [
        ...prev,
        {
          id: tempId,
          role: "user",
          content: text,
          input_mode: mode,
          created_at: new Date().toISOString(),
        },
      ]);
      setSending(true);

      const wantVoiceReply = mode === "voice" || voiceModeRef.current;
      const isTransientFetchError = (err: any) => {
        const m = String(err?.message ?? "").toLowerCase();
        return m.includes("load failed") || m.includes("failed to fetch") || m.includes("networkerror");
      };

      try {
        let res: any;
        try {
          res = await apiPost("/api/chat/message", {
            message: text,
            inputMode: mode,
            voiceReply: wantVoiceReply,
          });
        } catch (firstErr: any) {
          if (!isTransientFetchError(firstErr)) throw firstErr;
          await new Promise((r) => window.setTimeout(r, 1200));
          res = await apiPost("/api/chat/message", {
            message: text,
            inputMode: mode,
            voiceReply: wantVoiceReply,
          });
        }

        const userMsg: ChatMessageItem = res.userMessage;
        const assistantMsg: ChatMessageItem = res.message;

        setMessages((prev) => [
          ...prev.filter((m) => m.id !== tempId),
          userMsg,
          assistantMsg,
        ]);

        if (minimizedRef.current || !openRef.current) {
          setHasUnread(true);
        }

        if (
          (mode === "voice" || voiceModeRef.current) &&
          autoSpeakRef.current &&
          assistantMsg?.content
        ) {
          speakText(assistantMsg.content, assistantMsg.id);
        }
      } catch (err: any) {
        const rawMsg = String(err?.message ?? "Nova could not respond right now");
        const friendly = isTransientFetchError(err)
          ? "Connection dropped (Load failed). Try a faster dedicated Nova model in Settings or tap Re-ask."
          : rawMsg;
        setError(friendly);
        setMessages((prev) => prev.filter((m) => m.id !== tempId));
      } finally {
        setSending(false);
      }
    },
    [sending, speakText, stopSpeaking]
  );

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setError("Voice input is not supported in this browser. Try Chrome or iOS Safari.");
      return;
    }
    if (startingMicRef.current) return;
    startingMicRef.current = true;

    stopSpeaking();
    teardownRecognition(true);
    setError(null);
    transcriptRef.current = "";
    setInterimTranscript("");

    // Short delay lets iOS Safari release the previous audio/speech session cleanly
    window.setTimeout(() => {
      if (!openRef.current) {
        startingMicRef.current = false;
        return;
      }
      const recognition = new Ctor();
      recognition.lang = "en-US";
      recognition.interimResults = true;
      recognition.continuous = false;
      recognition.maxAlternatives = 1;

      recognition.onstart = () => {
        startingMicRef.current = false;
        setListening(true);
      };

      recognition.onresult = (event: any) => {
        let finalChunk = "";
        let interimChunk = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const res = event.results[i];
          const piece = res?.[0]?.transcript ?? "";
          if (res.isFinal) {
            finalChunk += piece;
          } else {
            interimChunk += piece;
          }
        }
        if (finalChunk) {
          transcriptRef.current = `${transcriptRef.current} ${finalChunk}`.trim();
        }
        setInterimTranscript(`${transcriptRef.current} ${interimChunk}`.trim());
      };

      recognition.onerror = (event: any) => {
        const code = event?.error ?? "unknown";
        if (code !== "aborted" && code !== "no-speech") {
          setError(`Mic error: ${code}. Tap the mic again to retry.`);
        }
        teardownRecognition(false);
        setListening(false);
      };

      recognition.onend = () => {
        const spoken = transcriptRef.current.trim();
        teardownRecognition(false);
        setListening(false);
        setInterimTranscript("");
        if (spoken) {
          void sendMessage(spoken, "voice");
        }
      };

      recognitionRef.current = recognition;
      try {
        recognition.start();
      } catch (err: any) {
        teardownRecognition(true);
        setListening(false);
        setError(err?.message ?? "Could not start microphone. Tap again.");
      }
    }, 180);
  }, [sendMessage, stopSpeaking, teardownRecognition]);

  const handleClear = async () => {
    if (messages.length === 0) return;
    stopSpeaking();
    try {
      await apiDelete("/api/chat/history");
      setMessages([]);
      setHasUnread(false);
      setError(null);
    } catch (err: any) {
      setError(err?.message ?? "Failed to clear chat history");
    }
  };

  // Stay mounted when minimized so background requests & TTS never get canceled!
  const visible = open && !minimized;
  if (!visible) return null;

  const modelTag = activeModel
    ? `${activeModel}${dedicatedModel ? " (dedicated)" : ""}`
    : null;

  const statusLabel = listening
    ? "Listening..."
    : sending
      ? `Checking DB & logs... ${elapsedSec}s`
      : speakingId
        ? "Speaking..."
        : aiConfigured === false
          ? "Live DB mode"
          : modelTag
            ? `Ready · ${modelTag}`
            : "Ready";

  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant");

  return (
    <div
      className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/65 backdrop-blur-sm"
      onClick={onMinimize}
    >
      <div
        className="w-full max-w-[540px] h-[88dvh] sm:h-[78dvh] rounded-t-[24px] sm:rounded-[24px] border flex flex-col overflow-hidden shadow-2xl"
        style={{ backgroundColor: palette.bg, borderColor: palette.border }}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <header
          className="shrink-0 px-3.5 py-3 border-b flex items-center justify-between gap-2"
          style={{ backgroundColor: palette.surface, borderColor: palette.border }}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div
              className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                listening || speakingId || sending ? "animate-pulse" : ""
              }`}
              style={{
                background: "linear-gradient(135deg, #2563eb 0%, #7c3aed 100%)",
                color: "#fff",
              }}
            >
              <Sparkles className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-[14px] font-extrabold truncate" style={{ color: palette.text }}>
                  {assistantTitle}
                </h2>
                <InfoTip
                  title={assistantTitle}
                  description="Your built-in read-only text & voice assistant. Tap Minimize (–) to keep Nova working in the background while you browse tabs. Tap Copy on any message (or Copy All in the header) to share requests & responses."
                  palette={palette}
                />
              </div>
              <div className="text-[10px] font-semibold flex items-center gap-1.5" style={{ color: palette.textSubtle }}>
                <span
                  className="w-1.5 h-1.5 rounded-full inline-block"
                  style={{
                    backgroundColor: listening
                      ? palette.danger
                      : sending
                        ? palette.warning
                        : palette.success,
                  }}
                />
                <span className="truncate">{statusLabel}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => {
                if (speakingId) stopSpeaking();
                setAutoSpeak((v) => !v);
              }}
              aria-label={autoSpeak ? "Mute voice replies" : "Unmute voice replies"}
              title={autoSpeak ? "Voice replies ON" : "Voice replies OFF"}
              className="p-1.5 rounded-xl border transition active:scale-95"
              style={{
                backgroundColor: autoSpeak ? palette.surfaceAccent : palette.surfaceAlt,
                borderColor: autoSpeak ? palette.primary : palette.border,
                color: autoSpeak ? palette.primary : palette.textSubtle,
              }}
            >
              {autoSpeak ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => {
                stopSpeaking();
                stopListening();
                setVoiceMode((v) => !v);
              }}
              aria-label={voiceMode ? "Switch to text chat" : "Switch to voice chat"}
              title={voiceMode ? "Text chat" : "Voice chat"}
              className="inline-flex items-center gap-1 px-2 py-1.5 rounded-xl border text-[11px] font-bold transition active:scale-95"
              style={{
                backgroundColor: voiceMode ? palette.primary : palette.surfaceAlt,
                borderColor: voiceMode ? palette.primary : palette.border,
                color: voiceMode ? "#fff" : palette.text,
              }}
            >
              <AudioLines className="w-3.5 h-3.5" />
              <span className="hidden xs:inline">{voiceMode ? "Chat" : "Voice"}</span>
            </button>

            {messages.length > 0 && (
              <button
                type="button"
                onClick={() => void handleCopyAll()}
                aria-label="Copy full chat transcript"
                title={copiedAll ? "Copied all!" : "Copy full chat"}
                className="p-1.5 rounded-xl border transition active:scale-95"
                style={{
                  backgroundColor: copiedAll ? palette.successBg : palette.surfaceAlt,
                  borderColor: copiedAll ? palette.success : palette.border,
                  color: copiedAll ? palette.success : palette.textSubtle,
                }}
              >
                {copiedAll ? <Check className="w-3.5 h-3.5" /> : <FileText className="w-3.5 h-3.5" />}
              </button>
            )}

            <button
              type="button"
              onClick={() => void handleClear()}
              aria-label="Clear chat history"
              title="Clear history"
              className="p-1.5 rounded-xl border transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.textSubtle,
              }}
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onMinimize}
              aria-label="Minimize Ask Nova to background"
              title="Minimize to background"
              className="p-1.5 rounded-xl border transition active:scale-95"
              style={{
                backgroundColor: palette.surfaceAlt,
                borderColor: palette.border,
                color: palette.text,
              }}
            >
              <Minus className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={onClose}
              aria-label="Close Ask Nova"
              title="Close"
              className="p-1.5 rounded-xl transition active:scale-95"
              style={{ color: palette.textSubtle }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Voice Chat Mode (Hands-free Orb) */}
        {voiceMode ? (
          <div className="flex-1 flex flex-col items-center justify-between px-6 py-8 text-center">
            <div className="space-y-1.5 max-w-[360px]">
              <p className="text-[12px] font-bold uppercase tracking-wider" style={{ color: palette.primary }}>
                Voice Mode
              </p>
              <p className="text-[14px] font-semibold" style={{ color: palette.text }}>
                {listening
                  ? "Go ahead, I'm listening..."
                  : sending
                    ? `Reviewing your tables and logs... ${elapsedSec}s`
                    : speakingId
                      ? "Nova is speaking..."
                      : "Tap the orb to talk to Nova"}
              </p>
              {interimTranscript && (
                <p className="text-[13px] pt-2 italic" style={{ color: palette.textMuted }}>
                  “{interimTranscript}”
                </p>
              )}
            </div>

            <button
              type="button"
              disabled={sending}
              onClick={() => {
                if (listening) {
                  stopListening();
                } else if (speakingId) {
                  stopSpeaking();
                } else {
                  startListening();
                }
              }}
              className={`relative w-36 h-36 rounded-full flex items-center justify-center shadow-2xl transition active:scale-95 disabled:opacity-60 ${
                listening || speakingId ? "scale-105" : ""
              }`}
              style={{
                background: listening
                  ? "radial-gradient(circle at 30% 30%, #fb7185, #7c3aed 65%, #1d4ed8)"
                  : speakingId
                    ? "radial-gradient(circle at 30% 30%, #34d399, #2563eb 65%, #4f46e5)"
                    : "radial-gradient(circle at 30% 30%, #60a5fa, #3b82f6 55%, #7c3aed)",
              }}
            >
              {(listening || speakingId) && (
                <span className="absolute inset-0 rounded-full animate-ping opacity-30 bg-white" />
              )}
              {sending ? (
                <Loader2 className="w-12 h-12 text-white animate-spin" />
              ) : listening ? (
                <Square className="w-10 h-10 text-white fill-white" />
              ) : speakingId ? (
                <AudioLines className="w-12 h-12 text-white" />
              ) : (
                <Mic className="w-12 h-12 text-white" />
              )}
            </button>

            <div className="w-full max-w-[400px] space-y-3">
              {!speechSupported && (
                <p className="text-[11px]" style={{ color: palette.warning }}>
                  Speech recognition is not supported in this browser. Use text chat or open in Chrome / iOS Safari.
                </p>
              )}
              {lastAssistant && (
                <div
                  className="rounded-2xl border p-3.5 text-left max-h-[160px] overflow-y-auto"
                  style={{ backgroundColor: palette.surface, borderColor: palette.border }}
                >
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <span className="text-[10px] font-bold uppercase" style={{ color: palette.primary }}>
                      Last Reply
                    </span>
                    <div className="flex items-center gap-2.5">
                      <button
                        type="button"
                        onClick={() => void handleCopyMessage(lastAssistant.id, lastAssistant.content)}
                        className="text-[11px] font-bold inline-flex items-center gap-1"
                        style={{ color: copiedId === lastAssistant.id ? palette.success : palette.textSubtle }}
                      >
                        {copiedId === lastAssistant.id ? (
                          <>
                            <Check className="w-3 h-3" /> Copied
                          </>
                        ) : (
                          <>
                            <Copy className="w-3 h-3" /> Copy
                          </>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          speakingId === lastAssistant.id
                            ? stopSpeaking()
                            : speakText(lastAssistant.content, lastAssistant.id)
                        }
                        className="text-[11px] font-bold inline-flex items-center gap-1"
                        style={{ color: palette.primary }}
                      >
                        {speakingId === lastAssistant.id ? (
                          <>
                            <Square className="w-3 h-3 fill-current" /> Stop
                          </>
                        ) : (
                          <>
                            <Volume2 className="w-3.5 h-3.5" /> Replay
                          </>
                        )}
                      </button>
                    </div>
                  </div>
                  <p className="text-[12.5px] leading-relaxed whitespace-pre-wrap" style={{ color: palette.textMuted }}>
                    {lastAssistant.content}
                  </p>
                </div>
              )}
              {error && (
                <div
                  className="rounded-xl border px-3 py-2 text-[11.5px]"
                  style={{ backgroundColor: palette.dangerBg, borderColor: palette.danger, color: palette.danger }}
                >
                  {error}
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            {/* Message List */}
            <div className="flex-1 overflow-y-auto px-3.5 py-3 space-y-3">
              {loadingHistory ? (
                <div className="h-full flex items-center justify-center gap-2 text-[12px]" style={{ color: palette.textSubtle }}>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  <span>Loading conversation...</span>
                </div>
              ) : messages.length === 0 ? (
                <div className="py-6 space-y-4">
                  <div className="text-center space-y-1.5 px-2">
                    <div
                      className="w-12 h-12 mx-auto rounded-full flex items-center justify-center"
                      style={{
                        background: "linear-gradient(135deg, #2563eb 0%, #7c3aed 100%)",
                        color: "#fff",
                      }}
                    >
                      <Sparkles className="w-6 h-6" />
                    </div>
                    <h3 className="text-[16px] font-extrabold" style={{ color: palette.text }}>
                      Hi, I&apos;m Nova
                    </h3>
                    <p className="text-[12.5px] leading-relaxed" style={{ color: palette.textMuted }}>
                      Ask by typing or tapping the mic. I review your live positions, orders, alerts,
                      AI decision traces, market events, and diagnostics. You can minimize me while I think.
                    </p>
                  </div>

                  <div className="grid grid-cols-1 gap-2">
                    {quickPrompts.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => void sendMessage(prompt, "text")}
                        className="text-left rounded-xl border px-3 py-2.5 text-[12.5px] font-semibold transition active:scale-[0.99]"
                        style={{
                          backgroundColor: palette.surface,
                          borderColor: palette.border,
                          color: palette.text,
                        }}
                      >
                        {prompt}
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((m) => {
                  const isUser = m.role === "user";
                  const isPlaying = speakingId === m.id;
                  const isCopied = copiedId === m.id;
                  const timeStr = formatTimeShort(m.created_at);
                  return (
                    <div
                      key={m.id}
                      className={`flex flex-col ${isUser ? "items-end" : "items-start"}`}
                    >
                      <div
                        className={`max-w-[90%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                          isUser ? "rounded-br-md" : "rounded-bl-md border"
                        }`}
                        style={
                          isUser
                            ? { backgroundColor: palette.primary, color: "#fff" }
                            : {
                                backgroundColor: palette.surface,
                                borderColor: palette.border,
                                color: palette.text,
                              }
                        }
                      >
                        {renderInlineMarkdown(m.content, isUser, palette)}
                      </div>

                      <div
                        className={`mt-1 px-1 flex flex-wrap items-center gap-2 text-[10px] ${
                          isUser ? "justify-end" : "justify-start"
                        }`}
                        style={{ color: palette.textSubtle }}
                      >
                        {timeStr && <span>{timeStr}</span>}
                        {m.input_mode === "voice" && (
                          <span className="inline-flex items-center gap-0.5 font-semibold">
                            <Mic className="w-2.5 h-2.5" /> voice
                          </span>
                        )}
                        {!isUser && Array.isArray(m.sources) && m.sources.length > 0 && (
                          <span className="inline-flex flex-wrap gap-1">
                            {m.sources.slice(0, 4).map((src) => (
                              <span
                                key={src}
                                className="px-1.5 py-0.5 rounded-md font-semibold"
                                style={{
                                  backgroundColor: palette.surfaceAlt,
                                  color: palette.textSubtle,
                                }}
                              >
                                {src}
                              </span>
                            ))}
                          </span>
                        )}

                        {/* Copy button for BOTH request (user) and response (assistant) */}
                        <button
                          type="button"
                          onClick={() => void handleCopyMessage(m.id, m.content)}
                          className="inline-flex items-center gap-0.5 font-bold hover:underline"
                          style={{ color: isCopied ? palette.success : palette.textMuted }}
                        >
                          {isCopied ? (
                            <>
                              <Check className="w-2.5 h-2.5" /> Copied
                            </>
                          ) : (
                            <>
                              <Copy className="w-2.5 h-2.5" /> Copy
                            </>
                          )}
                        </button>

                        {/* Re-ask button on user requests */}
                        {isUser && !sending && (
                          <button
                            type="button"
                            onClick={() => void sendMessage(m.content, m.input_mode ?? "text")}
                            className="inline-flex items-center gap-0.5 font-bold hover:underline"
                            style={{ color: palette.textMuted }}
                            title="Re-send this question"
                          >
                            <RotateCcw className="w-2.5 h-2.5" /> Re-ask
                          </button>
                        )}

                        {!isUser && (
                          <button
                            type="button"
                            onClick={() => (isPlaying ? stopSpeaking() : speakText(m.content, m.id))}
                            className="inline-flex items-center gap-0.5 font-bold hover:underline"
                            style={{ color: isPlaying ? palette.danger : palette.primary }}
                          >
                            {isPlaying ? (
                              <>
                                <Square className="w-2.5 h-2.5 fill-current" /> Stop
                              </>
                            ) : (
                              <>
                                <Volume2 className="w-3 h-3" /> Listen
                              </>
                            )}
                          </button>
                        )}
                        {!isUser && typeof m.latency_ms === "number" && (
                          <span>{(m.latency_ms / 1000).toFixed(1)}s</span>
                        )}
                      </div>
                    </div>
                  );
                })
              )}

              {sending && (
                <div className="flex items-start">
                  <div
                    className="rounded-2xl rounded-bl-md border px-3.5 py-2.5 text-[12.5px] flex items-center gap-2"
                    style={{
                      backgroundColor: palette.surface,
                      borderColor: palette.border,
                      color: palette.textMuted,
                    }}
                  >
                    <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" style={{ color: palette.primary }} />
                    <span>
                      Nova is checking your live tables &amp; logs...{" "}
                      <strong style={{ color: palette.text }}>{elapsedSec}s</strong>
                    </span>
                    <button
                      type="button"
                      onClick={onMinimize}
                      className="ml-1 text-[11px] font-bold underline shrink-0"
                      style={{ color: palette.primary }}
                    >
                      Minimize
                    </button>
                  </div>
                </div>
              )}

              <div ref={scrollEndRef} />
            </div>

            {/* Compact Quick Chips when chat has messages */}
            {messages.length > 0 && (
              <div className="shrink-0 px-3.5 pb-1.5 flex gap-1.5 overflow-x-auto no-scrollbar">
                {quickPrompts.slice(0, 4).map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    disabled={sending}
                    onClick={() => void sendMessage(prompt, "text")}
                    className="shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-semibold transition active:scale-95 disabled:opacity-50"
                    style={{
                      backgroundColor: palette.surface,
                      borderColor: palette.border,
                      color: palette.textMuted,
                    }}
                  >
                    {prompt}
                  </button>
                ))}
              </div>
            )}

            {error && (
              <div className="shrink-0 px-3.5 pb-1.5">
                <div
                  className="rounded-xl border px-3 py-2 text-[11.5px] flex items-center justify-between gap-2"
                  style={{
                    backgroundColor: palette.dangerBg,
                    borderColor: palette.danger,
                    color: palette.danger,
                  }}
                >
                  <span className="truncate">{error}</span>
                  <button type="button" onClick={() => setError(null)} className="shrink-0 font-bold">
                    Dismiss
                  </button>
                </div>
              </div>
            )}

            {/* Composer */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void sendMessage(input, "text");
              }}
              className="shrink-0 px-3 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] border-t flex items-center gap-2"
              style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            >
              <button
                type="button"
                disabled={sending}
                onClick={() => (listening ? stopListening() : startListening())}
                aria-label={listening ? "Stop listening" : "Speak to Nova"}
                title={listening ? "Stop listening" : "Voice input"}
                className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 transition active:scale-95 disabled:opacity-50 ${
                  listening ? "animate-pulse" : ""
                }`}
                style={{
                  backgroundColor: listening ? palette.danger : palette.surfaceAccent,
                  color: listening ? "#fff" : palette.primary,
                }}
              >
                {listening ? <MicOff className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
              </button>

              <input
                type="text"
                value={listening ? interimTranscript || "Listening..." : input}
                onChange={(e) => setInput(e.target.value)}
                readOnly={listening}
                placeholder="Ask Nova anything about your bot..."
                className="flex-1 min-w-0 rounded-full border px-3.5 py-2.5 text-[13px] outline-none"
                style={{
                  backgroundColor: palette.inputBg,
                  borderColor: listening ? palette.danger : palette.border,
                  color: palette.text,
                }}
              />

              <button
                type="submit"
                disabled={sending || listening || !input.trim()}
                aria-label="Send message"
                className="w-10 h-10 rounded-full flex items-center justify-center shrink-0 text-white transition active:scale-95 disabled:opacity-40"
                style={{ backgroundColor: palette.primary }}
              >
                <Send className="w-4 h-4" />
              </button>
            </form>
          </>
        )}
      </div>
    </div>
  );
}
