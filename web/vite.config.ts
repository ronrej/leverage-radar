import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";
import { fileURLToPath } from "node:url";

const LOCAL = process.env.VITE_LOCAL === "1";

export default defineConfig({
  base: LOCAL ? "./" : "/",
  resolve: { alias: { "@core": fileURLToPath(new URL("../supabase/functions/_shared/core/index.ts", import.meta.url)) } },
  worker: { format: "es" },
  build: { rollupOptions: { output: { manualChunks: { charts: ["lightweight-charts"], supabase: ["@supabase/supabase-js"], react: ["react", "react-dom", "react-router-dom"] } } } },
  plugins: [
    react(),
    !LOCAL && VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Leverage Radar", short_name: "Leverage Radar", lang: "he", dir: "rtl",
        description: "ניהול מינוף QLD/TQQQ לפי תנודתיות QQQ",
        theme_color: "#0b0d10", background_color: "#0b0d10", display: "standalone", start_url: "/",
        icons: [
          { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
          { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        ],
      },
      workbox: {
        importScripts: ["/push-sw.js"],
        navigateFallback: "/index.html",
        globPatterns: ["**/*.{js,css,html,svg,png,woff2}"],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
});
