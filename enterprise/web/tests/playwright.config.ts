import web from "../../../apps/web/playwright.config";

export default {
  ...web,
  testDir: ".",
  testMatch: "**/*.spec.ts",
  webServer: undefined,
};
