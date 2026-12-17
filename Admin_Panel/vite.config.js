import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// In development /api is proxied to a local server (npm start in ../server, port 8080).
// Set VITE_API_PROXY to use another backend. In production set VITE_API_ORIGIN to the Render URL.
const target = process.env.VITE_API_PROXY || "http://localhost:8080";

export default defineConfig({
  plugins: [react()],
  server: { port: 5175, proxy: { "/api": { target, changeOrigin: true } } },
  build: { outDir: "dist", sourcemap: false, chunkSizeWarningLimit: 900 },
});
