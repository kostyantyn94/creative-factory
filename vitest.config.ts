import { defineConfig } from "vitest/config";
export default defineConfig({ test: { testTimeout: 30_000, env: { LLM_PROVIDER: "mock", IMAGE_PROVIDER: "mock", TTS_PROVIDER: "mock", ADLIB_PROVIDER: "mock", STORE: "local", META_DRY_RUN: "true" } } });
