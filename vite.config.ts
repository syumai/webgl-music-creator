import { defineConfig } from "vite-plus";

export default defineConfig({
  // Relative base so the build works under the GitHub Pages subpath
  base: "./",
  // CLI / MCP server bundle (`vp pack`)
  pack: {
    entry: ["src/cli/main.ts"],
    outDir: "dist-cli",
    format: ["esm"],
    platform: "node",
    dts: false,
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: {},
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});
