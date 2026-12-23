import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: { "@": path.resolve(__dirname, "src") },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    // Com banco real, os testes *.pg dividem o mesmo PostgreSQL (o watchdog de um
    // arquivo veria as missões do outro): arquivos em sequência.
    fileParallelism: !process.env.RECOVERY_TEST_DATABASE_URL && !process.env.MCP_E2E_DATABASE_URL,
  },
});
