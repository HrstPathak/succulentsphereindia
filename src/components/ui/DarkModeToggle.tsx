"use client";

import { useEffect } from "react";

type DarkModeToggleProps = {
  variant?: "icon" | "inline";
  className?: string;
};

/** Dark mode is disabled site-wide; keep this component inert for old imports. */
export default function DarkModeToggle(_props: DarkModeToggleProps) {
  useEffect(() => {
    document.documentElement.classList.remove("dark");
    document.documentElement.style.colorScheme = "light";
    try {
      localStorage.removeItem("ss_theme");
    } catch {}
  }, []);

  return null;
}
