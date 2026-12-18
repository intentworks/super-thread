import { resolve } from "node:path";
import { defineConfig, externalizeDepsPlugin } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const alias = { "@": resolve("src") };

export default defineConfig({
  main: { plugins: [externalizeDepsPlugin()], resolve: { alias } },
  preload: {
    plugins: [externalizeDepsPlugin()], resolve: { alias },
    build: { rollupOptions: {
      input: { index: resolve("src/preload/index.ts"), "plugin-page": resolve("src/preload/plugin-page.ts") },
      output: { entryFileNames: "[name].cjs", format: "cjs" }
    } }
  },
  renderer: {
    resolve: { alias },
    server: { port: 5194 },
    plugins: [react(), tailwindcss()]
  }
});
