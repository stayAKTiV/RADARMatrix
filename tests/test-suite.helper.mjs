export function createTestSuite(suiteName, options) {
  const opts = options || {};
  const includeSkipped = opts.includeSkipped === true;
  const tests = [];

  function test(name, fn, testOptions) {
    const testOpts = testOptions || {};
    tests.push({ name, fn, skip: testOpts.skip || null });
  }

  async function runAllTests() {
    let failed = 0;
    let passed = 0;
    let skipped = 0;
    for (const { name, fn, skip } of tests) {
      if (skip) {
        skipped += 1;
        console.log("  ○ " + name + " — SKIPPED: " + skip);
        continue;
      }
      try {
        await fn();
        passed += 1;
        console.log("  ✓ " + name);
      } catch (error) {
        failed += 1;
        console.log("  ✗ " + name + ": " + (error && error.message ? error.message : String(error)));
      }
    }
    const skippedSummary = includeSkipped ? ", " + skipped + " skipped" : "";
    console.log("\n" + suiteName + ": " + passed + " passed, " + failed + " failed" + skippedSummary);
    return includeSkipped ? { failed, passed, skipped } : { failed, passed };
  }

  return { test, runAllTests };
}
