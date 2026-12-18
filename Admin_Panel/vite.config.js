import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// In development /api is proxied to VITE_API_PROXY (from .env or the shell), else a local server on port 8080.
// In production set VITE_API_ORIGIN to the Render URL.
export default defineConfig(({ mode }) => {
  const env = { ...loadEnv(mode, process.cwd(), "VITE_"), ...process.env };
  const target = env.VITE_API_PROXY || "http://localhost:8080";
  return {
    plugins: [react()],
    server: { port: 5175, proxy: { "/api": { target, changeOrigin: true } } },
    build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 900 },
  };
});
