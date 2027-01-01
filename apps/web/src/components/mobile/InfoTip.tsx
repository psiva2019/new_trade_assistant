"use client";

import { useState } from "react";
import { Info, X } from "lucide-react";
import type { Palette } from "@/lib/theme";

interface InfoTipProps {
  title: string;
  description: string;
  palette: Palette;
  size?: "sm" | "md";
}

/**
 * Compact mobile-friendly (i) button that opens a clean explanation sheet on tap,
 * avoiding horizontal clipping inside narrow 2-column cards or scrollable tabs.
 */
export function InfoTip({ title, description, palette, size = "sm" }: InfoTipProps) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOpen(true);
        }}
        aria-label={`Info: ${title}`}
        title={title}
        className="inline-flex items-center justify-center rounded-full transition active:scale-90 shrink-0 align-middle"
        style={{
          width: size === "md" ? 20 : 16,
          height: size === "md" ? 20 : 16,
          color: palette.textSubtle,
          backgroundColor: palette.surfaceAlt,
          border: `1px solid ${palette.border}`,
        }}
      >
        <Info className={size === "md" ? "w-3 h-3" : "w-2.5 h-2.5"} />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-black/60 backdrop-blur-sm p-3.5"
          onClick={(e) => {
            e.stopPropagation();
            setOpen(false);
          }}
        >
          <div
            className="w-full max-w-[440px] rounded-[20px] border p-4 space-y-2.5 shadow-2xl"
            style={{ backgroundColor: palette.surface, borderColor: palette.border }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  className="w-7 h-7 rounded-full flex items-center justify-center shrink-0"
                  style={{ backgroundColor: palette.surfaceAccent, color: palette.primary }}
                >
                  <Info className="w-4 h-4" />
                </span>
                <h3 className="text-[15px] font-extrabold leading-snug" style={{ color: palette.text }}>
                  {title}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close info"
                className="p-1 rounded-lg shrink-0"
                style={{ color: palette.textSubtle }}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <p className="text-[13px] leading-relaxed whitespace-pre-line" style={{ color: palette.textMuted }}>
              {description}
            </p>

            <button
              type="button"
              onClick={() => setOpen(false)}
              className="w-full rounded-xl py-2.5 text-[13px] font-bold text-white transition active:scale-[0.99]"
              style={{ backgroundColor: palette.primary }}
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
}
