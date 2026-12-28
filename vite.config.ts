import path from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  environments: {
    client: {
      build: {
        rollupOptions: {
          input: {
            main: path.resolve(import.meta.dirname, "index.html"),
            sw: path.resolve(import.meta.dirname, "src/client/sw.ts"),
          },
          output: {
            entryFileNames: (chunkInfo) =>
              chunkInfo.name === "sw" ? "sw.js" : "assets/[name]-[hash].js",
          },
        },
      },
    },
  },
});
