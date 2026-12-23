"use client";

import { Moon, Sun } from "lucide-react";
import { useState, type ReactNode } from "react";

export function Theme({ children, brand, account }: { children: ReactNode; brand: ReactNode; account: ReactNode }) {
  const [theme, setTheme] = useState<"light" | "dark">();
  return <div className="bahia" data-theme={theme}>
    <header><nav className="bh-width bh-header" aria-label="Principal">
      {brand}
      <button type="button" className="bh-theme" aria-label="Cambiar tema claro u oscuro" onClick={() => {
        const dark = theme ? theme === "dark" : window.matchMedia("(prefers-color-scheme: dark)").matches;
        setTheme(dark ? "light" : "dark");
      }}>
        <Moon className="bh-day" size={21} aria-hidden="true"/>
        <Sun className="bh-night" size={21} aria-hidden="true"/>
      </button>
      {account}
    </nav></header>
    {children}
  </div>;
}
