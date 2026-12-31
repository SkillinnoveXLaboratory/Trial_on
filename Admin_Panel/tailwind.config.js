/** @type {import('tailwindcss').Config} */
// Monochrome premium theme: near-black ink on white and soft greys, Inter. The old blue / indigo / slate accents
// across the pages are mapped to neutral greys here, so every page follows the theme without per-page colours.
const neutral = {
  50: "#f7f7f8",
  100: "#f1f1f2",
  200: "#e6e6e8",
  300: "#d4d4d8",
  400: "#a1a1aa",
  500: "#71717a",
  600: "#18181b",
  700: "#0f0f10",
  800: "#0a0a0a",
  900: "#050505",
  950: "#000000",
};

export default {
  content: ["./index.html", "./src/**/*.{js,jsx}"],
  theme: {
    extend: {
      fontFamily: { sans: ["Inter", "ui-sans-serif", "system-ui", "-apple-system", "Segoe UI", "sans-serif"] },
      colors: {
        ink: { DEFAULT: "#0a0a0a", soft: "#3f3f46", muted: "#71717a", faint: "#a1a1aa" },
        line: { DEFAULT: "#ebebed", strong: "#e1e1e4" },
        canvas: "#f5f5f6",
        tile: "#f4f4f5",
        blue: neutral,
        indigo: neutral,
        slate: { ...neutral, 600: "#52525b", 700: "#3f3f46", 800: "#27272a" },
        gray: { 50: "#f7f7f8", 100: "#f1f1f2", 200: "#e6e6e8", 300: "#d4d4d8", 400: "#a1a1aa", 500: "#71717a", 600: "#52525b", 700: "#3f3f46", 800: "#18181b", 900: "#0a0a0a" },
        brand: { blue: "#0a0a0a", ink: "#0a0a0a" },
      },
      borderRadius: { xl: "0.875rem" },
      boxShadow: {
        card: "0 1px 2px rgba(10, 10, 10, 0.04)",
        pop: "0 12px 32px -8px rgba(10, 10, 10, 0.18), 0 2px 6px rgba(10, 10, 10, 0.06)",
      },
    },
  },
  plugins: [],
};
