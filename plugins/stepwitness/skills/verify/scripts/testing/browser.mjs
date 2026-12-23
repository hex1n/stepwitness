// What a test does when no browser is there. A skip leaves the run green, so it is only for a machine that may lack one.

/** Skip the test with the reason. In CI (`CI` is set) the test fails instead: there a browser is installed, and a skip would hide that nothing was tried. */
export function withoutBrowser(t, reason, env = process.env) {
  if (env.CI && env.CI !== 'false') throw new Error(`a browser test may not skip in CI: ${reason}`);
  t.skip(reason);
}
