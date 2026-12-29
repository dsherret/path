import { step } from "gagen";

export const checkout = step({
  uses: "actions/checkout@v7",
});

export const setupDeno = step({
  uses: "denoland/setup-deno@v2",
  with: {
    "deno-version": "2.x",
  },
});

export const setupNode = step({
  uses: "actions/setup-node@v7",
  with: {
    "node-version": "24",
  },
});

export const fmtCheck = step.dependsOn(checkout, setupDeno)({
  name: "fmt",
  run: "deno fmt --check",
});

export const lint = step.dependsOn(checkout, setupDeno)({
  name: "lint",
  run: "deno lint",
});

export const docLint = step.dependsOn(checkout, setupDeno)({
  name: "doc lint",
  run: "deno doc --lint mod.ts",
});

export const lintCi = step.dependsOn(checkout, setupDeno)({
  name: "lint ci",
  run: "deno run -A gagen --lint",
});

export const denoTests = step.dependsOn(checkout, setupDeno)({
  name: "Deno tests",
  run: "deno test -A",
});

export const nodeTests = step.dependsOn(checkout, setupNode)({
  name: "Node tests",
  run: "npx deno-test@1.0.3",
});

export const verifyNpmBundle = {
  name: "Verify npm bundle",
  run: [
    "node --input-type=module -e '",
    '  import assert from "node:assert/strict";',
    '  import { mkdtempSync, rmSync } from "node:fs";',
    '  import { tmpdir } from "node:os";',
    '  import { join } from "node:path";',
    '  import defaultPath, { path, Path } from "./npm/esm/mod.js";',
    "  assert.equal(defaultPath, path);",
    '  const tmp = path(mkdtempSync(join(tmpdir(), "path-npm-check-")));',
    "  try {",
    '    const f = tmp.join("hello.txt");',
    '    await f.write("hello");',
    '    assert.equal(await f.readText(), "hello");',
    "    assert.ok(f instanceof Path);",
    "  } finally {",
    "    rmSync(tmp.toString(), { recursive: true, force: true });",
    "  }",
    "'",
  ].join("\n"),
} as const;
