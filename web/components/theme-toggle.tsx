"use client";

import { Moon, Sun } from "lucide-react";

import { THEME_KEY } from "@/components/theme-script";
import { Button } from "@/components/ui/button";

/** Both icons are drawn and CSS shows the right one, so the server doesn't need the theme. */
export function ThemeToggle() {
  return (
    <Button
      variant="ghost"
      size="icon"
      aria-label="Switch between light and dark"
      onClick={() => {
        const dark = document.documentElement.classList.toggle("dark");
        try {
          localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
        } catch {
          // storage blocked: the choice lasts until the page is reloaded
        }
      }}
    >
      <Moon className="dark:hidden" />
      <Sun className="hidden dark:block" />
    </Button>
  );
}
