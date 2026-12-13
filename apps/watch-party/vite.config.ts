import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import { fileURLToPath, URL } from "node:url";

export default defineConfig({
  // The unified deployment serves this app under /party/; dev keeps "/".
  base: process.env.VITE_BASE_PATH || "/",
  plugins: [vue()],
  resolve: {
    alias: {
      "@contracts": fileURLToPath(new URL("../../packages/contracts/src/index.ts", import.meta.url)),
      "@tokens": fileURLToPath(new URL("../../packages/design-system/src/tokens.css", import.meta.url)),
    },
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
  },
  preview: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
  },
});
