import { build, emptyDir } from "@deno/dnt";
import * as esbuild from "esbuild";

Deno.chdir(new URL("../", import.meta.url));

await emptyDir("./npm");

await build({
  entryPoints: ["./mod.ts"],
  outDir: "./npm",
  shims: {},
  test: false,
  compilerOptions: {
    stripInternal: false,
    skipLibCheck: false,
    lib: ["ESNext"],
    target: "ES2022",
  },
  scriptModule: false,
  declarationMap: false,
  skipSourceOutput: true,
  package: {
    name: "@dsherret/path",
    // only used for publishing, so a placeholder is fine for local builds
    version: Deno.args[0] ?? "0.0.0",
    description: "Path class for JavaScript.",
    license: "MIT",
    repository: {
      type: "git",
      url: "git+https://github.com/dsherret/path.git",
    },
    keywords: [
      "path",
      "fs",
      "file",
      "filesystem",
      "directory",
    ],
    bugs: {
      url: "https://github.com/dsherret/path/issues",
    },
    engines: {
      node: "^20.16.0 || >=22.3.0",
    },
    devDependencies: {
      "@types/node": "^24.0.0",
    },
  },
  async postBuild() {
    Deno.copyFileSync("LICENSE", "npm/LICENSE");
    const readme = await Deno.readTextFile("README.md");
    await Deno.writeTextFile(
      "npm/README.md",
      readme.replaceAll('"@david/path"', '"@dsherret/path"'),
    );
    await bundleIntoSingleFile();
  },
});

// bundles the esm output into a single mod.js so the published
// package doesn't ship the jsr.io deps as many small files
async function bundleIntoSingleFile() {
  let bundle;
  try {
    bundle = await esbuild.build({
      entryPoints: ["npm/esm/mod.js"],
      bundle: true,
      format: "esm",
      platform: "neutral",
      external: ["node:*"],
      write: false,
    });
  } finally {
    await esbuild.stop();
  }
  await Deno.remove("npm/esm/deps", { recursive: true });
  for await (const entry of Deno.readDir("npm/esm")) {
    if (entry.isFile && entry.name.endsWith(".js") && entry.name !== "mod.js") {
      await Deno.remove(`npm/esm/${entry.name}`);
    }
  }
  await Deno.writeTextFile("npm/esm/mod.js", bundle.outputFiles[0].text);
}
