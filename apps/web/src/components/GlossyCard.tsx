"use client";

import { cn } from "@/lib/utils";

interface GlossyCardProps {
  children: React.ReactNode;
  className?: string;
}

export function GlossyCard({ children, className }: GlossyCardProps) {
  return (
    <div
      className={cn(
        "relative rounded-3xl border border-white/60 bg-white/70 backdrop-blur-xl shadow-[0_8px_32px_rgba(0,0,0,0.08)] p-6",
        className
      )}
    >
      <div className="absolute inset-0 rounded-3xl bg-gradient-to-b from-white/50 to-transparent pointer-events-none" />
      {children}
    </div>
  );
}
