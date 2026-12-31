import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

/**
 * Writes dist/.gitkeep back after each build empties the folder. It's checked in
 * so the Go code that embeds web/dist compiles before the first frontend build.
 */
const keepDistPlaceholder: Plugin = {
  name: "keep-dist-placeholder",
  generateBundle() {
    this.emitFile({ type: "asset", fileName: ".gitkeep", source: "" });
  },
};

export default defineConfig(({ mode }) => ({
  plugins: [react(), keepDistPlaceholder],
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: mode === "desktop" ? "http://127.0.0.1:39123" : "http://127.0.0.1:8080",
        changeOrigin: true,
      },
    },
  },
}));
