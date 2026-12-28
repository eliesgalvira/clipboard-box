import path from "node:path"
import { fileURLToPath } from "node:url"

import preact from "@preact/preset-vite"
import { defineConfig } from "vitest/config"

const __filename = fileURLToPath(import.meta.url)
const __dirname = path.dirname(__filename)

export default defineConfig({
  plugins: [preact()],
  resolve: {
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "src") },
      { find: /^react$/, replacement: "preact/compat" },
      { find: /^react-dom$/, replacement: "preact/compat" },
      {
        find: /^lucide-react$/,
        replacement: path.resolve(
          __dirname,
          "node_modules/lucide-react/dist/esm/lucide-react.js",
        ),
      },
    ],
  },
  test: {
    environment: "jsdom",
    include: ["tests/**/*.test.ts", "tests/**/*.test.tsx"],
    setupFiles: ["./tests/setup.ts"],
  },
})
