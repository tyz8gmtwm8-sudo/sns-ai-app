// テスト（vitest）の設定
// 「npm test」で src の中の *.test.ts を実行する
import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    // コードの中の「@/lib/...」を「src/lib/...」として読み込む（tsconfig.json の paths と同じ）
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
