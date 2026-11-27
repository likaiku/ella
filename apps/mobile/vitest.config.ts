import path from "node:path";
import { fileURLToPath } from "node:url";
import { lingui } from "@lingui/vite-plugin";
import { defineConfig } from "vitest/config";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const stub = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));
const mobileTests = "apps/mobile/{lib,components}/**/*.test.{ts,tsx}";
const beuiTests = "apps/mobile/components/ui/beui/**/*.test.{ts,tsx}";
const pinTestEnv = path.join(root, "packages/testkit/src/pin-test-env.ts");
const beuiSetup = path.join(root, "apps/mobile/beui-test-setup.ts");

export default defineConfig({
  root,
  plugins: [lingui({ configPath: path.join(root, "lingui.config.ts") })],
  resolve: {
    alias: [
      {
        find: /^@ronradtke\/react-native-markdown-display$/,
        replacement: stub(
          "../../packages/chat-ui/node_modules/@ronradtke/react-native-markdown-display/src/index.tsx",
        ),
      },
      {
        find: /^@lingui\/core\/macro$/,
        replacement: stub("../../packages/testkit/src/lingui-core-macro.ts"),
      },
      {
        find: /^@lingui\/react\/macro$/,
        replacement: stub("../../packages/testkit/src/lingui-react-macro.ts"),
      },
      {
        find: /^react-native-enriched-markdown$/,
        replacement: stub("../../packages/chat-ui/src/enriched-markdown-test-stub.tsx"),
      },
      {
        find: /^react-native-fit-image$/,
        replacement: stub("../../packages/chat-ui/src/native-test-stubs.tsx"),
      },
      {
        find: /^@react-native-vector-icons\/material-design-icons$/,
        replacement: stub("../../packages/chat-ui/src/native-test-stubs.tsx"),
      },
      {
        find: /^react-native-reanimated$/,
        replacement: stub("./test-support/reanimated-mock.tsx"),
      },
      {
        find: /^react-native-worklets$/,
        replacement: stub("./test-support/worklets-mock.ts"),
      },
      {
        find: /^uniwind$/,
        replacement: stub("./test-support/uniwind-mock.ts"),
      },
    ],
  },
  test: {
    environment: "node",
    setupFiles: [pinTestEnv],
    server: { deps: { inline: [/react-native-markdown-display/] } },
    testTimeout: 30_000,
    hookTimeout: 60_000,
    projects: [
      {
        extends: true,
        resolve: {
          alias: [
            {
              find: /^react-native$/,
              replacement: stub("./components/ui/beui/native-test-host.cjs"),
            },
          ],
        },
        test: {
          name: "beui",
          include: [beuiTests],
          setupFiles: [pinTestEnv, beuiSetup],
        },
      },
      {
        extends: true,
        test: {
          name: "mobile",
          include: [mobileTests],
          exclude: ["**/node_modules/**", beuiTests],
        },
      },
    ],
  },
});
