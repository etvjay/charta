/// <reference types="vitest/config" />
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const DOCS_DIR = resolve(__dirname, "src/docs/content");

function markdownFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? markdownFiles(full) : full.endsWith(".md") ? [full] : [];
  });
}

function llmsTxt(): Plugin {
  return {
    name: "charta-llms-txt",
    generateBundle() {
      const parts = markdownFiles(DOCS_DIR)
        .sort()
        .map((file) => `<!-- ${relative(DOCS_DIR, file)} -->\n${readFileSync(file, "utf8")}`);
      this.emitFile({
        type: "asset",
        fileName: "llms.txt",
        source: `# Charta\n\n> Confidential multiparty deal settlement on QIE.\n\n${parts.join("\n\n")}`,
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), llmsTxt()],
  server: {
    port: 5173,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: false,
  },
});
