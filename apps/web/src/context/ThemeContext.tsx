"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Moon, Sun } from "lucide-react";

type Theme = "light" | "black";

interface ThemeContextValue {
  theme: Theme;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>("light");

  useEffect(() => {
    const savedTheme = localStorage.getItem("app-theme");
    const nextTheme: Theme = savedTheme === "black" ? "black" : "light";
    setTheme(nextTheme);
    document.documentElement.classList.toggle("dark", nextTheme === "black");
  }, []);

  const toggleTheme = () => {
    const nextTheme = theme === "black" ? "light" : "black";
    setTheme(nextTheme);
    localStorage.setItem("app-theme", nextTheme);
    document.documentElement.classList.toggle("dark", nextTheme === "black");
  };

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
      <ThemeToggle theme={theme} onToggle={toggleTheme} />
    </ThemeContext.Provider>
  );
}

export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used within ThemeProvider");
  return context;
}

function ThemeToggle({ theme, onToggle }: { theme: Theme; onToggle: () => void }) {
  const isBlack = theme === "black";

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={isBlack ? "Switch to light theme" : "Switch to black theme"}
      aria-pressed={isBlack}
      className="theme-toggle fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-full border px-4 py-3 text-sm font-semibold shadow-xl backdrop-blur-xl transition hover:scale-105"
    >
      {isBlack ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
      {isBlack ? "Light theme" : "Black theme"}
    </button>
  );
}
