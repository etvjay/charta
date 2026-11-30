/// <reference types="vitest/config" />
import { copyFileSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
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

const ZK_FILES: Record<string, string> = {
  "joinsplit.wasm": resolve(__dirname, "../circuits/build/joinsplit_js/joinsplit.wasm"),
  "joinsplit_plonk.zkey": resolve(__dirname, "../circuits/build/joinsplit_plonk.zkey"),
  "deal_claim.wasm": resolve(__dirname, "../circuits/build/deal_claim_js/deal_claim.wasm"),
  "deal_claim_plonk.zkey": resolve(__dirname, "../circuits/build/deal_claim_plonk.zkey"),
};

/** Serves the JoinSplit proving files at /zk and copies them into dist. They are build outputs that are not in git. */
function zkArtifacts(): Plugin {
  let isBuild = false;
  return {
    name: "charta-zk-artifacts",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    configureServer(server) {
      server.middlewares.use("/zk", (req, res, next) => {
        const file = ZK_FILES[(req.url ?? "").replace(/^\//, "").split("?")[0]];
        if (!file || !existsSync(file)) return next();
        res.setHeader("content-type", "application/octet-stream");
        res.setHeader("content-length", statSync(file).size);
        if (req.method === "HEAD") return res.end();
        createReadStream(file).pipe(res);
      });
    },
    closeBundle() {
      // Only a production build copies the files. Vite also closes the bundle when the dev server or the test runner stops.
      // Static hosts with a per-file size cap serve the proving files from elsewhere, see zkBaseUrl in the runtime config.
      if (!isBuild || process.env.SKIP_ZK_COPY) return;
      const out = resolve(__dirname, "dist/zk");
      for (const [name, file] of Object.entries(ZK_FILES)) {
        if (!existsSync(file)) continue;
        mkdirSync(out, { recursive: true });
        copyFileSync(file, join(out, name));
      }
    },
  };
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
      // The agent skill lives in skills/charta; the site serves it at /SKILL.md so an agent can fetch it by URL.
      const skill = resolve(__dirname, "../skills/charta/SKILL.md");
      if (existsSync(skill)) this.emitFile({ type: "asset", fileName: "SKILL.md", source: readFileSync(skill, "utf8") });
    },
  };
}

export default defineConfig({
  plugins: [react(), llmsTxt(), zkArtifacts()],
  server: {
    port: 5173,
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"],
    globals: false,
  },
});
