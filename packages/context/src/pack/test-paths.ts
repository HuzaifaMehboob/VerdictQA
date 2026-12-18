const TEST_PATH = /(^|\/)(__tests__|tests?|spec|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

/** True for test files: `*.test.*`, `*.spec.*`, and files under `test/`, `tests/`, `__tests__/`, `spec/`, `e2e/`. */
export const isTestPath = (path: string) => TEST_PATH.test(path);
