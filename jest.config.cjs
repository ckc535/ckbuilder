/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: "ts-jest",
  testEnvironment: "node",
  testPathIgnorePatterns: ["/node_modules/", "/dist/"],
  // ckb-debugger gets the tx from a file, not stdin (stdin could hang forever)
  setupFilesAfterEnv: ["<rootDir>/tests/setup-verifier.ts"],
  collectCoverageFrom: [
    "contracts/*/src/**/*.ts",
    "!dist/**"
  ]
};
