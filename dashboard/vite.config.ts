import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const page = (name: string) => fileURLToPath(new URL(name, import.meta.url));

// Relative paths, so the site also works from a sub-folder such as GitHub Pages.
export default defineConfig({
  base: "./",
  plugins: [react()],
  build: { rollupOptions: { input: { main: page("index.html"), demo: page("demo.html") } } },
});
