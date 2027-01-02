"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import type { Palette } from "@/lib/theme";
import { InfoTip } from "./InfoTip";

interface FoldableCardProps {
  title: string;
  summary?: string;
  info?: string;
  rightSlot?: ReactNode;
  defaultOpen?: boolean;
  palette: Palette;
  children: ReactNode;
}

/**
 * Reusable mobile-first collapsible card matching OLED Black & Light themes.
 */
export function FoldableCard({
  title,
  summary,
  info,
  rightSlot,
  defaultOpen = true,
  palette,
  children,
}: FoldableCardProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section
      className="rounded-[18px] border overflow-hidden"
      style={{ backgroundColor: palette.surface, borderColor: palette.border }}
    >
      <div className="px-3.5 py-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="min-w-0 flex-1 flex items-center gap-2 text-left transition active:opacity-80"
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 min-w-0">
              <h2 className="text-[15px] font-extrabold truncate" style={{ color: palette.text }}>
                {title}
              </h2>
              {info && <InfoTip title={title} description={info} palette={palette} />}
            </div>
            {summary && !open && (
              <div className="text-[11px] truncate mt-0.5" style={{ color: palette.textSubtle }}>
                {summary}
              </div>
            )}
          </div>
          <ChevronDown
            className={`w-4 h-4 shrink-0 transition-transform duration-200 ${open ? "rotate-180" : ""}`}
            style={{ color: palette.textSubtle }}
          />
        </button>

        {rightSlot && open && <div className="shrink-0">{rightSlot}</div>}
      </div>

      {open && (
        <div
          className="px-3.5 pb-3.5 pt-2.5 border-t space-y-2.5"
          style={{ borderColor: palette.border }}
        >
          {children}
        </div>
      )}
    </section>
  );
}
