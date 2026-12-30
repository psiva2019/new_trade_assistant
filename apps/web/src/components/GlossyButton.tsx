"use client";

import { cn } from "@/lib/utils";

interface GlossyButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: "primary" | "ghost" | "outline";
}

export function GlossyButton({
  className,
  variant = "primary",
  children,
  ...props
}: GlossyButtonProps) {
  const base =
    "relative rounded-xl px-5 py-2.5 font-semibold text-sm transition-all duration-200 active:scale-95 disabled:opacity-50 disabled:pointer-events-none";
  const variants: Record<string, string> = {
    primary:
      "bg-gradient-to-b from-blue-500 to-blue-600 text-white shadow-[0_4px_14px_rgba(59,130,246,0.35)] hover:from-blue-400 hover:to-blue-500",
    ghost:
      "bg-white/60 text-gray-800 border border-white/60 hover:bg-white/80",
    outline:
      "border border-blue-500/50 text-blue-600 bg-transparent hover:bg-blue-50",
  };
  return (
    <button className={cn(base, variants[variant], className)} {...props}>
      <span className="relative z-10">{children}</span>
      <div className="absolute inset-0 rounded-xl bg-gradient-to-t from-white/30 to-transparent pointer-events-none" />
    </button>
  );
}
