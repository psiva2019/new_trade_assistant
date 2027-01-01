"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getPalette, type Palette, type ThemeMode } from "@/lib/theme";

interface ThemeContextValue {
  theme: ThemeMode;
  isDark: boolean;
  palette: Palette;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<ThemeMode>("black");

  useEffect(() => {
    let nextTheme: ThemeMode = "black";
    try {
      const savedTheme = localStorage.getItem("app-theme");
      if (savedTheme === "light" || savedTheme === "black") {
        nextTheme = savedTheme;
      }
    } catch {
      // Ignore storage access errors in Safari Private Browsing
    }
    setTheme(nextTheme);
    document.documentElement.classList.toggle("dark", nextTheme === "black");
  }, []);

  const toggleTheme = () => {
    const nextTheme: ThemeMode = theme === "black" ? "light" : "black";
    setTheme(nextTheme);
    try {
      localStorage.setItem("app-theme", nextTheme);
    } catch {
      // ignore
    }
    document.documentElement.classList.toggle("dark", nextTheme === "black");
  };

  const palette = getPalette(theme);

  return (
    <ThemeContext.Provider value={{ theme, isDark: theme === "black", palette, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used within ThemeProvider");
  return context;
}
