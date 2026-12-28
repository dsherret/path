import { readlinkSync } from "node:fs";
import { readlink } from "node:fs/promises";
import * as stdPath from "node:path";
import { fileURLToPath } from "node:url";
import {
  assert,
  assertEquals,
  assertRejects,
  assertThrows,
  cwd,
  inspect,
  isWindows,
  test,
  withTempDir,
} from "./_test_util.ts";
import defaultPath, { FsFile, FsFileWrapper, Path, path } from "./mod.ts";

test("path helper and default export", () => {
  assertEquals(defaultPath, path);
  const p = path("src");
  assert(p instanceof Path);
  assertEquals(p.toString(), "src");
  assertEquals(p.dirname(), ".");
  assertEquals(new Path("/a/b/c").dirname(), stdPath.dirname("/a/b/c"));
});

test("create from path ref", () => {
  const path = new Path("src");
  const path2 = new Path(path);
  const path3 = new Path(path);
  assertEquals(path, path2);
  assertEquals(path.toString(), path3.toString());
});

test("custom inspect", () => {
  const path = new Path("src");
  assertEquals(inspect(path), 'Path("src")');
});

test("equals", () => {
  const path = new Path("src");
  assert(path.equals(path));
  assert(path.equals(new Path("src")));
  assert(!path.equals(new Path("src2")));
  assert(path.equals(new Path("src").resolve()));
  assert(!new Path("src").resolve().equals(new Path("src2").resolve()));
});

test("join", () => {
  const path = new Path("src");
  const newPath = path.join("other", "test");
  assertEquals(path.toString(), "src");
  assertEquals(newPath.toString(), stdPath.join("src", "other", "test"));
});

test("resolve", () => {
  const path = new Path("src").resolve();
  assertEquals(path.toString(), stdPath.resolve("src"));
});

test("normalize", () => {
  const path = new Path("src").normalize();
  assertEquals(path.toString(), stdPath.normalize("src"));
});

test("isDir", async () => {
  await withTempDir((dir) => {
    assert(dir.isDirSync());
    const file = dir.join("mod.ts");
    file.writeSync("");
    assert(!file.isDirSync());
    assert(!dir.join("nonExistent").isDirSync());
  });
});

test("isFile", async () => {
  await withTempDir((dir) => {
    const file = dir.join("mod.ts");
    file.writeSync("");
    assert(!dir.isFileSync());
    assert(file.isFileSync());
    assert(!dir.join("nonExistent").isFileSync());
  });
});

test("isSymlink", async () => {
  await withTempDir(() => {
    const file = new Path("file.txt").writeSync("");
    const symlinkFile = new Path("test.txt");
    symlinkFile.symlinkToSync(file, { kind: "absolute" });
    assert(symlinkFile.isSymlinkSync());
    assert(!file.isSymlinkSync());
  });
});

test("isAbsolute", () => {
  assert(!new Path("src").isAbsolute());
  assert(new Path("src").resolve().isAbsolute());
});

test("isRelative", () => {
  assert(new Path("src").isRelative());
  assert(!new Path("src").resolve().isRelative());
});

test("parent", () => {
  const parent = new Path("src").parent()!;
  assertEquals(parent.toString(), cwd());
  const lastParent = Array.from(parent.ancestors()).at(-1)!;
  assertEquals(lastParent.parent(), undefined);
});

test("parentOrThrow", () => {
  const parent = new Path("src").parentOrThrow();
  assertEquals(parent.toString(), cwd());
  const lastParent = Array.from(parent.ancestors()).at(-1)!;
  assertThrows(() => lastParent.parentOrThrow(), Error);
});

test("ancestors", () => {
  const srcDir = new Path("src").resolve();
  let lastDir = srcDir;
  for (const ancestor of srcDir.ancestors()) {
    assert(ancestor.toString().length < lastDir.toString().length);
    lastDir = ancestor;
  }
});

test("components", () => {
  {
    const srcDir = new Path("src").resolve();
    const components = Array.from(srcDir.components());
    for (const component of components) {
      assert(!component.includes("/"));
      assert(!component.includes("\\"));
    }
    let expectedLength = srcDir.toString().split(stdPath.sep).length;
    if (!isWindows) {
      expectedLength--; // for leading slash
    }
    assertEquals(components.length, expectedLength);
  }
  {
    const srcDir = new Path("../src");
    const components = Array.from(srcDir.components());
    assertEquals(components, ["..", "src"]);
  }
  {
    const srcDir = new Path("./src");
    const components = Array.from(srcDir.components());
    assertEquals(components, ["src"]);
  }
  // trailing slash
  {
    const srcDir = new Path("./src/");
    const components = Array.from(srcDir.components());
    assertEquals(components, ["src"]);
  }

  // current dir
  {
    const srcDir = new Path(".");
    const components = Array.from(srcDir.components());
    // todo: is this correct?
    assertEquals(components, ["."]);
  }

  // empty dir
  {
    const srcDir = new Path("src/test//asdf");
    const components = Array.from(srcDir.components());
    assertEquals(components, ["src", "test", "asdf"]); // does the same as rust
  }

  // windows prefix
  {
    const prefixed = new Path("\\\\?\\testing\\this\\out");
    const components = Array.from(prefixed.components());
    // todo: is this correct?
    assertEquals(components, ["\\\\?\\testing", "this", "out"]);
  }

  // windows leading backslash and UNC
  {
    assertEquals(Array.from(new Path("\\a\\b").components()), ["a", "b"]);
    assertEquals(
      Array.from(new Path("\\\\server\\share\\a\\b").components()),
      ["\\\\server\\share", "a", "b"],
    );
    assertEquals(
      Array.from(new Path("\\\\server\\share\\").components()),
      ["\\\\server\\share"],
    );
    assertEquals(
      Array.from(new Path("\\\\?\\UNC\\server\\share\\a\\b").components()),
      ["\\\\?\\UNC\\server\\share", "a", "b"],
    );
    assertEquals(Array.from(new Path("/").components()), []);
    assertEquals(Array.from(new Path("C:\\").components()), ["C:"]);
    assertEquals(Array.from(new Path("C:\\a\\b").components()), [
      "C:",
      "a",
      "b",
    ]);
  }
});

test("startsWith", () => {
  {
    const srcDir = new Path("src").resolve();
    const thisDir = new Path(".").resolve();
    assert(srcDir.startsWith(thisDir));
    assert(!thisDir.startsWith(srcDir));
  }
  // root and absolute vs relative
  {
    assert(new Path("/a/b/c").startsWith("/a/b"));
    assert(new Path("/a/b/c").startsWith("/a/b/"));
    assert(new Path("/a/b/c").startsWith("/"));
    assert(new Path("/").startsWith("/"));
    assert(!new Path("/").startsWith("/a"));
    assert(!new Path("/example").startsWith("/exam"));
    assert(!new Path("rel/path").startsWith("/"));
    assert(!new Path("/a/b").startsWith("a"));
    assert(!new Path("a/b").startsWith("/a"));
    assert(new Path("a/b/c").startsWith("a/b"));
    assert(!new Path("a/b").startsWith(""));
    assert(new Path(".").startsWith(""));
  }
  // windows drive, UNC, and extended-length prefixes
  {
    assert(new Path("C:\\a\\b").startsWith("C:\\"));
    assert(new Path("C:\\a\\b").startsWith("C:\\a"));
    assert(!new Path("C:\\a\\b").startsWith("a"));
    assert(!new Path("C:\\a\\b").startsWith("C:a"));
    assert(!new Path("C:a\\b").startsWith("C:\\"));
    assert(
      new Path("\\\\?\\C:\\foo\\bar").startsWith("\\\\?\\C:\\foo"),
    );
    assert(!new Path("\\\\?\\C:\\foo\\bar").startsWith("C:\\foo"));
    assert(
      new Path("\\\\server\\share\\a\\b").startsWith("\\\\server\\share"),
    );
    assert(
      new Path("\\\\server\\share\\a\\b").startsWith("\\\\server\\share\\a"),
    );
    assert(!new Path("\\\\server\\share\\a\\b").startsWith("server"));
    assert(!new Path("\\\\server\\share\\a\\b").startsWith("\\"));
    assert(
      new Path("\\\\?\\UNC\\server\\share\\a\\b").startsWith(
        "\\\\?\\UNC\\server\\share",
      ),
    );
    assert(
      new Path("\\\\?\\UNC\\server\\share\\a\\b").startsWith(
        "\\\\?\\UNC\\server\\share\\a",
      ),
    );
    assert(
      !new Path("\\\\?\\UNC\\server\\share\\a\\b").startsWith(
        "\\\\?\\UNC\\server",
      ),
    );
    assert(
      !new Path("\\\\?\\UNC\\server\\share\\a\\b").startsWith("\\\\?\\UNC"),
    );
  }
});

test("endsWith", () => {
  {
    const srcDir = new Path("src").resolve();
    const thisDir = new Path(".").resolve();
    assert(!srcDir.endsWith(thisDir));
    assert(!thisDir.endsWith(srcDir));
    assert(srcDir.endsWith("src"));
  }
  // nested
  {
    const nestedDir = new Path("src/nested");
    assert(nestedDir.endsWith("src/nested"));
  }
  // trailing slash
  {
    const nestedDir = new Path("src/nested/");
    assert(nestedDir.endsWith("src/nested"));
    assert(nestedDir.endsWith("src/nested/"));
  }
  // the same, then not
  {
    const nestedDir = new Path("src/nested").resolve();
    assert(!nestedDir.endsWith("test/src/nested"));
  }
  // root and absolute vs relative
  {
    assert(!new Path("rel/path").endsWith("/"));
    assert(!new Path("/a/b").endsWith("/"));
    assert(new Path("/").endsWith("/"));
    assert(!new Path("a/b").endsWith("/a/b"));
    assert(!new Path("/x/a/b").endsWith("/a/b"));
    assert(new Path("/a/b").endsWith("/a/b"));
    assert(!new Path("/a/b/example").endsWith("ple"));
  }
  // windows drive, UNC, and extended-length prefixes
  {
    assert(new Path("C:\\a\\b").endsWith("a\\b"));
    assert(new Path("C:\\a\\b").endsWith("C:\\a\\b"));
    assert(!new Path("C:\\a\\b").endsWith("C:\\"));
    assert(new Path("C:\\").endsWith("C:\\"));
    assert(!new Path("\\\\?\\C:\\foo\\bar").endsWith("?\\C:\\foo\\bar"));
    assert(new Path("\\\\?\\C:\\foo\\bar").endsWith("foo\\bar"));
    assert(
      new Path("\\\\?\\C:\\foo\\bar").endsWith("\\\\?\\C:\\foo\\bar"),
    );
    assert(new Path("\\\\server\\share\\a\\b").endsWith("a\\b"));
    assert(!new Path("\\\\server\\share\\a\\b").endsWith("share\\a\\b"));
    assert(
      new Path("\\\\server\\share\\a\\b").endsWith("\\\\server\\share\\a\\b"),
    );
    assert(new Path("\\\\?\\UNC\\server\\share\\a\\b").endsWith("a\\b"));
    assert(
      !new Path("\\\\?\\UNC\\server\\share\\a\\b").endsWith("share\\a\\b"),
    );
    assert(
      !new Path("\\\\?\\UNC\\server\\share\\a\\b").endsWith(
        "server\\share\\a\\b",
      ),
    );
    assert(
      new Path("\\\\?\\UNC\\server\\share\\a\\b").endsWith(
        "\\\\?\\UNC\\server\\share\\a\\b",
      ),
    );
  }
});

test("resolve with segments", () => {
  const srcDir = new Path("src").resolve();
  const assetsDir = srcDir.resolve("assets");
  assert(assetsDir.toString().endsWith("assets"));

  // should be the same object since it is known to be resolved
  assert(assetsDir === assetsDir.resolve());
});

test("known resolved", () => {
  // there are more tests elsewhere
  const srcDir = new Path("src").resolve();
  const newPath = new Path(srcDir.toString());

  // should be the same object since the existing path was resolved
  assert(newPath === newPath.resolve());

  // cloning, joining simple segments, normalizing, and parent preserve resolved status
  const cloned = new Path(srcDir);
  assert(cloned === cloned.resolve());
  const singleJoined = srcDir.join("a");
  assert(singleJoined === singleJoined.resolve());
  assertEquals(singleJoined.toString(), stdPath.join(srcDir.toString(), "a"));
  const joined = srcDir.join("a", "b.txt");
  assert(joined === joined.resolve());
  assertEquals(
    joined.toString(),
    stdPath.join(srcDir.toString(), "a", "b.txt"),
  );
  assert(joined === joined.normalize());
  const parent = joined.parent()!;
  assert(parent === parent.resolve());

  // joining onto a root path doesn't double separators
  const root = Array.from(srcDir.ancestors()).at(-1)!;
  const fromRootSingle = root.join("a");
  assert(fromRootSingle === fromRootSingle.resolve());
  assertEquals(fromRootSingle.toString(), stdPath.join(root.toString(), "a"));
  const fromRootMulti = root.join("a", "b");
  assert(fromRootMulti === fromRootMulti.resolve());
  assertEquals(
    fromRootMulti.toString(),
    stdPath.join(root.toString(), "a", "b"),
  );

  // non-simple join segments still normalize properly and validate types
  assertEquals(
    joined.join("..", "c.txt").toString(),
    stdPath.join(srcDir.toString(), "a", "c.txt"),
  );
  assertEquals(
    srcDir.join("", ".", "x").toString(),
    stdPath.join(srcDir.toString(), "x"),
  );
  assertEquals(srcDir.join(), srcDir);
  assertThrows(
    () => srcDir.join(123 as unknown as string),
    TypeError,
  );
});

test("constructor edge cases", () => {
  const upperUrl = "FILE" + import.meta.url.slice(4);
  assertEquals(new Path(upperUrl).toString(), fileURLToPath(import.meta.url));
  assertEquals(
    new Path(new URL(import.meta.url)).toString(),
    fileURLToPath(import.meta.url),
  );
  assertThrows(
    () => new Path(Symbol("bad") as unknown as string),
    Error,
    "Invalid path argument:",
  );
  assertThrows(
    () => new Path(Object.create(null) as unknown as string),
    Error,
    "Invalid path argument:",
  );
});

test("stat", async () => {
  await withTempDir(async () => {
    new Path("src").mkdirSync();
    const stat1 = await new Path("src").stat();
    assertEquals(stat1?.isDirectory(), true);
    const stat2 = await new Path("nonExistent").stat();
    assertEquals(stat2, undefined);
    const tempFile = new Path("temp.txt").writeSync("");
    const symlinkFile = new Path("other.txt");
    await symlinkFile.symlinkTo(tempFile, { kind: "absolute" });
    const stat3 = await symlinkFile.stat();
    assertEquals(stat3!.isFile(), true);
    assertEquals(stat3!.isSymbolicLink(), false);
  });
});

test("statSync", async () => {
  await withTempDir(() => {
    new Path("src").mkdirSync();
    const stat1 = new Path("src").statSync();
    assertEquals(stat1?.isDirectory(), true);
    const stat2 = new Path("nonExistent").statSync();
    assertEquals(stat2, undefined);

    const tempFile = new Path("temp.txt").writeSync("");
    const symlinkFile = new Path("other.txt");
    symlinkFile.symlinkToSync(tempFile, { kind: "absolute" });
    const stat3 = symlinkFile.statSync();
    assertEquals(stat3!.isFile(), true);
    assertEquals(stat3!.isSymbolicLink(), false);
  });
});

test("lstat", async () => {
  await withTempDir(async () => {
    new Path("src").mkdirSync();
    const stat1 = await new Path("src").lstat();
    assertEquals(stat1?.isDirectory(), true);
    const stat2 = await new Path("nonExistent").lstat();
    assertEquals(stat2, undefined);

    const symlinkFile = new Path("temp.txt");
    const otherFile = new Path("other.txt").writeSync("");
    // path ref
    await symlinkFile.symlinkTo(otherFile, { kind: "absolute" });
    const stat3 = await symlinkFile.lstat();
    assertEquals(stat3!.isSymbolicLink(), true);
  });
});

test("lstatSync", async () => {
  await withTempDir(() => {
    new Path("src").mkdirSync();
    const stat1 = new Path("src").lstatSync();
    assertEquals(stat1?.isDirectory(), true);
    const stat2 = new Path("nonExistent").lstatSync();
    assertEquals(stat2, undefined);
    const symlinkFile = new Path("temp.txt");
    const otherFile = new Path("other.txt").writeSync("");
    symlinkFile.symlinkToSync(otherFile, { kind: "absolute" });
    assertEquals(symlinkFile.lstatSync()!.isSymbolicLink(), true);
  });
});

test("withExtname", () => {
  let path = new Path("src").resolve();
  path = path.join("temp", "other");
  assertEquals(path.basename(), "other");
  assertEquals(path.extname(), undefined);
  path = path.withExtname("test");
  assertEquals(path.basename(), "other.test");
  path = path.withExtname("test2");
  assertEquals(path.basename(), "other.test2");
  assertEquals(path.extname(), ".test2");
  path = path.withExtname(".txt");
  assertEquals(path.basename(), "other.txt");
  assertEquals(path.extname(), ".txt");
  path = path.withExtname("");
  assertEquals(path.basename(), "other");
  assertEquals(path.extname(), undefined);
  path = path.withExtname("txt");
  assertEquals(path.basename(), "other.txt");
  assertEquals(path.extname(), ".txt");

  // trailing slashes
  const sep = stdPath.sep;
  assertEquals(
    new Path(`${sep}a${sep}b${sep}foo.txt${sep}`).withExtname("md").toString(),
    `${sep}a${sep}b${sep}foo.md`,
  );
  assertEquals(
    new Path(`${sep}a${sep}b${sep}foo${sep}`).withExtname("txt").toString(),
    `${sep}a${sep}b${sep}foo.txt`,
  );
  assertEquals(
    new Path(`${sep}a${sep}b${sep}foo.txt${sep}${sep}`).withExtname("")
      .toString(),
    `${sep}a${sep}b${sep}foo`,
  );
  assertEquals(
    new Path(sep).withExtname("txt").toString(),
    `${sep}.txt`,
  );
  assertEquals(
    new Path(`${sep}${sep}${sep}`).withExtname("txt").toString(),
    `${sep}.txt`,
  );
  assertEquals(
    new Path(`${sep}.hidden${sep}`).withExtname("txt").toString(),
    `${sep}.hidden.txt`,
  );
  assertEquals(
    new Path(`${sep}.hidden.txt${sep}`).withExtname("md").toString(),
    `${sep}.hidden.md`,
  );
  assertEquals(new Path("").withExtname("txt").toString(), ".txt");
});

test("withBasename", () => {
  let path = new Path("src").resolve();
  path = path.join("temp", "other");
  assertEquals(path.basename(), "other");
  path = path.withBasename("test");
  assertEquals(path.basename(), "test");
  path = path.withBasename("other.asdf");
  assertEquals(path.basename(), "other.asdf");

  // trailing slashes
  const sep = stdPath.sep;
  assertEquals(
    new Path(`${sep}a${sep}b${sep}foo${sep}`).withBasename("bar").toString(),
    `${sep}a${sep}b${sep}bar`,
  );
  assertEquals(
    new Path(`a${sep}b${sep}${sep}`).withBasename("c").toString(),
    `a${sep}c`,
  );
  assertEquals(
    new Path(sep).withBasename("bar").toString(),
    `${sep}bar`,
  );
  assertEquals(
    new Path(`${sep}${sep}${sep}`).withBasename("bar").toString(),
    `${sep}bar`,
  );
  assertEquals(
    new Path(`${sep}.hidden${sep}`).withBasename("other").toString(),
    `${sep}other`,
  );
  assertEquals(new Path("").withBasename("bar").toString(), "bar");
});

test("relative", () => {
  const path1 = new Path("src");
  const path2 = new Path(".github");
  assertEquals(
    path1.relative(path2),
    isWindows ? "..\\.github" : "../.github",
  );
});

test("exists", async () => {
  await withTempDir(async () => {
    const file = new Path("file");
    assert(!await file.exists());
    assert(!file.existsSync());
    file.writeSync("");
    assert(await file.exists());
    assert(file.existsSync());

    // path beneath a regular file behaves as not found across platforms
    const underFile = file.join("child");
    assert(!await underFile.exists());
    assert(!underFile.existsSync());
    assertEquals(await underFile.stat(), undefined);
    assertEquals(underFile.statSync(), undefined);
    assertEquals(await underFile.lstat(), undefined);
    assertEquals(underFile.lstatSync(), undefined);
    assert(!underFile.isFileSync());
    assert(!underFile.isDirSync());
    assert(!underFile.isSymlinkSync());
    assertEquals(await underFile.readMaybeBytes(), undefined);
    assertEquals(underFile.readMaybeBytesSync(), undefined);
    assertEquals(await underFile.readMaybeText(), undefined);
    assertEquals(underFile.readMaybeTextSync(), undefined);
    assertEquals(await underFile.readMaybeJson(), undefined);
    assertEquals(underFile.readMaybeJsonSync(), undefined);

    // reading a directory still throws rather than returning undefined
    const dir = new Path("dir").mkdirSync();
    await assertRejects(() => dir.readMaybeBytes(), Error);
    assertThrows(() => dir.readMaybeBytesSync(), Error);

    // ENOTDIR is still surfaced for mutating operations
    await assertRejects(() => underFile.ensureFile(), Error);
    assertThrows(() => underFile.ensureFileSync(), Error);
    await assertRejects(() => file.emptyDir(), Error);
    assertThrows(() => file.emptyDirSync(), Error);

    // broken symlinks return undefined from stat* and symlink info from lstat*
    const broken = new Path("broken-link");
    broken.symlinkToSync("missing-target", { type: "file" });
    assertEquals(await broken.stat(), undefined);
    assertEquals(broken.statSync(), undefined);
    assertEquals((await broken.lstat())?.isSymbolicLink(), true);
    assertEquals(broken.lstatSync()?.isSymbolicLink(), true);
    assert(await broken.exists());
    assert(broken.existsSync());
  });
});

test("realpath", async () => {
  await withTempDir(async (tempDir) => {
    let file = tempDir.join("file").resolve();
    file.writeSync("");
    // canonicalize (ex. /var -> /private/var on macOS)
    file = file.realPathSync();
    const symlink = new Path("other");
    symlink.symlinkToSync(file, { kind: "absolute" });
    const realAsync = await symlink.realPath();
    assertEquals(realAsync.toString(), file.toString());
    assert(realAsync === realAsync.resolve());
    const realSync = symlink.realPathSync();
    assertEquals(realSync.toString(), file.toString());
    assert(realSync === realSync.resolve());
  });
});

test("mkdir", async () => {
  await withTempDir(async () => {
    const path = new Path("dir");
    await path.mkdir();
    assert(path.isDirSync());
    path.removeSync();
    assert(!path.isDirSync());
    path.mkdirSync();
    assert(path.isDirSync());
    const nestedDir = path.join("subdir", "subsubdir", "sub");
    await assertRejects(() => nestedDir.mkdir({ recursive: false }));
    assertThrows(() => nestedDir.mkdirSync({ recursive: false }));
    assert(!nestedDir.parentOrThrow().existsSync());
    await nestedDir.mkdir();
    assert(nestedDir.existsSync());
    await path.remove({ recursive: true });
    assert(!path.existsSync());
    nestedDir.mkdirSync();
    assert(nestedDir.existsSync());
  });
});

test("symlinkTo", async () => {
  await withTempDir(async () => {
    const destFile = new Path("temp.txt").writeSync("");
    const symlinkFile = destFile.parentOrThrow().join("other.txt");
    await symlinkFile.symlinkTo(destFile, {
      kind: "absolute",
    });
    const stat = await symlinkFile.stat();
    assertEquals(stat!.isFile(), true);
    assertEquals(stat!.isSymbolicLink(), false);
    assert(symlinkFile.isSymlinkSync());

    // invalid
    await assertRejects(
      async () => {
        // @ts-expect-error should require an options bag
        await symlinkFile.symlinkTo(destFile);
      },
      Error,
      "Please specify if this symlink is absolute or relative. Otherwise provide the target text.",
    );
  });
});

test("symlinkToSync", async () => {
  await withTempDir(() => {
    const destFile = new Path("temp.txt").writeSync("");
    const symlinkFile = destFile.parentOrThrow().join("other.txt");

    // path ref
    symlinkFile.symlinkToSync(destFile, { kind: "absolute" });
    const stat = symlinkFile.statSync();
    assertEquals(stat!.isFile(), true);
    assertEquals(stat!.isSymbolicLink(), false);
    assert(symlinkFile.isSymlinkSync());

    // path ref absolute
    symlinkFile.removeSync();
    symlinkFile.symlinkToSync(destFile, { kind: "absolute" });
    assertEquals(symlinkFile.statSync()!.isFile(), true);

    // path ref relative
    symlinkFile.removeSync();
    symlinkFile.symlinkToSync(destFile, { kind: "relative" });
    assertEquals(symlinkFile.statSync()!.isFile(), true);

    // relative text
    symlinkFile.removeSync();
    symlinkFile.symlinkToSync("temp.txt");
    assertEquals(symlinkFile.statSync()!.isFile(), true);

    // invalid
    assertThrows(
      () => {
        // @ts-expect-error should require an options bag
        symlinkFile.symlinkToSync(destFile);
      },
      Error,
      "Please specify if this symlink is absolute or relative. Otherwise provide the target text.",
    );
  });
});

test("symlinkTo relative between sibling directories (issue #8)", async () => {
  await withTempDir(async (tempDir) => {
    const dirA = tempDir.join("a").mkdirSync();
    const dirB = tempDir.join("b").mkdirSync();
    const fileA = dirA.join("a.txt").writeSync("hello");
    const symlinkAtB = dirB.join("b.txt");

    await symlinkAtB.symlinkTo(fileA, { kind: "relative" });
    // the symlink must actually resolve to the target file
    assertEquals(symlinkAtB.readTextSync(), "hello");
    // and the stored target text must be the dir-relative path
    const target = await readlink(symlinkAtB.toString());
    assertEquals(target, stdPath.join("..", "a", "a.txt"));
  });
});

test("symlinkToSync relative between sibling directories (issue #8)", async () => {
  await withTempDir((tempDir) => {
    const dirA = tempDir.join("a").mkdirSync();
    const dirB = tempDir.join("b").mkdirSync();
    const fileA = dirA.join("a.txt").writeSync("hello");
    const symlinkAtB = dirB.join("b.txt");

    symlinkAtB.symlinkToSync(fileA, { kind: "relative" });
    assertEquals(symlinkAtB.readTextSync(), "hello");
    assertEquals(
      readlinkSync(symlinkAtB.toString()),
      stdPath.join("..", "a", "a.txt"),
    );
  });
});

test("symlinkTo relative across deeper directory structures", async () => {
  await withTempDir((tempDir) => {
    tempDir.join("x/y/z").mkdirSync({ recursive: true });
    tempDir.join("other").mkdirSync();
    const target = tempDir.join("other/target.txt").writeSync("data");
    const link = tempDir.join("x/y/z/link.txt");

    link.symlinkToSync(target, { kind: "relative" });
    assertEquals(link.readTextSync(), "data");
    assertEquals(
      readlinkSync(link.toString()),
      stdPath.join("..", "..", "..", "other", "target.txt"),
    );
  });
});

test("symlinkTo relative within same directory stores just the basename", async () => {
  await withTempDir(async (tempDir) => {
    const sub = tempDir.join("sub").mkdirSync();
    const target = sub.join("target.txt").writeSync("data");
    const link = sub.join("link.txt");

    link.symlinkToSync(target, { kind: "relative" });
    assertEquals(readlinkSync(link.toString()), "target.txt");

    // raw relative string target inside a subdirectory (not cwd)
    const rawLink = sub.join("raw-link.txt");
    await rawLink.symlinkTo("target.txt");
    assertEquals(rawLink.readTextSync(), "data");
    const rawLinkSync = sub.join("raw-link-sync.txt");
    rawLinkSync.symlinkToSync("target.txt");
    assertEquals(rawLinkSync.readTextSync(), "data");

    // symlink chaining to another symlink (file and directory)
    const chainedAsync = sub.join("chained-async.txt");
    await chainedAsync.symlinkTo(link, { kind: "absolute" });
    assertEquals(chainedAsync.readTextSync(), "data");
    const chainedSync = sub.join("chained-sync.txt");
    chainedSync.symlinkToSync(link, { kind: "absolute" });
    assertEquals(chainedSync.readTextSync(), "data");

    const nestedDir = sub.join("nested-dir").mkdirSync();
    nestedDir.join("item.txt").writeSync("dir-item");
    const rawDirLink = sub.join("raw-dir-link");
    await rawDirLink.symlinkTo("nested-dir");
    assertEquals(rawDirLink.join("item.txt").readTextSync(), "dir-item");
    const chainedDirLink = sub.join("chained-dir-link");
    chainedDirLink.symlinkToSync(rawDirLink, { kind: "absolute" });
    assertEquals(chainedDirLink.join("item.txt").readTextSync(), "dir-item");
  });
});

test("linkTo", async () => {
  await withTempDir(async () => {
    const destFile = new Path("temp.txt").writeSync("data");

    // async
    {
      const hardlinkFile = destFile.parentOrThrow().join("other.txt");
      await hardlinkFile.linkTo(destFile);
      const stat = hardlinkFile.statSync();
      assertEquals(stat!.isFile(), true);
      assertEquals(stat!.isSymbolicLink(), false);
      assert(!hardlinkFile.isSymlinkSync());
      assertEquals(hardlinkFile.readTextSync(), "data");
    }

    // sync
    {
      const hardlinkFile = destFile.parentOrThrow().join("sync.txt");
      hardlinkFile.linkToSync(destFile);
      assertEquals(hardlinkFile.readTextSync(), "data");
    }
  });
});

test("readDir", async () => {
  await withTempDir(async () => {
    const dir = new Path(".").resolve();
    dir.join("file1").writeSync("");
    dir.join("file2").writeSync("");
    dir.join("sub").mkdirSync();
    dir.join("link").symlinkToSync(dir.join("file1"), { kind: "absolute" });

    const entries1 = [];
    for await (const entry of dir.readDir()) {
      assert(entry.path === entry.path.resolve());
      entries1.push(entry);
    }
    const entries2 = Array.from(dir.readDirSync());
    for (const entry of entries2) {
      assert(entry.path === entry.path.resolve());
    }
    entries1.sort((a, b) => a.name.localeCompare(b.name));
    entries2.sort((a, b) => a.name.localeCompare(b.name));

    for (const entries of [entries1, entries2]) {
      assertEquals(entries.length, 4);
      assertEquals(entries.map((e) => e.name), [
        "file1",
        "file2",
        "link",
        "sub",
      ]);
      assertEquals(
        entries.map((e) => e.path.toString()),
        ["file1", "file2", "link", "sub"].map((n) => dir.join(n).toString()),
      );
      assert(entries[0].isFile() && !entries[0].isDirectory());
      assert(entries[2].isSymbolicLink() && !entries[2].isFile());
      assert(entries[3].isDirectory() && !entries[3].isFile());
    }

    // root path dirPrefix does not double separators
    const root = Array.from(dir.ancestors()).at(-1)!;
    for (const entry of root.readDirSync()) {
      assertEquals(
        entry.path.toString(),
        stdPath.join(root.toString(), entry.name),
      );
      assert(entry.path === entry.path.resolve());
      break;
    }

    const filePaths1 = [];
    for await (const path of dir.readDirFilePaths()) {
      assert(path === path.resolve());
      filePaths1.push(path.toString());
    }
    const filePaths2 = Array.from(dir.readDirFilePathsSync()).map((p) => {
      assert(p === p.resolve());
      return p.toString();
    });
    filePaths1.sort();
    filePaths2.sort();
    assertEquals(filePaths1, filePaths2);
    assertEquals(filePaths1, [
      dir.join("file1").toString(),
      dir.join("file2").toString(),
    ]);
  });
});

test("readBytes", async () => {
  await withTempDir(async () => {
    const file = new Path("file.txt");
    const bytes = new TextEncoder().encode("asdf");
    file.writeSync(bytes);
    const syncBytes = file.readBytesSync();
    const asyncBytes = await file.readBytes();
    assertEquals(syncBytes, bytes);
    assertEquals(asyncBytes, bytes);
    assertEquals(Object.getPrototypeOf(syncBytes), Uint8Array.prototype);
    assertEquals(Object.getPrototypeOf(asyncBytes), Uint8Array.prototype);
    assertEquals(syncBytes.byteOffset, 0);
    assertEquals(syncBytes.buffer.byteLength, syncBytes.byteLength);
    assertEquals(asyncBytes.byteOffset, 0);
    assertEquals(asyncBytes.buffer.byteLength, asyncBytes.byteLength);

    // empty file and large file (non-pooled backing buffer)
    const emptyFile = new Path("empty.bin").writeSync(new Uint8Array(0));
    const emptySync = emptyFile.readBytesSync();
    const emptyAsync = await emptyFile.readBytes();
    assertEquals(Object.getPrototypeOf(emptySync), Uint8Array.prototype);
    assertEquals(Object.getPrototypeOf(emptyAsync), Uint8Array.prototype);
    assertEquals(emptySync.byteOffset, 0);
    assertEquals(emptySync.buffer.byteLength, 0);
    assertEquals(emptyAsync.byteOffset, 0);
    assertEquals(emptyAsync.buffer.byteLength, 0);
    assertEquals(emptySync, new Uint8Array(0));
    assertEquals(emptyAsync, new Uint8Array(0));

    const large = new Uint8Array(128 * 1024);
    large[0] = 42;
    large[large.length - 1] = 99;
    const largeFile = new Path("large.bin").writeSync(large);
    const largeSync = largeFile.readBytesSync();
    const largeAsync = await largeFile.readBytes();
    assertEquals(Object.getPrototypeOf(largeSync), Uint8Array.prototype);
    assertEquals(Object.getPrototypeOf(largeAsync), Uint8Array.prototype);
    assertEquals(largeSync.byteOffset, 0);
    assertEquals(largeSync.buffer.byteLength, large.byteLength);
    assertEquals(largeAsync.byteOffset, 0);
    assertEquals(largeAsync.buffer.byteLength, large.byteLength);
    assertEquals(largeSync, large);
    assertEquals(largeAsync, large);

    const nonExistent = new Path("not-exists");
    assertThrows(() => nonExistent.readBytesSync());
    await assertRejects(() => nonExistent.readBytes());
  });
});

test("readMaybeBytes", async () => {
  await withTempDir(async () => {
    const file = new Path("file.txt");
    const bytes = new TextEncoder().encode("asdf");
    await file.write(bytes);
    assertEquals(file.readMaybeBytesSync(), bytes);
    assertEquals(await file.readMaybeBytes(), bytes);
    const nonExistent = new Path("not-exists");
    assertEquals(await nonExistent.readMaybeBytes(), undefined);
    assertEquals(nonExistent.readMaybeBytesSync(), undefined);
  });
});

test("readText", async () => {
  await withTempDir(async () => {
    const file = new Path("file.txt");
    file.writeSync("asdf");
    assertEquals(file.readTextSync(), "asdf");
    assertEquals(await file.readText(), "asdf");
    const nonExistent = new Path("not-exists");
    assertThrows(() => nonExistent.readTextSync());
    await assertRejects(() => nonExistent.readText());
  });
});

test("readMaybeText", async () => {
  await withTempDir(async () => {
    const file = new Path("file.txt");
    file.writeSync("asdf");
    assertEquals(file.readMaybeTextSync(), "asdf");
    assertEquals(await file.readMaybeText(), "asdf");
    const nonExistent = new Path("not-exists");
    assertEquals(await nonExistent.readMaybeText(), undefined);
    assertEquals(nonExistent.readMaybeTextSync(), undefined);
  });
});

test("lines", async () => {
  await withTempDir(async () => {
    const file = new Path("file.txt");
    const cases: { content: string; expected: string[] }[] = [
      // trailing newline is not a blank line
      { content: "a\nb\n", expected: ["a", "b"] },
      // no trailing newline
      { content: "a\nb", expected: ["a", "b"] },
      // \r\n line endings
      { content: "a\r\nb\r\n", expected: ["a", "b"] },
      // embedded blank lines are preserved
      { content: "a\n\nb", expected: ["a", "", "b"] },
      // double trailing newline drops only one
      { content: "a\n\n", expected: ["a", ""] },
      // standalone \r is part of the line
      { content: "a\rb\n", expected: ["a\rb"] },
      // trailing standalone \r without \n is preserved
      { content: "a\r", expected: ["a\r"] },
      { content: "a\r\nb\r", expected: ["a", "b\r"] },
      { content: "\r", expected: ["\r"] },
      { content: "\r\r\n", expected: ["\r"] },
      { content: "\n\r", expected: ["", "\r"] },
      // UTF-8 BOM is preserved consistently across lines* and linesIter*
      { content: "\uFEFFa\nb\n", expected: ["\uFEFFa", "b"] },
      { content: "\uFEFF", expected: ["\uFEFF"] },
      // empty file
      { content: "", expected: [] },
      // single newline
      { content: "\n", expected: [""] },
      { content: "\r\n", expected: [""] },
    ];
    for (const { content, expected } of cases) {
      file.writeSync(content);
      assertEquals(await file.lines(), expected, `lines ${inspect(content)}`);
      assertEquals(
        file.linesSync(),
        expected,
        `linesSync ${inspect(content)}`,
      );
      const iterAsync: string[] = [];
      for await (const line of file.linesIter()) iterAsync.push(line);
      assertEquals(iterAsync, expected, `linesIter ${inspect(content)}`);
      assertEquals(
        Array.from(file.linesIterSync()),
        expected,
        `linesIterSync ${inspect(content)}`,
      );
    }
  });
});

test("linesIter streams across read-buffer boundaries", async () => {
  await withTempDir(async () => {
    const file = new Path("big.txt");
    // build ~200KB across ~2000 lines with mixed \n and \r\n,
    // larger than the 64KB internal read buffer
    const expected: string[] = [];
    const parts: string[] = [];
    for (let i = 0; i < 2000; i++) {
      const line = `line-${i}-` + "x".repeat((i % 97) + 5);
      expected.push(line);
      parts.push(line);
      parts.push(i % 2 === 0 ? "\n" : "\r\n");
    }
    file.writeSync(parts.join(""));

    const asyncLines: string[] = [];
    for await (const line of file.linesIter()) asyncLines.push(line);
    assertEquals(asyncLines, expected);
    assertEquals(Array.from(file.linesIterSync()), expected);

    // early consumer break exercises cleanup in finally
    const earlyAsync: string[] = [];
    for await (const line of file.linesIter()) {
      earlyAsync.push(line);
      if (earlyAsync.length === 3) break;
    }
    assertEquals(earlyAsync, expected.slice(0, 3));
    const earlySync: string[] = [];
    for (const line of file.linesIterSync()) {
      earlySync.push(line);
      if (earlySync.length === 3) break;
    }
    assertEquals(earlySync, expected.slice(0, 3));

    // \r\n split exactly across the 64KB chunk boundary
    const boundaryLine = "a".repeat(65535);
    const splitCrLf = new Path("split-crlf.txt");
    splitCrLf.writeSync(boundaryLine + "\r\nsecond\r\n");
    const splitAsync: string[] = [];
    for await (const line of splitCrLf.linesIter()) splitAsync.push(line);
    assertEquals(splitAsync, [boundaryLine, "second"]);
    assertEquals(Array.from(splitCrLf.linesIterSync()), [
      boundaryLine,
      "second",
    ]);

    // 3-chunk pending line with \r\n split right on the 128KB boundary (nl === 0)
    const pendingBoundaryLine = "p".repeat(65536 * 2 - 1);
    const pendingCrLf = new Path("pending-crlf.txt");
    pendingCrLf.writeSync(pendingBoundaryLine + "\r\nnext");
    const pendingAsync: string[] = [];
    for await (const line of pendingCrLf.linesIter()) pendingAsync.push(line);
    assertEquals(pendingAsync, [pendingBoundaryLine, "next"]);
    assertEquals(Array.from(pendingCrLf.linesIterSync()), [
      pendingBoundaryLine,
      "next",
    ]);

    // multi-chunk line spanning >2 read buffers (with \r\n at end, and without \n at EOF)
    const longLine = "z".repeat(200_000);
    const longFile = new Path("long.txt");
    longFile.writeSync(longLine + "\r\n" + longLine);
    const longAsync: string[] = [];
    for await (const line of longFile.linesIter()) longAsync.push(line);
    assertEquals(longAsync, [longLine, longLine]);
    assertEquals(Array.from(longFile.linesIterSync()), [longLine, longLine]);

    // multi-byte UTF-8 character split across the 64KB chunk boundary
    const utf8Boundary = "a".repeat(65534) + "😀\nnext";
    const utf8File = new Path("utf8-boundary.txt");
    utf8File.writeSync(utf8Boundary);
    const utf8Async: string[] = [];
    for await (const line of utf8File.linesIter()) utf8Async.push(line);
    assertEquals(utf8Async, ["a".repeat(65534) + "😀", "next"]);
    assertEquals(Array.from(utf8File.linesIterSync()), [
      "a".repeat(65534) + "😀",
      "next",
    ]);

    // truncated invalid UTF-8 at EOF across bare, post-newline, remainder, and pending paths
    const truncatedPrefix = new Uint8Array(65536 * 2 + 2);
    truncatedPrefix.fill(0x61, 0, 65536 * 2);
    truncatedPrefix[65536 * 2] = 0xf0;
    truncatedPrefix[65536 * 2 + 1] = 0x9f;
    const truncatedCases: { bytes: Uint8Array; expected: string[] }[] = [
      { bytes: new Uint8Array([0xf0, 0x9f]), expected: ["\uFFFD"] },
      {
        bytes: new Uint8Array([0x61, 0x0a, 0xf0, 0x9f]),
        expected: ["a", "\uFFFD"],
      },
      { bytes: new Uint8Array([0x61, 0xf0, 0x9f]), expected: ["a\uFFFD"] },
      {
        bytes: truncatedPrefix,
        expected: ["a".repeat(65536 * 2) + "\uFFFD"],
      },
    ];
    const truncFile = new Path("truncated.bin");
    for (const { bytes, expected: exp } of truncatedCases) {
      truncFile.writeSync(bytes);
      assertEquals(await truncFile.lines(), exp);
      assertEquals(truncFile.linesSync(), exp);
      const gotAsync: string[] = [];
      for await (const line of truncFile.linesIter()) gotAsync.push(line);
      assertEquals(gotAsync, exp);
      assertEquals(Array.from(truncFile.linesIterSync()), exp);
    }

    // pre-aborted AbortSignal rejects before opening even a nonexistent path
    const controller = new AbortController();
    controller.abort(new Error("aborted-lines"));
    const missing = new Path("does-not-exist.txt");
    await assertRejects(
      async () => {
        for await (
          const _ of missing.linesIter({ signal: controller.signal })
        ) {
          // unreachable
        }
      },
      Error,
      "aborted-lines",
    );

    // mid-iteration AbortSignal stops immediately within a single chunk
    const shortFile = new Path("short.txt").writeSync("l1\nl2\nl3\nl4\n");
    const midController = new AbortController();
    const seen: string[] = [];
    await assertRejects(
      async () => {
        for await (
          const line of shortFile.linesIter({ signal: midController.signal })
        ) {
          seen.push(line);
          midController.abort(new Error("aborted-mid-chunk"));
        }
      },
      Error,
      "aborted-mid-chunk",
    );
    assertEquals(seen, ["l1"]);
  });
});

test("readJson", async () => {
  await withTempDir(async () => {
    const file = new Path("file.txt");
    file.writeJsonSync({ test: 123 });
    let data = file.readJsonSync();
    assertEquals(data, { test: 123 });
    data = await file.readJson();
    assertEquals(data, { test: 123 });
  });
});

test("readMaybeJson", async () => {
  await withTempDir(async () => {
    const file = new Path("file.json");
    file.writeJsonSync({ test: 123 });
    let data = file.readMaybeJsonSync();
    assertEquals(data, { test: 123 });
    data = await file.readMaybeJson();
    assertEquals(data, { test: 123 });
    const nonExistent = new Path("not-exists");
    data = nonExistent.readMaybeJsonSync();
    assertEquals(data, undefined);
    data = await nonExistent.readMaybeJson();
    assertEquals(data, undefined);

    file.writeSync("1 23 532lkjladf asd");
    assertThrows(
      () => file.readMaybeJsonSync(),
      Error,
      "Failed parsing JSON in 'file.json'.",
    );
    await assertRejects(
      () => file.readMaybeJson(),
      Error,
      "Failed parsing JSON in 'file.json'.",
    );
  });
});

test("write", async () => {
  await withTempDir(async (dir) => {
    // these should all handle creating the directory when it doesn't exist
    const file1 = dir.join("subDir1/file.txt");
    const file2 = dir.join("subDir2/file.txt");
    const file3 = dir.join("subDir3/file.txt");
    const file4 = dir.join("subDir4/file.txt");

    await file1.write("test");
    assertEquals(file1.readTextSync(), "test");

    file2.writeSync("test");
    assertEquals(file2.readTextSync(), "test");
    file2.writeSync("\ntest", { append: true });
    assertEquals(file2.readTextSync(), "test\ntest");

    await file3.write(new TextEncoder().encode("test"));
    assertEquals(file3.readTextSync(), "test");

    file4.writeSync(new TextEncoder().encode("test"));
    assertEquals(file4.readTextSync(), "test");

    // writing on top of a file should surface the original filesystem error
    const fileOnFile = file1.join("fileOnFile");
    await assertRejects(() => fileOnFile.write("asdf"), Error);
    assertThrows(() => fileOnFile.writeSync("asdf"), Error);

    // create: false should not create missing parent dirs or files
    const missingDirFile = dir.join("shouldNotExist/file.txt");
    await assertRejects(
      () => missingDirFile.write("x", { create: false }),
      Error,
    );
    assertThrows(
      () => missingDirFile.writeSync("x", { create: false }),
      Error,
    );
    assert(!missingDirFile.parentOrThrow().existsSync());
    // create: false succeeds on existing files (both string and Uint8Array)
    await file1.write("updated", { create: false });
    assertEquals(file1.readTextSync(), "updated");
    file1.writeSync("updated2", { create: false });
    assertEquals(file1.readTextSync(), "updated2");
    await file1.write(new TextEncoder().encode("bytes1"), { create: false });
    assertEquals(file1.readTextSync(), "bytes1");
    file1.writeSync(new TextEncoder().encode("bytes2"), { create: false });
    assertEquals(file1.readTextSync(), "bytes2");
    await file1.write("", { create: false });
    assertEquals(file1.readTextSync(), "");
    file1.writeSync("nonempty", { create: false });
    file1.writeSync("", { create: false });
    assertEquals(file1.readTextSync(), "");
    await file1.write("restored", { create: false });
    assertEquals(file1.readTextSync(), "restored");
    const liveCreateFalseController = new AbortController();
    await file1.write("live", {
      create: false,
      signal: liveCreateFalseController.signal,
    });
    assertEquals(file1.readTextSync(), "live");
    const abortedCreateFalseController = new AbortController();
    abortedCreateFalseController.abort(new Error("aborted-create-false"));
    await assertRejects(
      () =>
        file1.write("nope", {
          create: false,
          signal: abortedCreateFalseController.signal,
        }),
      Error,
      "aborted-create-false",
    );
    assertEquals(file1.readTextSync(), "live");

    // createNew fails if the file already exists
    await assertRejects(() => file1.write("x", { createNew: true }), Error);
    assertThrows(() => file1.writeSync("x", { createNew: true }), Error);
    const createdNew = dir.join("createdNewDir/file.txt");
    await createdNew.write("fresh", { create: false, createNew: true });
    assertEquals(createdNew.readTextSync(), "fresh");

    // live (non-aborted) AbortSignal and mode options
    const liveController = new AbortController();
    const signalFile = dir.join("with-signal.txt");
    await signalFile.write("ok", { signal: liveController.signal });
    assertEquals(signalFile.readTextSync(), "ok");
    if (!isWindows) {
      const modeFileAsync = dir.join("mode-async.txt");
      await modeFileAsync.write("m", { mode: 0o600 });
      assertEquals(modeFileAsync.statSync()!.mode & 0o777, 0o600);
      const modeFileSync = dir.join("mode-sync.txt");
      modeFileSync.writeSync("m", { mode: 0o600 });
      assertEquals(modeFileSync.statSync()!.mode & 0o777, 0o600);
    }
  });
});

test("writeJson", async () => {
  await withTempDir(async () => {
    const path = new Path("file.json");
    await path.writeJson({
      prop: "test",
    });
    assertEquals(path.readTextSync(), `{"prop":"test"}\n`);
    await path.writeJson({
      prop: 1,
    });
    // should truncate
    assertEquals(path.readTextSync(), `{"prop":1}\n`);
    await path.writeJson(null);
    assertEquals(path.readTextSync(), "null\n");

    path.writeJsonSync({
      asdf: "test",
    });
    assertEquals(path.readTextSync(), `{"asdf":"test"}\n`);
    path.writeJsonSync({
      asdf: 1,
    });
    // should truncate
    assertEquals(path.readTextSync(), `{"asdf":1}\n`);

    // non-serializable values reject/throw instead of writing "undefined\n"
    await assertRejects(() => path.writeJson(undefined), TypeError);
    assertThrows(() => path.writeJsonSync(undefined), TypeError);
    assertThrows(() => path.writeJsonSync(() => {}), TypeError);
    assertEquals(path.readTextSync(), `{"asdf":1}\n`);
  });
});

test("writeJsonPretty", async () => {
  await withTempDir(async () => {
    const path = new Path("file.json");
    await path.writeJsonPretty({
      prop: "test",
    });
    assertEquals(path.readTextSync(), `{\n  "prop": "test"\n}\n`);
    await path.writeJsonPretty({
      prop: 1,
    });
    // should truncate
    assertEquals(path.readTextSync(), `{\n  "prop": 1\n}\n`);

    path.writeJsonPrettySync({
      asdf: "test",
    });
    assertEquals(path.readTextSync(), `{\n  "asdf": "test"\n}\n`);
    path.writeJsonPrettySync({
      asdf: 1,
    });
    // should truncate
    assertEquals(path.readTextSync(), `{\n  "asdf": 1\n}\n`);

    await assertRejects(() => path.writeJsonPretty(undefined), TypeError);
    assertThrows(() => path.writeJsonPrettySync(undefined), TypeError);
  });
});

test("create", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("long-existing-text");
    let file = await path.create();
    assert(file instanceof FsFileWrapper);
    assert(file instanceof FsFile);
    await file.writeText("asdf");
    file.close();
    assertEquals(path.readTextSync(), "asdf");

    path.removeSync();
    file = await path.create();
    await file.writeBytes(new TextEncoder().encode("bytes"));
    file.close();
    assertEquals(path.readTextSync(), "bytes");

    file = path.createSync();
    file.writeTextSync("sync");
    file.close();
    assertEquals(path.readTextSync(), "sync");

    path.removeSync();
    file = path.createSync();
    file.writeBytesSync(new TextEncoder().encode("sync-bytes"));
    file.close();
    assertEquals(path.readTextSync(), "sync-bytes");
  });
});

test("createNew", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("text");
    await assertRejects(() => path.createNew());
    path.removeSync();
    let file = await path.createNew();
    file.close();
    assertThrows(() => path.createNewSync());
    path.removeSync();
    file = path.createNewSync();
    file.close();
  });
});

test("open", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("text");
    let file = await path.open({ write: true });
    await file.write("1");
    file.writeSync("2");
    file.close();
    file = path.openSync({ write: true, append: true });
    await file.write(new TextEncoder().encode("3"));
    file.close();
    // double close is a safe no-op
    file.close();
    assertEquals(path.readTextSync(), "12xt3");

    // truncate alone implies write access and actually shrinks existing content
    const truncFile = path.openSync({ truncate: true });
    truncFile.writeAllSync("hi");
    await truncFile.writeAll(new TextEncoder().encode("!"));
    truncFile.close();
    assertEquals(path.readTextSync(), "hi!");

    const truncAsync = await path.open({ truncate: true });
    await truncAsync.writeAll("ok");
    truncAsync.close();
    assertEquals(path.readTextSync(), "ok");

    const truncEmpty = await path.open({ truncate: true });
    truncEmpty.close();
    assertEquals(path.readTextSync(), "");

    const truncMissing = new Path("missing-truncate.txt");
    await assertRejects(() => truncMissing.open({ truncate: true }), Error);
    assertThrows(() => truncMissing.openSync({ truncate: true }), Error);
    assert(!truncMissing.existsSync());
  });
});

test("remove", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("text");
    assert(path.existsSync());
    assert(!path.removeSync().existsSync());
    path.writeSync("asdf");
    assert(path.existsSync());
    assert(!(await path.remove()).existsSync());

    // empty directory and non-empty directory
    const emptyDir1 = new Path("empty1").mkdirSync();
    await emptyDir1.remove();
    assert(!emptyDir1.existsSync());
    const emptyDir2 = new Path("empty2").mkdirSync();
    emptyDir2.removeSync();
    assert(!emptyDir2.existsSync());

    const nonEmpty = new Path("non-empty").mkdirSync();
    nonEmpty.join("child.txt").writeSync("x");
    await assertRejects(() => nonEmpty.remove(), Error);
    assertThrows(() => nonEmpty.removeSync(), Error);
    await nonEmpty.remove({ recursive: true });
    assert(!nonEmpty.existsSync());

    // removing a symlink removes the link, not its target
    const target = new Path("target.txt").writeSync("keep");
    const link1 = new Path("link1");
    link1.symlinkToSync(target, { kind: "absolute" });
    await link1.remove();
    assert(!link1.existsSync());
    assertEquals(target.readTextSync(), "keep");

    const dirTarget = new Path("dir-target").mkdirSync();
    dirTarget.join("nested.txt").writeSync("keep");
    const dirLinkSync = new Path("dir-link-sync");
    dirLinkSync.symlinkToSync(dirTarget, { kind: "absolute" });
    dirLinkSync.removeSync();
    assert(!dirLinkSync.existsSync());
    assertEquals(dirTarget.join("nested.txt").readTextSync(), "keep");

    const dirLinkAsync = new Path("dir-link-async");
    await dirLinkAsync.symlinkTo(dirTarget, { kind: "absolute" });
    await dirLinkAsync.remove();
    assert(!dirLinkAsync.existsSync());
    assertEquals(dirTarget.join("nested.txt").readTextSync(), "keep");

    // missing path and empty path throw without touching cwd
    await assertRejects(() => new Path("missing").remove(), Error);
    assertThrows(() => new Path("missing").removeSync(), Error);
    await assertRejects(() => new Path("").remove(), Error);
    assertThrows(() => new Path("").removeSync(), Error);
    await assertRejects(() => new Path("").remove({ recursive: true }), Error);
    assertThrows(() => new Path("").removeSync({ recursive: true }), Error);
    assert(target.existsSync());

    // trailing separators on files, symlinks, and missing paths reject without touching targets
    for (const sep of isWindows ? ["\\", "/"] : ["/"]) {
      const trailingSlashFile = new Path(`target.txt${sep}`);
      await assertRejects(() => trailingSlashFile.remove(), Error);
      assertThrows(() => trailingSlashFile.removeSync(), Error);
      await assertRejects(
        () => trailingSlashFile.remove({ recursive: true }),
        Error,
      );
      assertThrows(
        () => trailingSlashFile.removeSync({ recursive: true }),
        Error,
      );
      assert(target.existsSync());

      const trailingMissing = new Path(`missing-dir${sep}`);
      await assertRejects(() => trailingMissing.remove(), Error);
      assertThrows(() => trailingMissing.removeSync(), Error);
      await assertRejects(
        () => trailingMissing.remove({ recursive: true }),
        Error,
      );
      assertThrows(
        () => trailingMissing.removeSync({ recursive: true }),
        Error,
      );
    }

    const trailingFileLink = new Path("trailing-file-link");
    trailingFileLink.symlinkToSync(target, { kind: "absolute" });
    const trailingDirLink = new Path("trailing-dir-link");
    trailingDirLink.symlinkToSync(dirTarget, { kind: "absolute" });
    const trailingBrokenLink = new Path("trailing-broken-link");
    trailingBrokenLink.symlinkToSync("no-such-entry", { type: "file" });
    for (
      const linkName of [
        "trailing-file-link",
        "trailing-dir-link",
        "trailing-broken-link",
      ]
    ) {
      const p = new Path(`${linkName}${stdPath.sep}`);
      await assertRejects(() => p.remove(), Error);
      assertThrows(() => p.removeSync(), Error);
      await assertRejects(() => p.remove({ recursive: true }), Error);
      assertThrows(() => p.removeSync({ recursive: true }), Error);
    }
    assert(trailingFileLink.isSymlinkSync());
    assert(trailingDirLink.isSymlinkSync());
    assert(trailingBrokenLink.isSymlinkSync());
    assertEquals(dirTarget.join("nested.txt").readTextSync(), "keep");

    // trailing separator on real directories removes empty/recursive dirs and rejects non-empty non-recursive
    const trailingDirAsync = new Path("trailing-empty-async").mkdirSync();
    await new Path(`trailing-empty-async${stdPath.sep}`).remove();
    assert(!trailingDirAsync.existsSync());
    const trailingDirSync = new Path("trailing-empty-sync").mkdirSync();
    new Path(`trailing-empty-sync${stdPath.sep}`).removeSync();
    assert(!trailingDirSync.existsSync());

    const trailingNonEmpty = new Path("trailing-non-empty").mkdirSync();
    trailingNonEmpty.join("child.txt").writeSync("keep");
    await assertRejects(
      () => new Path(`trailing-non-empty${stdPath.sep}`).remove(),
      Error,
    );
    assertThrows(
      () => new Path(`trailing-non-empty${stdPath.sep}`).removeSync(),
      Error,
    );
    assertEquals(trailingNonEmpty.join("child.txt").readTextSync(), "keep");
    await new Path(`trailing-non-empty${stdPath.sep}`).remove({
      recursive: true,
    });
    assert(!trailingNonEmpty.existsSync());

    const trailingNonEmptySync = new Path("trailing-non-empty-sync")
      .mkdirSync();
    trailingNonEmptySync.join("child.txt").writeSync("keep");
    new Path(`trailing-non-empty-sync${stdPath.sep}`).removeSync({
      recursive: true,
    });
    assert(!trailingNonEmptySync.existsSync());

    // dot-ending paths reject without deleting cwd or the target directory
    const dotSub = new Path("dot-sub").mkdirSync();
    await assertRejects(() => new Path(`.${stdPath.sep}`).remove(), Error);
    assertThrows(() => new Path(`.${stdPath.sep}`).removeSync(), Error);
    await assertRejects(
      () => new Path(`.${stdPath.sep}`).remove({ recursive: true }),
      Error,
    );
    assertThrows(
      () => new Path(`.${stdPath.sep}`).removeSync({ recursive: true }),
      Error,
    );
    await assertRejects(
      () => new Path(`dot-sub${stdPath.sep}.`).remove(),
      Error,
    );
    assertThrows(
      () => new Path(`dot-sub${stdPath.sep}.`).removeSync(),
      Error,
    );
    assert(dotSub.isDirSync());
  });
});

test("ensureRemove", async () => {
  await withTempDir(async () => {
    const missing = new Path("does-not-exist");
    await missing.ensureRemove();
    missing.ensureRemoveSync();
    await missing.ensureRemove({ recursive: true });
    missing.ensureRemoveSync({ recursive: true });

    const file = new Path("file.txt").writeSync("x");
    // empty path does not touch cwd
    await new Path("").ensureRemove();
    new Path("").ensureRemoveSync();
    await new Path("").ensureRemove({ recursive: true });
    new Path("").ensureRemoveSync({ recursive: true });
    assert(file.existsSync());

    // trailing separators on files, symlinks, and missing paths are no-ops without touching targets
    for (const sep of isWindows ? ["\\", "/"] : ["/"]) {
      await new Path(`file.txt${sep}`).ensureRemove();
      new Path(`file.txt${sep}`).ensureRemoveSync();
      await new Path(`file.txt${sep}`).ensureRemove({ recursive: true });
      new Path(`file.txt${sep}`).ensureRemoveSync({ recursive: true });
      assert(file.existsSync());

      await new Path(`no-such-dir${sep}`).ensureRemove();
      new Path(`no-such-dir${sep}`).ensureRemoveSync();
      await new Path(`no-such-dir${sep}`).ensureRemove({ recursive: true });
      new Path(`no-such-dir${sep}`).ensureRemoveSync({ recursive: true });
    }

    const linkTargetDir = new Path("link-target-dir").mkdirSync();
    linkTargetDir.join("keep.txt").writeSync("keep");
    const linkToDir = new Path("link-to-dir");
    linkToDir.symlinkToSync(linkTargetDir, { kind: "absolute" });
    await new Path(`link-to-dir${stdPath.sep}`).ensureRemove();
    new Path(`link-to-dir${stdPath.sep}`).ensureRemoveSync();
    await new Path(`link-to-dir${stdPath.sep}`).ensureRemove({
      recursive: true,
    });
    new Path(`link-to-dir${stdPath.sep}`).ensureRemoveSync({ recursive: true });
    assert(linkToDir.isSymlinkSync());
    assertEquals(linkTargetDir.join("keep.txt").readTextSync(), "keep");

    // dot-ending paths still reject instead of deleting cwd
    await assertRejects(
      () => new Path(`.${stdPath.sep}`).ensureRemove(),
      Error,
    );
    assertThrows(() => new Path(`.${stdPath.sep}`).ensureRemoveSync(), Error);
    await assertRejects(
      () => new Path(`.${stdPath.sep}`).ensureRemove({ recursive: true }),
      Error,
    );
    assertThrows(
      () => new Path(`.${stdPath.sep}`).ensureRemoveSync({ recursive: true }),
      Error,
    );

    // path beneath regular file is treated as not found
    await file.join("child").ensureRemove();
    file.join("child").ensureRemoveSync();
    await file.join("child").ensureRemove({ recursive: true });
    file.join("child").ensureRemoveSync({ recursive: true });

    await file.ensureRemove();
    assert(!file.existsSync());
    file.writeSync("y");
    file.ensureRemoveSync();
    assert(!file.existsSync());

    const dir = new Path("dir").mkdirSync();
    dir.join("sub/a.txt").writeSync("a");
    await assertRejects(() => dir.ensureRemove(), Error);
    assertThrows(() => dir.ensureRemoveSync(), Error);
    await dir.ensureRemove({ recursive: true });
    assert(!dir.existsSync());

    dir.join("sub/b.txt").writeSync("b");
    dir.ensureRemoveSync({ recursive: true });
    assert(!dir.existsSync());
  });
});

test("emptyDir", async () => {
  await withTempDir(async (path) => {
    const dir = path.join("subDir").mkdirSync();
    const file = dir.join("file.txt").writeSync("text");
    const subDir = dir.join("subDir").mkdirSync();
    subDir.join("test").writeSync("");
    // exceed concurrency limit to exercise worker pool
    for (let i = 0; i < 25; i++) {
      dir.join(`extra-${i}.txt`).writeSync("x");
    }
    assert((await dir.emptyDir()).existsSync());
    assert(!file.existsSync());
    assert(!subDir.existsSync());
    assertEquals(Array.from(dir.readDirSync()).length, 0);
    assert(dir.existsSync());

    // emptying an already-empty dir and creating a missing dir
    await dir.emptyDir();
    const missing = path.join("missing/nested");
    await missing.emptyDir();
    assert(missing.isDirSync());

    // empty path rejects without touching cwd
    const sentinel = path.join("sentinel.txt").writeSync("stay");
    await assertRejects(() => new Path("").emptyDir(), Error);
    assert(sentinel.existsSync());

    // worker error waits for sibling deletions and surfaces cleanly
    if (!isWindows && process.getuid?.() !== 0) {
      const lockedParent = path.join("locked-parent").mkdirSync();
      const lockedDir = lockedParent.join("locked").mkdirSync();
      lockedDir.join("stuck.txt").writeSync("x");
      for (let i = 0; i < 20; i++) {
        lockedParent.join(`removable-${i}.txt`).writeSync("x");
      }
      lockedDir.chmodSync(0o500);
      try {
        await assertRejects(() => lockedParent.emptyDir(), Error);
      } finally {
        lockedDir.chmodSync(0o700);
      }
    }
  });
});

test("emptyDirSync", async () => {
  await withTempDir((path) => {
    const dir = path.join("subDir").mkdirSync();
    const file = dir.join("file.txt").writeSync("text");
    const subDir = dir.join("subDir").mkdirSync();
    subDir.join("test").writeSync("");
    assert(dir.emptyDirSync().existsSync());
    assert(!file.existsSync());
    assert(!subDir.existsSync());
    assert(dir.existsSync());

    dir.emptyDirSync();
    const missing = path.join("missing/nested");
    missing.emptyDirSync();
    assert(missing.isDirSync());

    const sentinel = path.join("sentinel.txt").writeSync("stay");
    assertThrows(() => new Path("").emptyDirSync(), Error);
    assert(sentinel.existsSync());
  });
});

test("ensureDir", async () => {
  await withTempDir(async (path) => {
    const dir = path.join("subDir").mkdirSync();
    const file = dir.join("file.txt").writeSync("text");
    const subDir = dir.join("subDir").mkdirSync();
    subDir.join("test").writeSync("");
    assert((await dir.ensureDir()).existsSync());
    assert(file.existsSync());
    assert(subDir.existsSync());
    assert((await subDir.join("sub/sub").ensureDir()).existsSync());
  });
});

test("ensureDirSync", async () => {
  await withTempDir((path) => {
    const dir = path.join("subDir").mkdirSync();
    const file = dir.join("file.txt").writeSync("text");
    const subDir = dir.join("subDir").mkdirSync();
    subDir.join("test").writeSync("");
    assert(dir.ensureDirSync().isDirSync());
    assert(file.existsSync());
    assert(subDir.existsSync());
    assert(subDir.join("sub/sub").ensureDirSync().isDirSync());
  });
});

test("ensureFile", async () => {
  await withTempDir(async (path) => {
    const dir = path.join("subDir");
    const file = dir.join("file.txt");
    assert((await file.ensureFile()).isFileSync());
    assert(dir.join("sub.txt").ensureFileSync().isFileSync());

    // existing file content is not modified
    file.writeSync("keep me");
    await file.ensureFile();
    file.ensureFileSync();
    assertEquals(file.readTextSync(), "keep me");

    // concurrent ensureFile calls on the same new file succeed without truncating
    const concurrent = path.join("concurrent/file.txt");
    await Promise.all([
      concurrent.ensureFile(),
      concurrent.ensureFile(),
      concurrent.ensureFile(),
    ]);
    assert(concurrent.isFileSync());

    // symlink to an existing file succeeds without modifying target
    const fileLink = path.join("file-link.txt");
    fileLink.symlinkToSync(file, { kind: "absolute" });
    await fileLink.ensureFile();
    fileLink.ensureFileSync();
    assertEquals(file.readTextSync(), "keep me");

    // directory, symlink to directory, and broken symlink throw
    await assertRejects(() => dir.ensureFile(), Error, "is not a file");
    assertThrows(() => dir.ensureFileSync(), Error, "is not a file");
    const dirLink = path.join("dir-link");
    dirLink.symlinkToSync(dir, { kind: "absolute" });
    await assertRejects(() => dirLink.ensureFile(), Error, "is not a file");
    assertThrows(() => dirLink.ensureFileSync(), Error, "is not a file");
    const brokenLink = path.join("broken-link");
    brokenLink.symlinkToSync("no-such-file", { type: "file" });
    await assertRejects(() => brokenLink.ensureFile(), Error, "is not a file");
    assertThrows(() => brokenLink.ensureFileSync(), Error, "is not a file");

    // empty, trailing-separator, and dot-ending paths fail cleanly
    await assertRejects(() => new Path("").ensureFile(), Error);
    assertThrows(() => new Path("").ensureFileSync(), Error);
    for (const sep of isWindows ? ["\\", "/"] : ["/"]) {
      const trailingMissing = new Path(`missing-parent${sep}child${sep}`);
      await assertRejects(() => trailingMissing.ensureFile(), Error);
      assertThrows(() => trailingMissing.ensureFileSync(), Error);
      assert(!new Path("missing-parent").existsSync());

      const trailingExisting = new Path(`${file.toString()}${sep}`);
      await assertRejects(() => trailingExisting.ensureFile(), Error);
      assertThrows(() => trailingExisting.ensureFileSync(), Error);
      assertEquals(file.readTextSync(), "keep me");

      const trailingFileLink = new Path(`${fileLink.toString()}${sep}`);
      await assertRejects(() => trailingFileLink.ensureFile(), Error);
      assertThrows(() => trailingFileLink.ensureFileSync(), Error);

      const trailingBrokenLink = new Path(`${brokenLink.toString()}${sep}`);
      await assertRejects(() => trailingBrokenLink.ensureFile(), Error);
      assertThrows(() => trailingBrokenLink.ensureFileSync(), Error);

      const trailingDir = new Path(`${dir.toString()}${sep}`);
      await assertRejects(
        () => trailingDir.ensureFile(),
        Error,
        "is not a file",
      );
      assertThrows(
        () => trailingDir.ensureFileSync(),
        Error,
        "is not a file",
      );

      const trailingDirLink = new Path(`${dirLink.toString()}${sep}`);
      await assertRejects(
        () => trailingDirLink.ensureFile(),
        Error,
        "is not a file",
      );
      assertThrows(
        () => trailingDirLink.ensureFileSync(),
        Error,
        "is not a file",
      );
    }

    const dotFile = new Path(`${file.toString()}${stdPath.sep}.`);
    await assertRejects(() => dotFile.ensureFile(), Error);
    assertThrows(() => dotFile.ensureFileSync(), Error);
    const dotMissing = new Path(`missing-dot${stdPath.sep}.`);
    await assertRejects(() => dotMissing.ensureFile(), Error);
    assertThrows(() => dotMissing.ensureFileSync(), Error);
    assert(!new Path("missing-dot").existsSync());
    await assertRejects(
      () => new Path(`${dir.toString()}${stdPath.sep}.`).ensureFile(),
      Error,
      "is not a file",
    );
    assertThrows(
      () => new Path(`${dir.toString()}${stdPath.sep}.`).ensureFileSync(),
      Error,
      "is not a file",
    );
  });
});

test("copy", async () => {
  // file
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("text");
    const newPath = await path.copy("other.txt");
    assert(path.existsSync());
    assert(newPath.existsSync());
    assertEquals(newPath.readTextSync(), "text");
    const newPath2 = path.copySync("other2.txt");
    assert(newPath2.existsSync());
    assertEquals(newPath2.readTextSync(), "text");
  });
  // directory
  await withTempDir(async () => {
    const dir = new Path("dir").mkdirSync();
    dir.join("file.txt").writeSync("text");
    dir.join("nested/sub.txt").writeSync("nested");
    const dir2 = new Path("dir2");
    await dir.copy(dir2);
    assertEquals(dir2.join("file.txt").readTextSync(), "text");
    assertEquals(dir2.join("nested/sub.txt").readTextSync(), "nested");
    await assertRejects(() => dir.copy(dir2));
    assertEquals(dir2.join("file.txt").readTextSync(), "text");
    dir.join("file.txt").writeSync("text2");
    await dir.copy(dir2, { overwrite: true });
    assertEquals(dir2.join("file.txt").readTextSync(), "text2");

    // copySync directory
    const dir3 = new Path("dir3");
    dir.copySync(dir3);
    assertEquals(dir3.join("file.txt").readTextSync(), "text2");
    assertEquals(dir3.join("nested/sub.txt").readTextSync(), "nested");
    assertThrows(() => dir.copySync(dir3));
    dir.join("file.txt").writeSync("text3");
    dir.copySync(dir3, { overwrite: true });
    assertEquals(dir3.join("file.txt").readTextSync(), "text3");

    // overwriting a file with a directory and rejecting directory overwrite with a file
    const fileDest = new Path("file-dest").writeSync("old");
    await dir.copy(fileDest, { overwrite: true });
    assert(fileDest.isDirSync());
    assertEquals(fileDest.join("file.txt").readTextSync(), "text3");
    const srcFile = new Path("src.txt").writeSync("hello");
    await assertRejects(
      () => srcFile.copy(dir, { overwrite: true }),
      Error,
      "Cannot overwrite directory",
    );
    assertThrows(
      () => srcFile.copySync(dir, { overwrite: true }),
      Error,
      "Cannot overwrite directory",
    );
  });
  // self-copy, subdirectory copy, cyclic symlinks, and destination symlinks
  await withTempDir(async (tempDir) => {
    const file = tempDir.join("file.txt").writeSync("keep");
    await assertRejects(
      () => file.copy(file, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => file.copySync(file, { overwrite: true }),
      Error,
      "to itself",
    );
    assertEquals(file.readTextSync(), "keep");

    // hardlink self-copy
    const hardlink = tempDir.join("hardlink.txt");
    hardlink.linkToSync(file);
    await assertRejects(
      () => file.copy(hardlink, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => file.copySync(hardlink, { overwrite: true }),
      Error,
      "to itself",
    );
    assertEquals(file.readTextSync(), "keep");

    // directory into itself or subdirectory (direct and through symlink)
    const dir = tempDir.join("srcDir").mkdirSync();
    dir.join("a.txt").writeSync("a");
    await assertRejects(
      () => dir.copy(dir, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => dir.copySync(dir, { overwrite: true }),
      Error,
      "to itself",
    );
    await assertRejects(
      () => dir.copy(dir.join("sub")),
      Error,
      "into a subdirectory of itself",
    );
    assertThrows(
      () => dir.copySync(dir.join("a/b")),
      Error,
      "into a subdirectory of itself",
    );
    const dirLink = tempDir.join("dir-link");
    dirLink.symlinkToSync(dir, { kind: "absolute" });
    await assertRejects(
      () => dir.copy(dirLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => dir.copySync(dirLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assert(dirLink.isSymlinkSync());
    await assertRejects(
      () => dir.copy(dirLink.join("sub")),
      Error,
      "into a subdirectory of itself",
    );
    assertThrows(
      () => dir.copySync(dirLink.join("sub")),
      Error,
      "into a subdirectory of itself",
    );
    assert(!dir.join("sub").existsSync());

    const nestedSub = dir.join("nested").mkdirSync();
    const dirSubLink = tempDir.join("dir-sub-link");
    dirSubLink.symlinkToSync(nestedSub, { kind: "absolute" });
    await assertRejects(
      () => dir.copy(dirSubLink, { overwrite: true }),
      Error,
      "into a subdirectory of itself",
    );
    assertThrows(
      () => dir.copySync(dirSubLink, { overwrite: true }),
      Error,
      "into a subdirectory of itself",
    );
    assert(dirSubLink.isSymlinkSync());

    // self-copying symlinks onto themselves rejects without destroying the link
    const selfFileLink = tempDir.join("self-file-link");
    selfFileLink.symlinkToSync(file, { kind: "absolute" });
    await assertRejects(
      () => selfFileLink.copy(selfFileLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => selfFileLink.copySync(selfFileLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assert(selfFileLink.isSymlinkSync());

    const selfDirLink = tempDir.join("self-dir-link");
    selfDirLink.symlinkToSync(dir, { kind: "absolute" });
    await assertRejects(
      () => selfDirLink.copy(selfDirLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => selfDirLink.copySync(selfDirLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assert(selfDirLink.isSymlinkSync());

    // unnormalized ".." in an absolute dest still catches self/subdir copy
    const unnormSub =
      `${tempDir.toString()}${stdPath.sep}missing${stdPath.sep}..${stdPath.sep}srcDir${stdPath.sep}sub`;
    await assertRejects(
      () => dir.copy(unnormSub),
      Error,
      "into a subdirectory of itself",
    );
    assertThrows(
      () => dir.copySync(unnormSub),
      Error,
      "into a subdirectory of itself",
    );
    const unnormSelf =
      `${tempDir.toString()}${stdPath.sep}missing${stdPath.sep}..${stdPath.sep}srcDir`;
    await assertRejects(
      () => dir.copy(unnormSelf, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => dir.copySync(unnormSelf, { overwrite: true }),
      Error,
      "to itself",
    );
    // repeated separators and ".." collapsing onto a symlink to src
    const repeatedSepSub = `${dir.toString()}${stdPath.sep}${stdPath.sep}sub`;
    await assertRejects(
      () => dir.copy(repeatedSepSub),
      Error,
      "into a subdirectory of itself",
    );
    assertThrows(
      () => dir.copySync(repeatedSepSub),
      Error,
      "into a subdirectory of itself",
    );
    const unnormLink =
      `${tempDir.toString()}${stdPath.sep}missing${stdPath.sep}..${stdPath.sep}dir-link`;
    await assertRejects(
      () => dir.copy(unnormLink, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => dir.copySync(unnormLink, { overwrite: true }),
      Error,
      "to itself",
    );
    const unnormSubLink =
      `${tempDir.toString()}${stdPath.sep}missing${stdPath.sep}..${stdPath.sep}dir-sub-link`;
    await assertRejects(
      () => dir.copy(unnormSubLink, { overwrite: true }),
      Error,
      "into a subdirectory of itself",
    );
    assertThrows(
      () => dir.copySync(unnormSubLink, { overwrite: true }),
      Error,
      "into a subdirectory of itself",
    );
    await assertRejects(
      () =>
        dir.copy(`${dirLink.toString()}${stdPath.sep}`, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () =>
        dir.copySync(`${dirLink.toString()}${stdPath.sep}`, {
          overwrite: true,
        }),
      Error,
      "to itself",
    );
    assert(dirLink.isSymlinkSync());
    assertEquals(dir.join("a.txt").readTextSync(), "a");

    // nested hardlink / symlink to dest file under overwrite does not truncate
    const mergeSrc = tempDir.join("merge-src").mkdirSync();
    const mergeDest = tempDir.join("merge-dest").mkdirSync();
    const sharedHard = mergeSrc.join("same.txt").writeSync("precious");
    mergeDest.join("same.txt").linkToSync(sharedHard);
    await assertRejects(
      () => mergeSrc.copy(mergeDest, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => mergeSrc.copySync(mergeDest, { overwrite: true }),
      Error,
      "to itself",
    );
    assertEquals(sharedHard.readTextSync(), "precious");

    const symSrc = tempDir.join("sym-src").mkdirSync();
    const symDest = tempDir.join("sym-dest").mkdirSync();
    const destOnly = symDest.join("x.txt").writeSync("dest-precious");
    symSrc.join("x.txt").symlinkToSync(destOnly, { kind: "absolute" });
    await assertRejects(
      () => symSrc.copy(symDest, { overwrite: true }),
      Error,
      "to itself",
    );
    assertThrows(
      () => symSrc.copySync(symDest, { overwrite: true }),
      Error,
      "to itself",
    );
    assertEquals(destOnly.readTextSync(), "dest-precious");

    // cyclic symlink inside directory throws instead of infinite recursion
    const cyclicDir = tempDir.join("cyclic").mkdirSync();
    cyclicDir.join("sub").mkdirSync().join("loop").symlinkToSync(cyclicDir, {
      kind: "absolute",
    });
    await assertRejects(
      () => cyclicDir.copy(tempDir.join("cyclic-out-async")),
      Error,
      "cyclic symlink",
    );
    assertThrows(
      () => cyclicDir.copySync(tempDir.join("cyclic-out-sync")),
      Error,
      "cyclic symlink",
    );

    // symlink inside src pointing to parent of dest (would recurse via dest)
    const destParentDir = tempDir.join("dest-parent").mkdirSync();
    const toDestParent = tempDir.join("to-dest-parent").mkdirSync();
    toDestParent.join("escape").symlinkToSync(destParentDir, {
      kind: "absolute",
    });
    await assertRejects(
      () => toDestParent.copy(destParentDir.join("out-async")),
      Error,
      "cyclic symlink",
    );
    assertThrows(
      () => toDestParent.copySync(destParentDir.join("out-sync")),
      Error,
      "cyclic symlink",
    );

    // multi-hop symlink cycle (dirA -> dirB -> dirA)
    const hopA = tempDir.join("hopA").mkdirSync();
    const hopB = tempDir.join("hopB").mkdirSync();
    hopA.join("toB").symlinkToSync(hopB, { kind: "absolute" });
    hopB.join("toA").symlinkToSync(hopA, { kind: "absolute" });
    await assertRejects(
      () => hopA.copy(tempDir.join("hop-out-async")),
      Error,
      "cyclic symlink",
    );
    assertThrows(
      () => hopA.copySync(tempDir.join("hop-out-sync")),
      Error,
      "cyclic symlink",
    );

    // >16 concurrent entries in directory copy (exercises limiter queue)
    const bigSrc = tempDir.join("big-src").mkdirSync();
    for (let i = 0; i < 30; i++) {
      bigSrc.join(`f-${i}.txt`).writeSync(`val-${i}`);
    }
    const bigDest = tempDir.join("big-dest");
    await bigSrc.copy(bigDest);
    assertEquals(bigDest.join("f-0.txt").readTextSync(), "val-0");
    assertEquals(bigDest.join("f-29.txt").readTextSync(), "val-29");

    // sibling symlinks to the same external directory are NOT a cycle
    const shared = tempDir.join("shared").mkdirSync();
    shared.join("x.txt").writeSync("shared-data");
    const withSiblings = tempDir.join("with-siblings").mkdirSync();
    withSiblings.join("s1").symlinkToSync(shared, { kind: "absolute" });
    withSiblings.join("s2").symlinkToSync(shared, { kind: "absolute" });
    const siblingOut = tempDir.join("siblings-out");
    await withSiblings.copy(siblingOut);
    assertEquals(siblingOut.join("s1/x.txt").readTextSync(), "shared-data");
    assertEquals(siblingOut.join("s2/x.txt").readTextSync(), "shared-data");

    // overwriting a destination symlink replaces the link, not its target
    const targetFile = tempDir.join("target.txt").writeSync("untouched");
    const destFileLink = tempDir.join("dest-file-link");
    destFileLink.symlinkToSync(targetFile, { kind: "absolute" });
    await file.copy(destFileLink, { overwrite: true });
    assert(!destFileLink.isSymlinkSync());
    assertEquals(destFileLink.readTextSync(), "keep");
    assertEquals(targetFile.readTextSync(), "untouched");

    const destDirLinkAsync = tempDir.join("dest-dir-link-async");
    destDirLinkAsync.symlinkToSync(shared, { kind: "absolute" });
    await file.copy(destDirLinkAsync, { overwrite: true });
    assert(!destDirLinkAsync.isSymlinkSync());
    assertEquals(destDirLinkAsync.readTextSync(), "keep");
    assert(shared.join("x.txt").existsSync());

    const destDirLink = tempDir.join("dest-dir-link");
    destDirLink.symlinkToSync(shared, { kind: "absolute" });
    file.copySync(destDirLink, { overwrite: true });
    assert(!destDirLink.isSymlinkSync());
    assertEquals(destDirLink.readTextSync(), "keep");
    assert(shared.join("x.txt").existsSync());

    // broken destination symlink respects overwrite flag
    const brokenDest = tempDir.join("broken-dest");
    brokenDest.symlinkToSync("no-such-target", { type: "file" });
    await assertRejects(() => file.copy(brokenDest), Error, "already exists");
    assertThrows(() => file.copySync(brokenDest), Error, "already exists");
    await file.copy(brokenDest, { overwrite: true });
    assert(!brokenDest.isSymlinkSync());
    assertEquals(brokenDest.readTextSync(), "keep");

    // copying a directory over an unrelated, broken, or cyclic destination symlink replaces the link
    const unrelatedDirLinkAsync = tempDir.join("unrelated-dir-link-async");
    unrelatedDirLinkAsync.symlinkToSync(shared, { kind: "absolute" });
    await assertRejects(
      () => dir.copy(unrelatedDirLinkAsync),
      Error,
      "already exists",
    );
    assertThrows(
      () => dir.copySync(unrelatedDirLinkAsync),
      Error,
      "already exists",
    );
    assert(unrelatedDirLinkAsync.isSymlinkSync());
    await dir.copy(unrelatedDirLinkAsync, { overwrite: true });
    assert(!unrelatedDirLinkAsync.isSymlinkSync());
    assertEquals(unrelatedDirLinkAsync.join("a.txt").readTextSync(), "a");
    assert(!shared.join("a.txt").existsSync());
    assertEquals(shared.join("x.txt").readTextSync(), "shared-data");

    const unrelatedDirLinkSync = tempDir.join("unrelated-dir-link-sync");
    unrelatedDirLinkSync.symlinkToSync(shared, { kind: "absolute" });
    dir.copySync(unrelatedDirLinkSync, { overwrite: true });
    assert(!unrelatedDirLinkSync.isSymlinkSync());
    assertEquals(unrelatedDirLinkSync.join("a.txt").readTextSync(), "a");
    assert(!shared.join("a.txt").existsSync());

    // trailing separator on unrelated destination symlink replaces the link without mutating its target
    const trailingUnrelatedAsync = tempDir.join("trailing-unrelated-async");
    trailingUnrelatedAsync.symlinkToSync(shared, { kind: "absolute" });
    await dir.copy(`${trailingUnrelatedAsync.toString()}${stdPath.sep}`, {
      overwrite: true,
    });
    assert(!trailingUnrelatedAsync.isSymlinkSync());
    assertEquals(trailingUnrelatedAsync.join("a.txt").readTextSync(), "a");
    assert(!shared.join("a.txt").existsSync());

    const trailingUnrelatedSync = tempDir.join("trailing-unrelated-sync");
    trailingUnrelatedSync.symlinkToSync(shared, { kind: "absolute" });
    dir.copySync(`${trailingUnrelatedSync.toString()}${stdPath.sep}`, {
      overwrite: true,
    });
    assert(!trailingUnrelatedSync.isSymlinkSync());
    assertEquals(trailingUnrelatedSync.join("a.txt").readTextSync(), "a");
    assert(!shared.join("a.txt").existsSync());

    const brokenDirDest = tempDir.join("broken-dir-dest");
    brokenDirDest.symlinkToSync("no-such-dir", { type: "dir" });
    await assertRejects(() => dir.copy(brokenDirDest), Error, "already exists");
    assertThrows(() => dir.copySync(brokenDirDest), Error, "already exists");
    assert(brokenDirDest.isSymlinkSync());
    await dir.copy(`${brokenDirDest.toString()}${stdPath.sep}`, {
      overwrite: true,
    });
    assert(!brokenDirDest.isSymlinkSync());
    assertEquals(brokenDirDest.join("a.txt").readTextSync(), "a");

    const brokenDirDestSync = tempDir.join("broken-dir-dest-sync");
    brokenDirDestSync.symlinkToSync("no-such-dir", { type: "dir" });
    dir.copySync(`${brokenDirDestSync.toString()}${stdPath.sep}`, {
      overwrite: true,
    });
    assert(!brokenDirDestSync.isSymlinkSync());
    assertEquals(brokenDirDestSync.join("a.txt").readTextSync(), "a");

    // cyclic destination symlink respects overwrite and can be replaced
    const cyclicDest = tempDir.join("cyclic-dest");
    cyclicDest.symlinkToSync(cyclicDest, { kind: "absolute", type: "dir" });
    await assertRejects(() => dir.copy(cyclicDest), Error, "already exists");
    assertThrows(() => dir.copySync(cyclicDest), Error, "already exists");
    await dir.copy(cyclicDest, { overwrite: true });
    assert(!cyclicDest.isSymlinkSync());
    assertEquals(cyclicDest.join("a.txt").readTextSync(), "a");

    const cyclicDestSync = tempDir.join("cyclic-dest-sync");
    cyclicDestSync.symlinkToSync(cyclicDestSync, {
      kind: "absolute",
      type: "dir",
    });
    dir.copySync(cyclicDestSync, { overwrite: true });
    assert(!cyclicDestSync.isSymlinkSync());
    assertEquals(cyclicDestSync.join("a.txt").readTextSync(), "a");

    // symlink inside srcDir pointing outside (plain, trailing sep, and via missing/..) rejects
    const inSrcDir = tempDir.join("in-src-dir").mkdirSync();
    inSrcDir.join("item.txt").writeSync("item");
    const linkInSrc = inSrcDir.join("link-to-shared");
    linkInSrc.symlinkToSync(shared, { kind: "absolute" });
    const brokenInSrc = inSrcDir.join("broken-in-src");
    brokenInSrc.symlinkToSync("no-such-target", { type: "dir" });
    const unnormInSrcLink =
      `${tempDir.toString()}${stdPath.sep}missing${stdPath.sep}..${stdPath.sep}in-src-dir${stdPath.sep}link-to-shared`;
    const inSrcDirLink = tempDir.join("in-src-dir-link");
    inSrcDirLink.symlinkToSync(inSrcDir, { kind: "absolute" });
    const unnormThroughDirLink =
      `${tempDir.toString()}${stdPath.sep}missing${stdPath.sep}..${stdPath.sep}in-src-dir-link${stdPath.sep}link-to-shared`;
    for (
      const target of [
        linkInSrc.toString(),
        `${linkInSrc.toString()}${stdPath.sep}`,
        brokenInSrc.toString(),
        unnormInSrcLink,
        unnormThroughDirLink,
      ]
    ) {
      await assertRejects(
        () => inSrcDir.copy(target, { overwrite: true }),
        Error,
        "into a subdirectory of itself",
      );
      assertThrows(
        () => inSrcDir.copySync(target, { overwrite: true }),
        Error,
        "into a subdirectory of itself",
      );
    }
    assert(!shared.join("item.txt").existsSync());

    // chained file symlinks (srcLink -> destLink -> target) succeed under overwrite
    const chainTarget = tempDir.join("chain-target.txt").writeSync("chained");
    const chainDest = tempDir.join("chain-dest");
    chainDest.symlinkToSync(chainTarget, { kind: "absolute" });
    const chainSrc = tempDir.join("chain-src");
    chainSrc.symlinkToSync(chainDest, { kind: "absolute" });
    await chainSrc.copy(chainDest, { overwrite: true });
    assert(!chainDest.isSymlinkSync());
    assertEquals(chainDest.readTextSync(), "chained");
    assertEquals(chainSrc.readTextSync(), "chained");
    assertEquals(chainTarget.readTextSync(), "chained");

    const chainDestSync = tempDir.join("chain-dest-sync");
    chainDestSync.symlinkToSync(chainTarget, { kind: "absolute" });
    const chainSrcSync = tempDir.join("chain-src-sync");
    chainSrcSync.symlinkToSync(chainDestSync, { kind: "absolute" });
    chainSrcSync.copySync(chainDestSync, { overwrite: true });
    assert(!chainDestSync.isSymlinkSync());
    assertEquals(chainDestSync.readTextSync(), "chained");
    assertEquals(chainSrcSync.readTextSync(), "chained");

    // chained file symlinks inside directory copy under overwrite (async and sync)
    const chainDirSrc = tempDir.join("chain-dir-src").mkdirSync();
    const chainDirDest = tempDir.join("chain-dir-dest").mkdirSync();
    chainDirDest.join("f.txt").symlinkToSync(chainTarget, { kind: "absolute" });
    chainDirSrc.join("f.txt").symlinkToSync(chainDirDest.join("f.txt"), {
      kind: "absolute",
    });
    await chainDirSrc.copy(chainDirDest, { overwrite: true });
    assert(!chainDirDest.join("f.txt").isSymlinkSync());
    assertEquals(chainDirDest.join("f.txt").readTextSync(), "chained");

    const chainDirDestSync = tempDir.join("chain-dir-dest-sync").mkdirSync();
    const chainDirSrcSync = tempDir.join("chain-dir-src-sync").mkdirSync();
    chainDirDestSync.join("f.txt").symlinkToSync(chainTarget, {
      kind: "absolute",
    });
    chainDirSrcSync.join("f.txt").symlinkToSync(
      chainDirDestSync.join("f.txt"),
      { kind: "absolute" },
    );
    chainDirSrcSync.copySync(chainDirDestSync, { overwrite: true });
    assert(!chainDirDestSync.join("f.txt").isSymlinkSync());
    assertEquals(chainDirDestSync.join("f.txt").readTextSync(), "chained");

    // copying a file reached through a directory symlink onto that symlink itself
    const viaDirLinkAsync = tempDir.join("via-dir-link-async");
    viaDirLinkAsync.symlinkToSync(shared, { kind: "absolute" });
    await viaDirLinkAsync.join("x.txt").copy(viaDirLinkAsync, {
      overwrite: true,
    });
    assert(!viaDirLinkAsync.isSymlinkSync());
    assertEquals(viaDirLinkAsync.readTextSync(), "shared-data");
    assertEquals(shared.join("x.txt").readTextSync(), "shared-data");

    const viaDirLinkSync = tempDir.join("via-dir-link-sync");
    viaDirLinkSync.symlinkToSync(shared, { kind: "absolute" });
    viaDirLinkSync.join("x.txt").copySync(viaDirLinkSync, { overwrite: true });
    assert(!viaDirLinkSync.isSymlinkSync());
    assertEquals(viaDirLinkSync.readTextSync(), "shared-data");

    // case-insensitive filesystem (e.g. macOS APFS / Windows) catches differently-cased self/subdir
    const upperSrcDir = tempDir.join("SRCDIR");
    const upperStat = upperSrcDir.statSync();
    const dirStat = dir.statSync()!;
    if (
      upperStat != null &&
      upperStat.ino !== 0 &&
      upperStat.dev === dirStat.dev &&
      upperStat.ino === dirStat.ino
    ) {
      await assertRejects(
        () => dir.copy(upperSrcDir.join("sub")),
        Error,
        "into a subdirectory of itself",
      );
      assertThrows(
        () => dir.copySync(upperSrcDir.join("sub")),
        Error,
        "into a subdirectory of itself",
      );
      assert(!dir.join("sub").existsSync());
    }

    // trailing separator on file copy dest rejects
    await assertRejects(
      () =>
        file.copy(`${targetFile.toString()}${stdPath.sep}`, {
          overwrite: true,
        }),
      Error,
    );
    assertThrows(
      () =>
        file.copySync(`${targetFile.toString()}${stdPath.sep}`, {
          overwrite: true,
        }),
      Error,
    );
    assertEquals(targetFile.readTextSync(), "untouched");

    // Windows directory junctions targeting srcDir or unrelated dirs
    if (isWindows) {
      const selfJunction = tempDir.join("self-junction");
      selfJunction.symlinkToSync(dir, { kind: "absolute", type: "junction" });
      await assertRejects(
        () => dir.copy(selfJunction, { overwrite: true }),
        Error,
        "to itself",
      );
      assertThrows(
        () => dir.copySync(selfJunction, { overwrite: true }),
        Error,
        "to itself",
      );
      assert(selfJunction.isSymlinkSync());

      const otherJunction = tempDir.join("other-junction");
      otherJunction.symlinkToSync(shared, {
        kind: "absolute",
        type: "junction",
      });
      await dir.copy(otherJunction, { overwrite: true });
      assert(!otherJunction.isSymlinkSync());
      assertEquals(otherJunction.join("a.txt").readTextSync(), "a");
      assert(!shared.join("a.txt").existsSync());
    }

    // empty src or dest rejects
    await assertRejects(() => file.copy(""), Error);
    assertThrows(() => file.copySync(""), Error);
    await assertRejects(() => new Path("").copy(tempDir.join("x")), Error);
    assertThrows(() => new Path("").copySync(tempDir.join("x")), Error);
  });
});

test("copyToDir", async () => {
  await withTempDir(async (tempDir) => {
    const path = new Path("file.txt")
      .writeSync("text");
    const dir = new Path("dir").mkdirSync();
    const newPath = await path.copyToDir(dir);
    assert(path.existsSync());
    assert(newPath.existsSync());
    assertEquals(dir.join("file.txt").toString(), newPath.toString());
    assertEquals(newPath.readTextSync(), "text");
    const dir2 = new Path("dir2").mkdirSync();
    const newPath2 = path.copyToDirSync(dir2);
    assert(newPath2.existsSync());
    assertEquals(newPath2.readTextSync(), "text");
    assertEquals(newPath2.toString(), dir2.join("file.txt").toString());

    // "." and ".." resolve to their directory names rather than targeting destDir or its parent
    const srcSub = tempDir.join("srcSub").mkdirSync();
    const innerSub = srcSub.join("inner").mkdirSync();
    srcSub.join("hello.txt").writeSync("world");
    const destParent = tempDir.join("destParent").mkdirSync();
    const destParentSync = tempDir.join("destParentSync").mkdirSync();
    const prevCwd = cwd();
    process.chdir(srcSub.toString());
    try {
      const copied = await new Path(".").copyToDir(destParent);
      assertEquals(copied.toString(), destParent.join("srcSub").toString());
      assertEquals(copied.join("hello.txt").readTextSync(), "world");

      const copiedSync = new Path(".").copyToDirSync(destParentSync);
      assertEquals(
        copiedSync.toString(),
        destParentSync.join("srcSub").toString(),
      );
      assertEquals(copiedSync.join("hello.txt").readTextSync(), "world");

      process.chdir(innerSub.toString());
      const destFromParent = tempDir.join("destFromParent").mkdirSync();
      const copiedParent = new Path("..").copyToDirSync(destFromParent);
      assertEquals(
        copiedParent.toString(),
        destFromParent.join("srcSub").toString(),
      );
      assertEquals(copiedParent.join("hello.txt").readTextSync(), "world");
    } finally {
      process.chdir(prevCwd);
    }

    // root path rejects/throws cleanly
    const root = Array.from(tempDir.ancestors()).at(-1)!;
    await assertRejects(() => root.copyToDir(dir), Error, "root path");
    assertThrows(() => root.copyToDirSync(dir), Error, "root path");
    await assertRejects(() => root.copyFileToDir(dir), Error, "root path");
    assertThrows(() => root.copyFileToDirSync(dir), Error, "root path");
    await assertRejects(() => root.renameToDir(dir), Error, "root path");
    assertThrows(() => root.renameToDirSync(dir), Error, "root path");
  });
});

test("copyFile and copyFileToDir", async () => {
  await withTempDir(async (tempDir) => {
    const src = tempDir.join("src.txt").writeSync("hello");
    const dst1 = await src.copyFile(tempDir.join("dst1.txt"));
    assertEquals(dst1.readTextSync(), "hello");
    const dst2 = src.copyFileSync(tempDir.join("dst2.txt"));
    assertEquals(dst2.readTextSync(), "hello");

    const dir = tempDir.join("dir").mkdirSync();
    const inDir1 = await src.copyFileToDir(dir);
    assertEquals(inDir1.toString(), dir.join("src.txt").toString());
    assertEquals(inDir1.readTextSync(), "hello");

    const dir2 = tempDir.join("dir2").mkdirSync();
    const inDir2 = src.copyFileToDirSync(dir2);
    assertEquals(inDir2.toString(), dir2.join("src.txt").toString());
    assertEquals(inDir2.readTextSync(), "hello");
  });
});

test("rename", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("");
    const newPath = path.renameSync("other.txt");
    assert(!path.existsSync());
    assert(newPath.existsSync());
    path.writeSync("");
    const newPath2 = await path.rename("other2.txt");
    assert(!path.existsSync());
    assert(newPath2.existsSync());
  });
});

test("renameToDir", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt")
      .writeSync("text");
    const dir = new Path("dir").mkdirSync();
    const newPath = await path.renameToDir(dir);
    assert(!path.existsSync());
    assert(newPath.existsSync());
    assertEquals(dir.join("file.txt").toString(), newPath.toString());
    assertEquals(newPath.readTextSync(), "text");
    const dir2 = new Path("dir2").mkdirSync();
    const newPath2 = newPath.renameToDirSync(dir2);
    assert(!newPath.existsSync());
    assert(newPath2.existsSync());
    assertEquals(newPath2.readTextSync(), "text");
    assertEquals(newPath2.toString(), dir2.join("file.txt").toString());

    // now try a directory
    await dir2.renameToDir(dir);
    assert(dir.join("dir2").join("file.txt").existsSync());

    // try a directory sync
    const subDir = dir.join("subdir");
    subDir.mkdirSync();
    dir.join("dir2").renameToDirSync(subDir);
    assert(subDir.join("dir2").join("file.txt").existsSync());
  });
});

test("pipeTo", async () => {
  await withTempDir(async () => {
    const largeText = "asdf".repeat(100_000);
    const textFile = new Path("file.txt").writeSync(largeText);
    const otherFilePath = textFile.parentOrThrow().join("other.txt");
    const otherFile = otherFilePath.openSync({ write: true, create: true });
    assert(otherFile.writable === otherFile.writable);
    await textFile.pipeTo(otherFile.writable);
    assertEquals(otherFilePath.readTextSync(), largeText);

    // preventClose keeps destination open across multiple pipes
    const multiPath = textFile.parentOrThrow().join("multi.txt");
    const multiFile = multiPath.openSync({
      write: true,
      create: true,
      truncate: true,
    });
    const part1 = new Path("part1.txt").writeSync("hello ");
    const part2 = new Path("part2.txt").writeSync("world");
    await part1.pipeTo(multiFile.writable, { preventClose: true });
    await part2.pipeTo(multiFile.writable);
    assertEquals(multiPath.readTextSync(), "hello world");

    // pre-aborted signal rejects before opening even a nonexistent source
    const controller = new AbortController();
    controller.abort(new Error("aborted-pipe"));
    await assertRejects(
      () =>
        new Path("missing.txt").pipeTo(new WritableStream(), {
          signal: controller.signal,
        }),
      Error,
      "aborted-pipe",
    );

    // readable caching, EOF auto-close, and cancel cleanup
    const readHandle = part1.openSync({ read: true });
    assert(readHandle.readable === readHandle.readable);
    const chunks: Uint8Array[] = [];
    for await (const chunk of readHandle.readable) {
      chunks.push(chunk);
    }
    assertEquals(new TextDecoder().decode(chunks[0]), "hello ");
    assertEquals(readHandle._fd, -1);

    const cancelHandle = textFile.openSync({ read: true });
    const reader = cancelHandle.readable.getReader();
    const first = await reader.read();
    assert(!first.done);
    await reader.cancel();
    assertEquals(cancelHandle._fd, -1);

    // writable handles 0-byte chunks and closes on abort
    const abortPath = textFile.parentOrThrow().join("aborted-write.txt");
    const abortHandle = abortPath.openSync({
      write: true,
      create: true,
      truncate: true,
    });
    const writer = abortHandle.writable.getWriter();
    await writer.write(new Uint8Array(0));
    await writer.write(new TextEncoder().encode("partial"));
    await writer.abort(new Error("stop"));
    assertEquals(abortHandle._fd, -1);
    assertEquals(abortPath.readTextSync(), "partial");
  });
});

test("instanceof check", () => {
  class OtherPath {
    // should match because of this
    private static instanceofSymbol = Symbol.for("@david/path.Path");
    #p: string;

    constructor(p = "src") {
      this.#p = p;
    }

    // deno-lint-ignore no-explicit-any
    static [Symbol.hasInstance](instance: any) {
      return instance?.constructor?.instanceofSymbol ===
        OtherPath.instanceofSymbol;
    }

    toString() {
      return this.#p;
    }

    resolve() {
      return new OtherPath(stdPath.resolve(this.#p));
    }
  }

  assert(new Path("test") instanceof Path);
  assert(!(new URL("https://example.com") instanceof Path));
  assert(new OtherPath() instanceof Path);
  assert(new Path("test") instanceof OtherPath);

  // cross-version Path interop
  const other = new OtherPath("src/a") as unknown as Path;
  assertEquals(new Path(other).toString(), "src/a");
  assert(new Path("src/a").equals(other));
  assert(new Path("src/a").resolve().equals(other));
  assert(!new Path("src/b").equals(other));
  assert(new Path("src/a/b").startsWith(other));
  assert(new Path("x/src/a").endsWith(other));
});

test("toFileUrl", () => {
  const path = new Path(import.meta.url);
  assertEquals(path.toString(), fileURLToPath(import.meta.url));
  assertEquals(path.toFileUrl(), new URL(import.meta.url));
});

test("append", async () => {
  await withTempDir(async (path) => {
    const file = path.join("file.txt");
    await file.append(new TextEncoder().encode("1\n"));
    file.appendSync(new TextEncoder().encode("2\n"));
    await file.append("3\n");
    file.appendSync("4\n");
    // untyped caller passing append: false cannot override append mode
    await file.append("5\n", { append: false } as Record<string, unknown>);
    file.appendSync("6\n", { append: false } as Record<string, unknown>);
    assertEquals(file.readTextSync(), "1\n2\n3\n4\n5\n6\n");

    // create: false and createNew: true with append
    const missing = path.join("missing-append/file.txt");
    await assertRejects(() => missing.append("x", { create: false }), Error);
    assertThrows(() => missing.appendSync("x", { create: false }), Error);
    assert(!missing.parentOrThrow().existsSync());
    await file.append("7\n", { create: false });
    file.appendSync("8\n", { create: false });
    assertEquals(file.readTextSync(), "1\n2\n3\n4\n5\n6\n7\n8\n");

    await assertRejects(() => file.append("x", { createNew: true }), Error);
    assertThrows(() => file.appendSync("x", { createNew: true }), Error);
    const freshAsync = path.join("fresh-append-async.txt");
    await freshAsync.append("a", { createNew: true });
    assertEquals(freshAsync.readTextSync(), "a");
    const freshSync = path.join("fresh-append-sync.txt");
    freshSync.appendSync("b", { createNew: true });
    assertEquals(freshSync.readTextSync(), "b");
  });
});

test("open with create but no truncate preserves existing content", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("hello");
    // { write: true, create: true } without truncate — should NOT truncate
    const file = await path.open({ write: true, create: true });
    await file.write("hi");
    file.close();
    // "hi" overwrites first 2 bytes, "llo" preserved
    assertEquals(path.readTextSync(), "hillo");
  });
});

test("open with create on missing file creates without truncate", async () => {
  await withTempDir(() => {
    const path = new Path("new.txt");
    const file = path.openSync({ write: true, create: true });
    file.writeSync("fresh");
    file.close();
    assertEquals(path.readTextSync(), "fresh");
  });
});

test("open with truncate truncates existing file", async () => {
  await withTempDir(() => {
    const path = new Path("file.txt").writeSync("hello");
    const file = path.openSync({ write: true, create: true, truncate: true });
    file.writeSync("hi");
    file.close();
    assertEquals(path.readTextSync(), "hi");
  });
});

test("open read+write roundtrip", async () => {
  await withTempDir(() => {
    const path = new Path("file.txt").writeSync("abcdef");
    const file = path.openSync({ read: true, write: true });
    file.writeSync("XYZ");
    file.close();
    assertEquals(path.readTextSync(), "XYZdef");
  });
});

test("write honors AbortSignal", async () => {
  await withTempDir(async () => {
    const missing = new Path("missingDir/file.txt");
    const existing = new Path("existing.txt").writeSync("original");
    const controller = new AbortController();
    controller.abort(new Error("aborted-by-test"));
    await assertRejects(
      () =>
        missing.write(new TextEncoder().encode("x"), {
          signal: controller.signal,
        }),
      Error,
      "aborted-by-test",
    );
    assertThrows(
      () =>
        missing.writeSync(new TextEncoder().encode("x"), {
          signal: controller.signal,
        }),
      Error,
      "aborted-by-test",
    );
    // neither file nor parent directory should have been created
    assert(!missing.existsSync());
    assert(!missing.parentOrThrow().existsSync());

    // existing file must not be truncated, including for empty payloads
    for (const payload of ["new", "", new Uint8Array(0)]) {
      await assertRejects(
        () => existing.write(payload, { signal: controller.signal }),
        Error,
        "aborted-by-test",
      );
      assertThrows(
        () => existing.writeSync(payload, { signal: controller.signal }),
        Error,
        "aborted-by-test",
      );
      assertEquals(existing.readTextSync(), "original");
    }
  });
});

test("append honors AbortSignal", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("start");
    const controller = new AbortController();
    controller.abort(new Error("aborted-by-test"));
    for (const payload of [new TextEncoder().encode("x"), ""]) {
      await assertRejects(
        () => path.append(payload, { signal: controller.signal }),
        Error,
        "aborted-by-test",
      );
      assertThrows(
        () => path.appendSync(payload, { signal: controller.signal }),
        Error,
        "aborted-by-test",
      );
    }
    // file content unchanged
    assertEquals(path.readTextSync(), "start");
  });
});

test("readBytes honors AbortSignal", async () => {
  await withTempDir(async () => {
    const path = new Path("file.txt").writeSync("data");
    const controller = new AbortController();
    controller.abort(new Error("aborted-by-test"));
    await assertRejects(
      () => path.readBytes({ signal: controller.signal }),
      Error,
    );
    await assertRejects(
      () => path.readText({ signal: controller.signal }),
      Error,
    );
  });
});

test("mkdir honors mode", async () => {
  if (isWindows) return; // POSIX permissions are not meaningful on Windows
  await withTempDir(async (tempDir) => {
    const dir = tempDir.join("restricted");
    await dir.mkdir({ mode: 0o700 });
    const info = dir.statSync()!;
    // mask with 0o777 since mode also encodes file type bits
    assertEquals(info.mode & 0o777, 0o700);
    const dir2 = tempDir.join("restricted2");
    dir2.mkdirSync({ mode: 0o700 });
    assertEquals(dir2.statSync()!.mode & 0o777, 0o700);
  });
});

test("open honors mode when creating", async () => {
  if (isWindows) return;
  await withTempDir(async (tempDir) => {
    const path = tempDir.join("perms.txt");
    const file = path.openSync({
      write: true,
      create: true,
      mode: 0o600,
    });
    file.close();
    assertEquals(path.statSync()!.mode & 0o777, 0o600);

    const path2 = tempDir.join("perms-async.txt");
    const file2 = await path2.open({
      write: true,
      create: true,
      mode: 0o600,
    });
    file2.close();
    assertEquals(path2.statSync()!.mode & 0o777, 0o600);
  });
});

test("chmod", async () => {
  if (isWindows) return;
  await withTempDir(async (tempDir) => {
    const file = tempDir.join("chmod.txt").writeSync("x");
    await file.chmod(0o640);
    assertEquals(file.statSync()!.mode & 0o777, 0o640);
    file.chmodSync(0o600);
    assertEquals(file.statSync()!.mode & 0o777, 0o600);
  });
});
