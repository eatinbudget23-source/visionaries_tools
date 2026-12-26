import { defineConfig, type Plugin } from "vite";

// A website that does not declare UTF-8 would garble the Urdu in this file, so it is written as plain ASCII.
const ascii: Plugin = {
  name: "ascii-output",
  generateBundle(_options, bundle) {
    for (const file of Object.values(bundle)) {
      if (file.type === "chunk") {
        file.code = file.code.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
      }
    }
  },
};

// Builds widget.js as one file that any website can load.
export default defineConfig({
  publicDir: false,
  plugins: [ascii],
  build: {
    emptyOutDir: false,
    lib: { entry: "src/widget.ts", formats: ["iife"], name: "VisionariesChat", fileName: () => "widget.js" },
  },
});
