/** @type {import('tailwindcss').Config} */
export default {
  darkMode: "class",
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  theme: {
    extend: {
      fontFamily: { sans: ["Heebo", "Inter", "system-ui", "sans-serif"], mono: ["'JetBrains Mono'", "ui-monospace", "monospace"] },
      colors: {
        bg: "rgb(var(--bg) / <alpha-value>)", panel: "rgb(var(--panel) / <alpha-value>)", line: "rgb(var(--line) / <alpha-value>)",
        fg: "rgb(var(--fg) / <alpha-value>)", mute: "rgb(var(--mute) / <alpha-value>)",
        up: "rgb(var(--up) / <alpha-value>)", down: "rgb(var(--down) / <alpha-value>)", warn: "rgb(var(--warn) / <alpha-value>)", info: "rgb(var(--info) / <alpha-value>)",
      },
    },
  },
  plugins: [],
};
