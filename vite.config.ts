import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import postcssPresetEnv from "postcss-preset-env";
import crossOriginIsolation from "vite-plugin-cross-origin-isolation";
import { serviceWorkerPlugin } from "@gautemo/vite-plugin-service-worker";
import { viteStaticCopy } from "vite-plugin-static-copy";
import path from "path";

import { mpaRouter } from "./src/vite/mpa-router";
import { buzzarDebugLog } from "./src/vite/debug-log";

// https://vitejs.dev/config/
export default defineConfig({
  appType: "mpa",
  base: "/",
  server: {
    port: 3000,
    hmr: false,
    // Buzzar: shared memory inside another page's frame, as a Matrix widget (see scripts/buzzar/nginx-buzzar.conf).
    headers: { "Document-Isolation-Policy": "isolate-and-require-corp" },
  },
  plugins: [
    mpaRouter(),
    buzzarDebugLog(),
    react(),
    crossOriginIsolation(),
    serviceWorkerPlugin({
      filename: "sw.ts",
    }),
    viteStaticCopy({
      targets: [
        {
          src: path.resolve(__dirname, "./node_modules/@webxr-input-profiles/assets/dist/profiles/**/*"),
          dest: "webxr-input-profiles",
        },
        {
          src: path.resolve(__dirname, "./node_modules/detect-gpu/dist/benchmarks/*"),
          dest: "detect-gpu-benchmarks",
        },
      ],
    }),
  ],
  resolve: {
    dedupe: ["three", "bitecs"],
  },
  css: {
    postcss: {
      plugins: [
        //@ts-expect-error: not sure where this type error came from, must be a package update
        postcssPresetEnv({
          stage: 1,
          browsers: "last 2 versions",
        }),
      ],
    },
  },
  define: {
    "import.meta.vitest": "undefined",
  },
  build: {
    sourcemap: true,
    rollupOptions: {
      input: {
        main: path.resolve(__dirname, "index.html"),
        logviewer: path.resolve(__dirname, "logviewer/index.html"),
      },
    },
  },
  test: {
    globals: true,
    environment: "jsdom",
    setupFiles: "./test/setup.ts",
    includeSource: ["src/**/*.{ts,tsx}"],
    coverage: {
      all: true,
      include: ["src/**/*.{ts,tsx}"],
    },
  },
});
