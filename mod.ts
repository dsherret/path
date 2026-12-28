import {
  basename,
  dirname,
  extname,
  fromFileUrl,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  SEPARATOR,
  toFileUrl,
} from "@std/path";
import * as _fs from "./_fs.ts";

export type {
  DirEntryInfo,
  FileInfo,
  MkdirOptions,
  OpenOptions,
  ReadFileOptions,
  RemoveOptions,
  WriteFileOptions,
} from "./_fs.ts";
export { FsFile } from "./_fs.ts";

/** Directory entry when reading a directory. */
export interface DirEntry extends _fs.DirEntryInfo {
  /** Path of this directory entry. */
  path: Path;
}

/** Options for creating a symlink. */
export interface SymlinkOptions {
  /** Creates the symlink as absolute or relative. */
  kind: "absolute" | "relative";
  /** Kind of symlink to create. Required on Windows when the target doesn't exist. */
  type?: "file" | "dir" | "junction";
}

/** Options for piping a stream to a destination.
 *
 * Declared here rather than using the global type of the same name
 * because it's not available in all environments.
 */
export interface StreamPipeOptions {
  /** Prevent the destination from being aborted when the source errors. */
  preventAbort?: boolean;
  /** Prevent the source from being cancelled when the destination errors. */
  preventCancel?: boolean;
  /** Prevent the destination from being closed when the source closes. */
  preventClose?: boolean;
  /** Signal used to abort the pipe. */
  signal?: AbortSignal;
}

/** Something that can be converted to a {@linkcode Path}. */
export type PathLike = string | URL | Path;

/** Creates a new {@linkcode Path}. Shorthand for `new Path(...)`. */
export function path(path: PathLike): Path {
  return new Path(path);
}

export default path;

/** Represents a path on the file system. */
export class Path {
  readonly #path: string;
  #knownResolved = false;

  /** This is a special symbol that allows different versions of
   * `Path` API to match on `instanceof` checks. Ideally
   * people shouldn't be mixing versions, but if it happens then
   * this will maybe reduce some bugs.
   * @internal
   */
  private static instanceofSymbol = Symbol.for("@david/path.Path");

  /** Creates a new path from the provided string, URL, or another Path. */
  constructor(path: PathLike) {
    if (typeof path === "string") {
      this.#path = isFileUrl(path) ? fromFileUrl(path) : path;
    } else if (path instanceof Path) {
      if (#knownResolved in path) {
        this.#path = path.#path;
        this.#knownResolved = path.#knownResolved;
      } else {
        // cross-version Path matched via Symbol.hasInstance
        this.#path = (path as Path).toString();
      }
    } else if (path instanceof URL) {
      this.#path = fromFileUrl(path);
    } else {
      throw new Error(
        `Invalid path argument: ${
          formatInvalidArg(path)
        }\n\nProvide a URL, string, or another Path.`,
      );
    }
  }

  /** @internal */
  static [Symbol.hasInstance](instance: unknown): boolean {
    // this should never change because it should work across versions
    return typeof instance === "object" && instance !== null &&
      (instance.constructor as typeof Path)?.instanceofSymbol ===
        Path.instanceofSymbol;
  }

  /** @internal */
  [Symbol.for("Deno.customInspect")](): string {
    return `Path("${this.#path}")`;
  }

  /** @internal */
  [Symbol.for("nodejs.util.inspect.custom")](): string {
    return `Path("${this.#path}")`;
  }

  /** Gets the string representation of this path. */
  toString(): string {
    return this.#path;
  }

  /** Resolves the path and gets the file URL. */
  toFileUrl(): URL {
    return toFileUrl(this.resolve().#path);
  }

  /** If this path reference is the same as another one. */
  equals(otherPath: Path): boolean {
    if (this === otherPath) {
      return true;
    }
    if (#path in otherPath) {
      if (this.#path === otherPath.#path) {
        return true;
      }
      if (this.#knownResolved && otherPath.#knownResolved) {
        return false;
      }
      return this.resolve().#path === otherPath.resolve().#path;
    }
    const crossVersion = otherPath as Path;
    const otherStr = crossVersion.toString();
    if (this.#path === otherStr) {
      return true;
    }
    return this.resolve().#path === crossVersion.resolve().toString();
  }

  /** Follows symlinks and gets if this path is a directory. */
  isDirSync(): boolean {
    return this.statSync()?.isDirectory() ?? false;
  }

  /** Follows symlinks and gets if this path is a file. */
  isFileSync(): boolean {
    return this.statSync()?.isFile() ?? false;
  }

  /** Gets if this path is a symlink. */
  isSymlinkSync(): boolean {
    return this.lstatSync()?.isSymbolicLink() ?? false;
  }

  /** Gets if this path is an absolute path. */
  isAbsolute(): boolean {
    return isAbsolute(this.#path);
  }

  /** Gets if this path is relative. */
  isRelative(): boolean {
    return !this.isAbsolute();
  }

  /** Joins the provided path segments onto this path. */
  join(...pathSegments: string[]): Path {
    if (this.#knownResolved) {
      const len = pathSegments.length;
      if (len === 1) {
        const seg = pathSegments[0];
        if (isSimpleSegment(seg)) {
          const base = this.#path;
          return Path.#fromResolved(
            isPlatformSeparator(base.charCodeAt(base.length - 1))
              ? base + seg
              : base + SEPARATOR + seg,
          );
        }
      } else if (len === 0) {
        return this;
      } else {
        let allSimple = true;
        for (let i = 0; i < len; i++) {
          if (!isSimpleSegment(pathSegments[i])) {
            allSimple = false;
            break;
          }
        }
        if (allSimple) {
          let joined = this.#path;
          const needsLeadingSep = !isPlatformSeparator(
            joined.charCodeAt(joined.length - 1),
          );
          for (let i = 0; i < len; i++) {
            if (i > 0 || needsLeadingSep) {
              joined += SEPARATOR;
            }
            joined += pathSegments[i];
          }
          return Path.#fromResolved(joined);
        }
      }
    }
    return new Path(join(this.#path, ...pathSegments));
  }

  /** Resolves this path to an absolute path along with the provided path segments. */
  resolve(...pathSegments: string[]): Path {
    if (this.#knownResolved && pathSegments.length === 0) {
      return this;
    }

    const resolvedPath = resolve(this.#path, ...pathSegments);
    if (pathSegments.length === 0 && resolvedPath === this.#path) {
      this.#knownResolved = true;
      return this;
    } else {
      return Path.#fromResolved(resolvedPath);
    }
  }

  /**
   * Normalizes the `path`, resolving `'..'` and `'.'` segments.
   * Note that resolving these segments does not necessarily mean that all will be eliminated.
   * A `'..'` at the top-level will be preserved, and an empty path is canonically `'.'`.
   */
  normalize(): Path {
    if (this.#knownResolved) {
      return this;
    }
    const normalized = normalize(this.#path);
    return normalized === this.#path ? this : new Path(normalized);
  }

  /** Resolves the file info of this path following symlinks. */
  async stat(): Promise<_fs.FileInfo | undefined> {
    try {
      return await _fs.stat(this.#path);
    } catch (err) {
      if (_fs.isNotFoundOrNotDirError(err)) {
        return undefined;
      } else {
        throw err;
      }
    }
  }

  /** Synchronously resolves the file info of this path following symlinks. */
  statSync(): _fs.FileInfo | undefined {
    return _fs.statSyncOrUndefined(this.#path);
  }

  /** Resolves the file info of this path without following symlinks. */
  async lstat(): Promise<_fs.FileInfo | undefined> {
    try {
      return await _fs.lstat(this.#path);
    } catch (err) {
      if (_fs.isNotFoundOrNotDirError(err)) {
        return undefined;
      } else {
        throw err;
      }
    }
  }

  /** Synchronously resolves the file info of this path without following symlinks. */
  lstatSync(): _fs.FileInfo | undefined {
    return _fs.lstatSyncOrUndefined(this.#path);
  }

  /**
   * Gets the directory path. In most cases, it is recommended
   * to use `.parent()` instead since it will give you a `PathRef`.
   */
  dirname(): string {
    return dirname(this.#path);
  }

  /** Gets the file or directory name of the path. */
  basename(): string {
    return basename(this.#path);
  }

  /** Resolves the path getting all its ancestor directories in order. */
  *ancestors(): Generator<Path> {
    let ancestor = this.parent();
    while (ancestor != null) {
      yield ancestor;
      ancestor = ancestor.parent();
    }
  }

  /** Iterates over the components of a path. */
  *components(): Generator<string> {
    const p = this.#knownResolved ? this.#path : normalize(this.#path);
    const rootKind = getRootKind(p);
    const prefixEnd = getPrefixEnd(p, rootKind);
    if (rootKind === ROOT_PREFIX) {
      yield p.substring(0, prefixEnd);
    }
    let lastIndex = getBodyStart(p, rootKind, prefixEnd);
    const bodyEnd = getBodyEnd(p, lastIndex);

    while (lastIndex < bodyEnd) {
      const index = nextSlash(p, lastIndex, bodyEnd);
      if (index < 0) {
        yield p.substring(lastIndex, bodyEnd);
        return;
      }
      if (index > lastIndex) {
        yield p.substring(lastIndex, index);
      }
      lastIndex = index + 1;
    }
  }

  /** Gets if the provided path starts with the specified Path, URL, or string.
   *
   * This verifies based on matching the components.
   *
   * ```
   * assert(new Path("/a/b/c").startsWith("/a/b"));
   * assert(!new Path("/example").startsWith("/exam"));
   * ```
   */
  startsWith(path: PathLike): boolean {
    const a = this.#knownResolved ? this.#path : normalize(this.#path);
    const b = Path.#toNormalizedString(path);
    return normalizedStartsWith(a, b);
  }

  /** Gets if the provided path ends with the specified Path, URL, or string.
   *
   * This verifies based on matching the components.
   *
   * ```
   * assert(new Path("/a/b/c").endsWith("b/c"));
   * assert(!new Path("/a/b/example").endsWith("ple"));
   * ```
   */
  endsWith(path: PathLike): boolean {
    const a = this.#knownResolved ? this.#path : normalize(this.#path);
    const b = Path.#toNormalizedString(path);
    return normalizedEndsWith(a, b);
  }

  /** Gets the parent directory or returns undefined if the parent is the root directory. */
  parent(): Path | undefined {
    const resolvedPath = this.resolve();
    const dir = resolvedPath.dirname();
    if (dir === resolvedPath.#path) {
      return undefined;
    } else {
      return Path.#fromResolved(dir);
    }
  }

  /** Gets the parent or throws if the current directory was the root. */
  parentOrThrow(): Path {
    const parent = this.parent();
    if (parent == null) {
      throw new Error(`Cannot get the parent directory of '${this.#path}'.`);
    }
    return parent;
  }

  /**
   * Returns the extension of the path with leading period or undefined
   * if there is no extension.
   */
  extname(): string | undefined {
    const extName = extname(this.#path);
    return extName.length === 0 ? undefined : extName;
  }

  /** Gets a new path reference with the provided extension. */
  withExtname(ext: string): Path {
    const currentExt = this.extname();
    const hasLeadingPeriod = ext.charCodeAt(0) === /* period */ 46;
    if (!hasLeadingPeriod && ext.length !== 0) {
      ext = "." + ext;
    }
    const raw = this.#path;
    let trimmedEnd = raw.length;
    if (
      trimmedEnd > 0 && isPlatformSeparator(raw.charCodeAt(trimmedEnd - 1))
    ) {
      const base = this.basename();
      if (base.length > 0) {
        trimmedEnd = isPlatformSeparator(base.charCodeAt(0))
          ? trimTrailingSeparatorsEnd(raw) + 1
          : trimTrailingSeparatorsEnd(raw);
      }
    }
    return new Path(
      raw.substring(0, trimmedEnd - (currentExt?.length ?? 0)) + ext,
    );
  }

  /** Gets a new path reference with the provided file or directory name. */
  withBasename(basename: string): Path {
    const currentBaseName = this.basename();
    const raw = this.#path;
    if (
      currentBaseName.length > 0 &&
      isPlatformSeparator(currentBaseName.charCodeAt(0))
    ) {
      // root path (e.g. "/" or "C:\"): preserve the root separator
      const prefixEnd = trimTrailingSeparatorsEnd(raw);
      return new Path(raw.substring(0, prefixEnd + 1) + basename);
    }
    const trimmedEnd = currentBaseName.length > 0 &&
        isPlatformSeparator(raw.charCodeAt(raw.length - 1))
      ? trimTrailingSeparatorsEnd(raw)
      : raw.length;
    return new Path(
      raw.substring(0, trimmedEnd - currentBaseName.length) + basename,
    );
  }

  /** Gets the relative path from this path to the specified path. */
  relative(to: PathLike): string {
    const toPathRef = ensurePath(to);
    return relative(this.resolve().#path, toPathRef.resolve().toString());
  }

  /** Gets if the path exists. Beware of TOCTOU issues. */
  exists(): Promise<boolean> {
    return this.lstat().then((info) => info != null);
  }

  /** Synchronously gets if the path exists. Beware of TOCTOU issues. */
  existsSync(): boolean {
    return this.lstatSync() != null;
  }

  /** Resolves to the absolute normalized path, with symbolic links resolved. */
  realPath(): Promise<Path> {
    return _fs.realPath(this.#path).then((path) => Path.#fromResolved(path));
  }

  /** Synchronously resolves to the absolute normalized path, with symbolic links resolved. */
  realPathSync(): Path {
    return Path.#fromResolved(_fs.realPathSync(this.#path));
  }

  /** Creates a directory at this path.
   * @remarks By default, this is recursive.
   */
  async mkdir(options?: _fs.MkdirOptions): Promise<this> {
    await _fs.mkdirFn(this.#path, {
      recursive: true,
      ...options,
    });
    return this;
  }

  /** Synchronously creates a directory at this path.
   * @remarks By default, this is recursive.
   */
  mkdirSync(options?: _fs.MkdirOptions): this {
    _fs.mkdirSyncFn(this.#path, {
      recursive: true,
      ...options,
    });
    return this;
  }

  /**
   * Creates a symlink to the provided target path.
   */
  async symlinkTo(
    targetPath: URL | Path,
    opts: SymlinkOptions,
  ): Promise<void>;
  /**
   * Creates a symlink at the provided path with the provided target text.
   */
  async symlinkTo(
    target: string,
    opts?: Partial<SymlinkOptions>,
  ): Promise<void>;
  async symlinkTo(
    target: PathLike,
    opts?: Partial<SymlinkOptions>,
  ): Promise<void> {
    await createSymlink(this.#resolveCreateSymlinkOpts(target, opts));
  }

  /**
   * Synchronously creates a symlink to the provided target path.
   */
  symlinkToSync(
    targetPath: URL | Path,
    opts: SymlinkOptions,
  ): void;
  /**
   * Synchronously creates a symlink at the provided path with the provided target text.
   */
  symlinkToSync(
    target: string,
    opts?: Partial<SymlinkOptions>,
  ): void;
  symlinkToSync(
    target: PathLike,
    opts?: Partial<SymlinkOptions>,
  ): void {
    createSymlinkSync(this.#resolveCreateSymlinkOpts(target, opts));
  }

  #resolveCreateSymlinkOpts(
    target: PathLike,
    opts: Partial<SymlinkOptions> | undefined,
  ): CreateSymlinkOpts {
    if (opts?.kind == null) {
      if (typeof target === "string") {
        return {
          fromPath: this.resolve(),
          targetPath: ensurePath(target),
          text: target,
          type: opts?.type,
        };
      } else {
        throw new Error(
          "Please specify if this symlink is absolute or relative. Otherwise provide the target text.",
        );
      }
    }
    const targetPath = ensurePath(target).resolve();
    if (opts?.kind === "relative") {
      const fromPath = this.resolve();
      const relativePath = fromPath.parentOrThrow().relative(targetPath);
      return {
        fromPath,
        targetPath,
        text: relativePath,
        type: opts?.type,
      };
    } else {
      return {
        fromPath: this.resolve(),
        targetPath,
        text: targetPath.toString(),
        type: opts?.type,
      };
    }
  }

  /**
   * Creates a hardlink to the provided target path.
   */
  async linkTo(
    targetPath: PathLike,
  ): Promise<void> {
    const targetPathRef = ensurePath(targetPath).resolve();
    await _fs.linkFn(targetPathRef.toString(), this.resolve().toString());
  }

  /**
   * Synchronously creates a hardlink to the provided target path.
   */
  linkToSync(
    targetPath: PathLike,
  ): void {
    const targetPathRef = ensurePath(targetPath).resolve();
    _fs.linkSyncFn(targetPathRef.toString(), this.resolve().toString());
  }

  /** Reads the entries in the directory. */
  async *readDir(): AsyncIterable<DirEntry> {
    const dir = this.resolve();
    for await (const entry of _fs.readDir(dir.#path)) {
      const out = entry as DirEntry;
      out.path = dir.join(entry.name);
      yield out;
    }
  }

  /** Synchronously reads the entries in the directory. */
  *readDirSync(): Iterable<DirEntry> {
    const dir = this.resolve();
    for (const entry of _fs.readDirSync(dir.#path)) {
      const out = entry as DirEntry;
      out.path = dir.join(entry.name);
      yield out;
    }
  }

  /** Reads only the directory file paths, not including symlinks. */
  async *readDirFilePaths(): AsyncIterable<Path> {
    const dir = this.resolve();
    for await (const entry of _fs.readDir(dir.#path)) {
      if (entry.isFile()) {
        yield dir.join(entry.name);
      }
    }
  }

  /** Synchronously reads only the directory file paths, not including symlinks. */
  *readDirFilePathsSync(): Iterable<Path> {
    const dir = this.resolve();
    for (const entry of _fs.readDirSync(dir.#path)) {
      if (entry.isFile()) {
        yield dir.join(entry.name);
      }
    }
  }

  /** Reads the bytes from the file. */
  readBytes(options?: _fs.ReadFileOptions): Promise<Uint8Array> {
    return _fs.readFile(this.#path, options);
  }

  /** Synchronously reads the bytes from the file. */
  readBytesSync(): Uint8Array {
    return _fs.readFileSync(this.#path);
  }

  /** Calls `.readBytes()`, but returns undefined if the path doesn't exist. */
  readMaybeBytes(
    options?: _fs.ReadFileOptions,
  ): Promise<Uint8Array | undefined> {
    return notFoundToUndefined(() => this.readBytes(options));
  }

  /** Calls `.readBytesSync()`, but returns undefined if the path doesn't exist. */
  readMaybeBytesSync(): Uint8Array | undefined {
    return notFoundToUndefinedSync(() => this.readBytesSync());
  }

  /** Reads the text from the file. */
  readText(options?: _fs.ReadFileOptions): Promise<string> {
    return _fs.readTextFile(this.#path, options);
  }

  /** Synchronously reads the text from the file. */
  readTextSync(): string {
    return _fs.readTextFileSync(this.#path);
  }

  /** Calls `.readText()`, but returns undefined when the path doesn't exist.
   * @remarks This still errors for other kinds of errors reading a file.
   */
  readMaybeText(options?: _fs.ReadFileOptions): Promise<string | undefined> {
    return notFoundToUndefined(() => this.readText(options));
  }

  /** Calls `.readTextSync()`, but returns undefined when the path doesn't exist.
   * @remarks This still errors for other kinds of errors reading a file.
   */
  readMaybeTextSync(): string | undefined {
    return notFoundToUndefinedSync(() => this.readTextSync());
  }

  /** Reads the file's text and returns an array of its lines.
   *
   * Lines are split at `\n` or `\r\n`. Line terminators are not included.
   * A trailing blank line caused by a final line ending is excluded (matches
   * [Rust's `str::lines`](https://doc.rust-lang.org/std/primitive.str.html#method.lines)).
   */
  async lines(options?: _fs.ReadFileOptions): Promise<string[]> {
    return splitLines(await this.readText(options));
  }

  /** Synchronously reads the file's text and returns an array of its lines.
   *
   * See `.lines()` for the splitting semantics.
   */
  linesSync(): string[] {
    return splitLines(this.readTextSync());
  }

  /** Streams the file and iterates over its lines without loading it all into memory.
   *
   * See `.lines()` for the splitting semantics.
   */
  async *linesIter(
    options?: _fs.ReadFileOptions,
  ): AsyncIterableIterator<string> {
    const signal = options?.signal;
    signal?.throwIfAborted();
    const file = await _fs.openFile(this.#path, { read: true });
    try {
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      const chunk = new Uint8Array(LINE_READ_CHUNK_SIZE);
      const lineBuf = new LineBuffer();
      while (true) {
        signal?.throwIfAborted();
        const n = await file.read(chunk);
        signal?.throwIfAborted();
        if (n === 0) break;
        const decoded = decoder.decode(
          n === chunk.length ? chunk : chunk.subarray(0, n),
          { stream: true },
        );
        if (decoded.length === 0) continue;
        let nl = decoded.indexOf("\n");
        if (nl === -1) {
          lineBuf.appendChunk(decoded);
          continue;
        }
        yield lineBuf.completeFirstLine(decoded, nl);
        let start = nl + 1;
        while (true) {
          nl = decoded.indexOf("\n", start);
          if (nl === -1) break;
          signal?.throwIfAborted();
          const end = nl > start && decoded.charCodeAt(nl - 1) === 13
            ? nl - 1
            : nl;
          yield decoded.substring(start, end);
          start = nl + 1;
        }
        if (start < decoded.length) {
          lineBuf.setRemainder(decoded.substring(start));
        }
      }
      const lastLine = lineBuf.flush(decoder.decode());
      if (lastLine !== undefined) {
        signal?.throwIfAborted();
        yield lastLine;
      }
    } finally {
      try {
        await _fs.closeFileAsync(file);
      } catch {
        // ignore
      }
    }
  }

  /** Synchronously streams the file and iterates over its lines without
   * loading it all into memory.
   *
   * See `.lines()` for the splitting semantics.
   */
  *linesIterSync(): IterableIterator<string> {
    const file = _fs.openFileSync(this.#path, { read: true });
    try {
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      const chunk = new Uint8Array(LINE_READ_CHUNK_SIZE);
      const lineBuf = new LineBuffer();
      while (true) {
        const n = file.readSync(chunk);
        if (n === 0) break;
        const decoded = decoder.decode(
          n === chunk.length ? chunk : chunk.subarray(0, n),
          { stream: true },
        );
        if (decoded.length === 0) continue;
        let nl = decoded.indexOf("\n");
        if (nl === -1) {
          lineBuf.appendChunk(decoded);
          continue;
        }
        yield lineBuf.completeFirstLine(decoded, nl);
        let start = nl + 1;
        while (true) {
          nl = decoded.indexOf("\n", start);
          if (nl === -1) break;
          const end = nl > start && decoded.charCodeAt(nl - 1) === 13
            ? nl - 1
            : nl;
          yield decoded.substring(start, end);
          start = nl + 1;
        }
        if (start < decoded.length) {
          lineBuf.setRemainder(decoded.substring(start));
        }
      }
      const lastLine = lineBuf.flush(decoder.decode());
      if (lastLine !== undefined) {
        yield lastLine;
      }
    } finally {
      try {
        file.close();
      } catch {
        // ignore
      }
    }
  }

  /** Reads and parses the file as JSON, throwing if it doesn't exist or is not valid JSON. */
  async readJson<T>(options?: _fs.ReadFileOptions): Promise<T> {
    return this.#parseJson<T>(await this.readText(options));
  }

  /** Synchronously reads and parses the file as JSON, throwing if it doesn't
   * exist or is not valid JSON. */
  readJsonSync<T>(): T {
    return this.#parseJson<T>(this.readTextSync());
  }

  #parseJson<T>(text: string) {
    try {
      return JSON.parse(text) as T;
    } catch (err) {
      throw new Error(`Failed parsing JSON in '${this.toString()}'.`, {
        cause: err,
      });
    }
  }

  /**
   * Calls `.readJson()`, but returns undefined if the file doesn't exist.
   * @remarks This method will still throw if the file cannot be parsed as JSON.
   */
  readMaybeJson<T>(options?: _fs.ReadFileOptions): Promise<T | undefined> {
    return notFoundToUndefined(() => this.readJson<T>(options));
  }

  /**
   * Calls `.readJsonSync()`, but returns undefined if the file doesn't exist.
   * @remarks This method will still throw if the file cannot be parsed as JSON.
   */
  readMaybeJsonSync<T>(): T | undefined {
    return notFoundToUndefinedSync(() => this.readJsonSync<T>());
  }

  /** Writes out the provided bytes or text to the file.
   *
   * Strings are encoded as UTF-8.
   */
  async write(
    data: string | Uint8Array,
    options?: _fs.WriteFileOptions,
  ): Promise<this> {
    const bytes = typeof data === "string"
      ? new TextEncoder().encode(data)
      : data;
    await this.#withFileForWriting(options, (file) => {
      return writeAll(file, bytes, options?.signal);
    });
    return this;
  }

  /** Synchronously writes out the provided bytes or text to the file.
   *
   * Strings are encoded as UTF-8.
   */
  writeSync(
    data: string | Uint8Array,
    options?: _fs.WriteFileOptions,
  ): this {
    const bytes = typeof data === "string"
      ? new TextEncoder().encode(data)
      : data;
    this.#withFileForWritingSync(options, (file) => {
      writeAllSync(file, bytes, options?.signal);
    });
    return this;
  }

  /** Writes the provided text to the file.
   * @deprecated Use `.write(text)` instead — `write` now accepts strings.
   */
  writeText(text: string, options?: _fs.WriteFileOptions): Promise<this> {
    return this.write(text, options);
  }

  /** Synchronously writes the provided text to the file.
   * @deprecated Use `.writeSync(text)` instead — `writeSync` now accepts strings.
   */
  writeTextSync(text: string, options?: _fs.WriteFileOptions): this {
    return this.writeSync(text, options);
  }

  /** Writes out the provided object as compact JSON. */
  async writeJson(
    obj: unknown,
    options?: _fs.WriteFileOptions,
  ): Promise<this> {
    await this.write(JSON.stringify(obj) + "\n", options);
    return this;
  }

  /** Synchronously writes out the provided object as compact JSON. */
  writeJsonSync(obj: unknown, options?: _fs.WriteFileOptions): this {
    this.writeSync(JSON.stringify(obj) + "\n", options);
    return this;
  }

  /** Writes out the provided object as formatted JSON. */
  async writeJsonPretty(
    obj: unknown,
    options?: _fs.WriteFileOptions,
  ): Promise<this> {
    await this.write(JSON.stringify(obj, undefined, 2) + "\n", options);
    return this;
  }

  /** Synchronously writes out the provided object as formatted JSON. */
  writeJsonPrettySync(obj: unknown, options?: _fs.WriteFileOptions): this {
    this.writeSync(JSON.stringify(obj, undefined, 2) + "\n", options);
    return this;
  }

  /** Appends the provided bytes or text to the file.
   *
   * Strings are encoded as UTF-8.
   */
  async append(
    data: string | Uint8Array,
    options?: Omit<_fs.WriteFileOptions, "append">,
  ): Promise<this> {
    const bytes = typeof data === "string"
      ? new TextEncoder().encode(data)
      : data;
    await this.#withFileForAppending(
      options,
      (file) => writeAll(file, bytes, options?.signal),
    );
    return this;
  }

  /** Synchronously appends the provided bytes or text to the file.
   *
   * Strings are encoded as UTF-8.
   */
  appendSync(
    data: string | Uint8Array,
    options?: Omit<_fs.WriteFileOptions, "append">,
  ): this {
    const bytes = typeof data === "string"
      ? new TextEncoder().encode(data)
      : data;
    this.#withFileForAppendingSync(options, (file) => {
      writeAllSync(file, bytes, options?.signal);
    });
    return this;
  }

  #withFileForAppending<T>(
    options: Omit<_fs.WriteFileOptions, "append"> | undefined,
    action: (file: _fs.FsFile) => Promise<T>,
  ) {
    return this.#withFileForWriting({
      append: true,
      ...options,
    }, action);
  }

  async #withFileForWriting<T>(
    options: _fs.WriteFileOptions | undefined,
    action: (file: _fs.FsFile) => Promise<T>,
  ) {
    const file = await this.#openFileMaybeCreatingDirectory({
      write: true,
      create: true,
      truncate: options?.append !== true,
      ...options,
    });
    try {
      return await action(file);
    } finally {
      try {
        file.close();
      } catch {
        // ignore
      }
    }
  }

  /** Opens a file, but handles if the directory does not exist. */
  async #openFileMaybeCreatingDirectory(options: _fs.OpenOptions) {
    const resolvedPath = this.resolve(); // pre-resolve before going async in case the cwd changes
    try {
      return await resolvedPath.open(options);
    } catch (err) {
      if (_fs.isNotFoundError(err)) {
        // attempt to create the parent directory when it doesn't exist
        const parent = resolvedPath.parent();
        if (parent != null) {
          try {
            await parent.mkdir();
          } catch {
            throw err; // throw the original error
          }
        }
        return await resolvedPath.open(options);
      } else {
        throw err;
      }
    }
  }

  #withFileForAppendingSync<T>(
    options: Omit<_fs.WriteFileOptions, "append"> | undefined,
    action: (file: _fs.FsFile) => T,
  ) {
    return this.#withFileForWritingSync({
      append: true,
      ...options,
    }, action);
  }

  #withFileForWritingSync<T>(
    options: _fs.WriteFileOptions | undefined,
    action: (file: _fs.FsFile) => T,
  ) {
    const file = this.#openFileForWritingSync(options);
    try {
      return action(file);
    } finally {
      try {
        file.close();
      } catch {
        // ignore
      }
    }
  }

  /** Opens a file for writing, but handles if the directory does not exist. */
  #openFileForWritingSync(options: _fs.WriteFileOptions | undefined) {
    return this.#openFileMaybeCreatingDirectorySync({
      write: true,
      create: true,
      truncate: options?.append !== true,
      ...options,
    });
  }

  /** Opens a file for writing, but handles if the directory does not exist. */
  #openFileMaybeCreatingDirectorySync(options: _fs.OpenOptions) {
    try {
      return this.openSync(options);
    } catch (err) {
      if (_fs.isNotFoundError(err)) {
        // attempt to create the parent directory when it doesn't exist
        const parent = this.resolve().parent();
        if (parent != null) {
          try {
            parent.mkdirSync();
          } catch {
            throw err; // throw the original error
          }
        }
        return this.openSync(options);
      } else {
        throw err;
      }
    }
  }

  /** Changes the permissions of the file or directory. */
  async chmod(mode: number): Promise<this> {
    await _fs.chmod(this.#path, mode);
    return this;
  }

  /** Synchronously changes the permissions of the file or directory. */
  chmodSync(mode: number): this {
    _fs.chmodSync(this.#path, mode);
    return this;
  }

  /** Changes the ownership permissions of the file. */
  async chown(uid: number | null, gid: number | null): Promise<this> {
    await _fs.chown(this.#path, uid, gid);
    return this;
  }

  /** Synchronously changes the ownership permissions of the file. */
  chownSync(uid: number | null, gid: number | null): this {
    _fs.chownSync(this.#path, uid, gid);
    return this;
  }

  /** Creates a new file or opens the existing one. */
  create(): Promise<FsFileWrapper> {
    return _fs.createFile(this.#path)
      .then((file) => createFsFileWrapper(file));
  }

  /** Synchronously creates a new file or opens the existing one. */
  createSync(): FsFileWrapper {
    return createFsFileWrapper(_fs.createFileSync(this.#path));
  }

  /** Creates a file throwing if a file previously existed. */
  createNew(): Promise<FsFileWrapper> {
    return this.open({
      createNew: true,
      read: true,
      write: true,
    });
  }

  /** Synchronously creates a file throwing if a file previously existed. */
  createNewSync(): FsFileWrapper {
    return this.openSync({
      createNew: true,
      read: true,
      write: true,
    });
  }

  /** Opens a file. */
  open(options?: _fs.OpenOptions): Promise<FsFileWrapper> {
    return _fs.openFile(this.#path, options)
      .then((file) => createFsFileWrapper(file));
  }

  /** Opens a file synchronously. */
  openSync(options?: _fs.OpenOptions): FsFileWrapper {
    return createFsFileWrapper(_fs.openFileSync(this.#path, options));
  }

  /** Removes the file or directory from the file system. */
  async remove(options?: _fs.RemoveOptions): Promise<this> {
    await _fs.remove(this.#path, options);
    return this;
  }

  /** Removes the file or directory from the file system synchronously. */
  removeSync(options?: _fs.RemoveOptions): this {
    _fs.removeSync(this.#path, options);
    return this;
  }

  /** Removes the file or directory from the file system, but doesn't throw
   * when the file doesn't exist.
   */
  async ensureRemove(options?: _fs.RemoveOptions): Promise<this> {
    try {
      return await this.remove(options);
    } catch (err) {
      if (_fs.isNotFoundError(err)) {
        return this;
      } else {
        throw err;
      }
    }
  }

  /** Removes the file or directory from the file system, but doesn't throw
   * when the file doesn't exist.
   */
  ensureRemoveSync(options?: _fs.RemoveOptions): this {
    try {
      return this.removeSync(options);
    } catch (err) {
      if (_fs.isNotFoundError(err)) {
        return this;
      } else {
        throw err;
      }
    }
  }

  /**
   * Ensures that a directory is empty.
   * Deletes directory contents if the directory is not empty.
   * If the directory does not exist, it is created.
   * The directory itself is not deleted.
   */
  async emptyDir(): Promise<this> {
    await _fs.emptyDir(this.#path);
    return this;
  }

  /** Synchronous version of `emptyDir()` */
  emptyDirSync(): this {
    _fs.emptyDirSync(this.#path);
    return this;
  }

  /** Ensures that the directory exists.
   * If the directory structure does not exist, it is created. Like mkdir -p.
   */
  async ensureDir(): Promise<this> {
    await _fs.ensureDir(this.#path);
    return this;
  }

  /** Synchronously ensures that the directory exists.
   * If the directory structure does not exist, it is created. Like mkdir -p.
   */
  ensureDirSync(): this {
    _fs.ensureDirSync(this.#path);
    return this;
  }

  /**
   * Ensures that the file exists.
   * If the file that is requested to be created is in directories that do
   * not exist these directories are created. If the file already exists,
   * it is NOTMODIFIED.
   */
  async ensureFile(): Promise<this> {
    await _fs.ensureFile(this.#path);
    return this;
  }

  /**
   * Synchronously ensures that the file exists.
   * If the file that is requested to be created is in directories that do
   * not exist these directories are created. If the file already exists,
   * it is NOTMODIFIED.
   */
  ensureFileSync(): this {
    _fs.ensureFileSync(this.#path);
    return this;
  }

  /** Copies a file or directory to the provided destination.
   * @returns The destination path.
   */
  async copy(
    destinationPath: PathLike,
    options?: { overwrite?: boolean },
  ): Promise<Path> {
    const pathRef = ensurePath(destinationPath);
    await _fs.copy(this.#path, pathRef.toString(), options);
    return pathRef;
  }

  /** Copies a file or directory to the provided destination synchronously.
   * @returns The destination path.
   */
  copySync(
    destinationPath: PathLike,
    options?: { overwrite?: boolean },
  ): Path {
    const pathRef = ensurePath(destinationPath);
    _fs.copySync(this.#path, pathRef.toString(), options);
    return pathRef;
  }

  /**
   * Copies the file or directory to the specified directory.
   * @returns The destination path.
   */
  copyToDir(
    destinationDirPath: PathLike,
    options?: { overwrite?: boolean },
  ): Promise<Path> {
    const destinationPath = ensurePath(destinationDirPath)
      .join(this.basename());
    return this.copy(destinationPath, options);
  }

  /**
   * Copies the file or directory to the specified directory synchronously.
   * @returns The destination path.
   */
  copyToDirSync(
    destinationDirPath: PathLike,
    options?: { overwrite?: boolean },
  ): Path {
    const destinationPath = ensurePath(destinationDirPath)
      .join(this.basename());
    return this.copySync(destinationPath, options);
  }

  /**
   * Copies the file to the specified destination path.
   * @returns The destination path.
   */
  copyFile(destinationPath: PathLike): Promise<Path> {
    const pathRef = ensurePath(destinationPath);
    return _fs.copyFileFn(this.#path, pathRef.toString())
      .then(() => pathRef);
  }

  /**
   * Copies the file to the destination path synchronously.
   * @returns The destination path.
   */
  copyFileSync(destinationPath: PathLike): Path {
    const pathRef = ensurePath(destinationPath);
    _fs.copyFileSyncFn(this.#path, pathRef.toString());
    return pathRef;
  }

  /**
   * Copies the file to the specified directory.
   * @returns The destination path.
   */
  copyFileToDir(destinationDirPath: PathLike): Promise<Path> {
    const destinationPath = ensurePath(destinationDirPath)
      .join(this.basename());
    return this.copyFile(destinationPath);
  }

  /**
   * Copies the file to the specified directory synchronously.
   * @returns The destination path.
   */
  copyFileToDirSync(destinationDirPath: PathLike): Path {
    const destinationPath = ensurePath(destinationDirPath)
      .join(this.basename());
    return this.copyFileSync(destinationPath);
  }

  /**
   * Moves the file or directory returning a promise that resolves to
   * the renamed path.
   * @returns The destination path.
   */
  rename(newPath: PathLike): Promise<Path> {
    const pathRef = ensurePath(newPath);
    return _fs.renameFn(this.#path, pathRef.toString()).then(() => pathRef);
  }

  /**
   * Moves the file or directory returning the renamed path synchronously.
   * @returns The destination path.
   */
  renameSync(newPath: PathLike): Path {
    const pathRef = ensurePath(newPath);
    _fs.renameSyncFn(this.#path, pathRef.toString());
    return pathRef;
  }

  /**
   * Moves the file or directory to the specified directory.
   * @returns The destination path.
   */
  renameToDir(destinationDirPath: PathLike): Promise<Path> {
    const destinationPath = ensurePath(destinationDirPath)
      .join(this.basename());
    return this.rename(destinationPath);
  }

  /**
   * Moves the file or directory to the specified directory synchronously.
   * @returns The destination path.
   */
  renameToDirSync(destinationDirPath: PathLike): Path {
    const destinationPath = ensurePath(destinationDirPath)
      .join(this.basename());
    return this.renameSync(destinationPath);
  }

  /** Opens the file and pipes it to the writable stream. */
  async pipeTo(
    dest: WritableStream<Uint8Array>,
    options?: StreamPipeOptions,
  ): Promise<this> {
    const file = await _fs.openFile(this.#path, { read: true });
    try {
      await file.readable.pipeTo(dest, options);
    } finally {
      try {
        file.close();
      } catch {
        // ignore
      }
    }
    return this;
  }

  static #fromResolved(path: string): Path {
    const pathRef = new Path(path);
    pathRef.#knownResolved = true;
    return pathRef;
  }

  static #toNormalizedString(path: PathLike): string {
    if (typeof path === "string") {
      return normalize(isFileUrl(path) ? fromFileUrl(path) : path);
    } else if (path instanceof Path) {
      if (#knownResolved in path) {
        return path.#knownResolved ? path.#path : normalize(path.#path);
      }
      return normalize((path as Path).toString());
    } else if (path instanceof URL) {
      return normalize(fromFileUrl(path));
    } else {
      throw new Error(
        `Invalid path argument: ${
          formatInvalidArg(path)
        }\n\nProvide a URL, string, or another Path.`,
      );
    }
  }
}

function ensurePath(path: PathLike): Path {
  if (typeof path === "string") {
    return new Path(path);
  }
  return path instanceof Path ? path : new Path(path);
}

function createFsFileWrapper(file: _fs.FsFile): FsFileWrapper {
  Object.setPrototypeOf(file, FsFileWrapper.prototype);
  return file as FsFileWrapper;
}

/** A handle to an open file. */
export class FsFileWrapper extends _fs.FsFile {
  /** Writes the provided text to this file, looping to handle partial writes. */
  writeText(text: string): Promise<this> {
    return this.writeBytes(new TextEncoder().encode(text));
  }

  /** Synchronously writes the provided text to this file, looping to handle partial writes. */
  writeTextSync(text: string): this {
    return this.writeBytesSync(new TextEncoder().encode(text));
  }

  /** Writes all the provided bytes to this file, looping to handle partial writes. */
  async writeBytes(bytes: Uint8Array): Promise<this> {
    let nwritten = 0;
    while (nwritten < bytes.length) {
      nwritten += await this.write(bytes.subarray(nwritten));
    }
    return this;
  }

  /** Synchronously writes all the provided bytes to this file, looping to handle partial writes. */
  writeBytesSync(bytes: Uint8Array): this {
    let nwritten = 0;
    while (nwritten < bytes.length) {
      nwritten += this.writeSync(bytes.subarray(nwritten));
    }
    return this;
  }

  /** Writes all the provided data to this file, dispatching to `.writeText` or `.writeBytes` based on input type. */
  writeAll(data: string | Uint8Array): Promise<this> {
    return typeof data === "string"
      ? this.writeText(data)
      : this.writeBytes(data);
  }

  /** Synchronously writes all the provided data to this file, dispatching to `.writeTextSync` or `.writeBytesSync` based on input type. */
  writeAllSync(data: string | Uint8Array): this {
    return typeof data === "string"
      ? this.writeTextSync(data)
      : this.writeBytesSync(data);
  }
}

async function createSymlink(opts: CreateSymlinkOpts) {
  let kind = opts.type;
  if (kind == null && _fs.isWindows()) {
    const info = await opts.targetPath.lstat();
    if (info?.isDirectory()) {
      kind = "dir";
    } else if (info?.isFile()) {
      kind = "file";
    } else {
      throw _fs.createNotFoundError(
        `The target path '${opts.targetPath}' did not exist or path kind could not be determined. ` +
          `When the path doesn't exist, you need to specify a symlink type on Windows.`,
      );
    }
  }

  await _fs.symlinkFn(
    opts.text,
    opts.fromPath.toString(),
    kind == null ? undefined : {
      type: kind,
    },
  );
}

interface CreateSymlinkOpts {
  fromPath: Path;
  targetPath: Path;
  text: string;
  type: "file" | "dir" | "junction" | undefined;
}

function createSymlinkSync(opts: CreateSymlinkOpts) {
  let kind = opts.type;
  if (kind == null && _fs.isWindows()) {
    const info = opts.targetPath.lstatSync();
    if (info?.isDirectory()) {
      kind = "dir";
    } else if (info?.isFile()) {
      kind = "file";
    } else {
      throw _fs.createNotFoundError(
        `The target path '${opts.targetPath}' did not exist or path kind could not be determined. ` +
          `When the path doesn't exist, you need to specify a symlink type on Windows.`,
      );
    }
  }

  _fs.symlinkSyncFn(
    opts.text,
    opts.fromPath.toString(),
    kind == null ? undefined : {
      type: kind,
    },
  );
}

async function notFoundToUndefined<T>(action: () => Promise<T>) {
  try {
    return await action();
  } catch (err) {
    if (_fs.isNotFoundOrNotDirError(err)) {
      return undefined;
    } else {
      throw err;
    }
  }
}

function notFoundToUndefinedSync<T>(action: () => T) {
  try {
    return action();
  } catch (err) {
    if (_fs.isNotFoundOrNotDirError(err)) {
      return undefined;
    } else {
      throw err;
    }
  }
}

async function writeAll(
  writer: { write(data: Uint8Array): Promise<number> },
  data: Uint8Array,
  signal?: AbortSignal,
) {
  let nwritten = 0;
  while (nwritten < data.length) {
    signal?.throwIfAborted();
    nwritten += await writer.write(data.subarray(nwritten));
  }
}

function writeAllSync(
  writer: { writeSync(data: Uint8Array): number },
  data: Uint8Array,
  signal?: AbortSignal,
) {
  let nwritten = 0;
  while (nwritten < data.length) {
    signal?.throwIfAborted();
    nwritten += writer.writeSync(data.subarray(nwritten));
  }
}

const LINE_READ_CHUNK_SIZE = 65536;

class LineBuffer {
  #remainder = "";
  #pending: string[] | undefined;

  appendChunk(decoded: string): void {
    if (this.#pending !== undefined) {
      this.#pending.push(decoded);
    } else if (this.#remainder.length === 0) {
      this.#remainder = decoded;
    } else {
      this.#pending = [this.#remainder, decoded];
      this.#remainder = "";
    }
  }

  completeFirstLine(decoded: string, nl: number): string {
    let line: string;
    if (this.#pending !== undefined) {
      if (nl > 0) this.#pending.push(decoded.substring(0, nl));
      line = this.#pending.join("");
      this.#pending = undefined;
    } else if (this.#remainder.length > 0) {
      line = nl > 0
        ? this.#remainder + decoded.substring(0, nl)
        : this.#remainder;
      this.#remainder = "";
    } else {
      line = decoded.substring(0, nl);
    }
    if (line.length > 0 && line.charCodeAt(line.length - 1) === 13) {
      return line.substring(0, line.length - 1);
    }
    return line;
  }

  setRemainder(text: string): void {
    this.#remainder = text;
  }

  flush(tail: string): string | undefined {
    if (this.#pending !== undefined) {
      if (tail.length > 0) this.#pending.push(tail);
      const out = this.#pending.join("");
      this.#pending = undefined;
      return out;
    }
    if (this.#remainder.length > 0 || tail.length > 0) {
      const out = this.#remainder.length > 0
        ? (tail.length > 0 ? this.#remainder + tail : this.#remainder)
        : tail;
      this.#remainder = "";
      return out;
    }
    return undefined;
  }
}

function splitLines(text: string): string[] {
  if (text === "") return [];
  const lines = text.split("\n");
  const endedWithNewline = lines[lines.length - 1] === "";
  if (endedWithNewline) {
    lines.pop();
  }
  if (text.includes("\r")) {
    // only strip \r from lines that were followed by \n
    const limit = endedWithNewline ? lines.length : lines.length - 1;
    for (let i = 0; i < limit; i++) {
      const line = lines[i];
      if (line.length > 0 && line.charCodeAt(line.length - 1) === 13) {
        lines[i] = line.substring(0, line.length - 1);
      }
    }
  }
  return lines;
}

const IS_WINDOWS_PATH = SEPARATOR === "\\";
const ROOT_NONE = 0;
const ROOT_SLASH = 1;
const ROOT_PREFIX = 2;

function normalizedStartsWith(a: string, b: string): boolean {
  const aKind = getRootKind(a);
  const bKind = getRootKind(b);
  if (aKind !== bKind) return false;

  const aPrefixEnd = getPrefixEnd(a, aKind);
  const bPrefixEnd = getPrefixEnd(b, bKind);
  if (
    aKind === ROOT_PREFIX &&
    !eqPathRange(a, 0, aPrefixEnd, b, 0, bPrefixEnd)
  ) {
    return false;
  }

  const aBodyStart = getBodyStart(a, aKind, aPrefixEnd);
  const bBodyStart = getBodyStart(b, bKind, bPrefixEnd);
  const aBodyEnd = getBodyEnd(a, aBodyStart);
  const bBodyEnd = getBodyEnd(b, bBodyStart);
  if (bBodyStart === bBodyEnd) {
    return true;
  }

  let ai = aBodyStart;
  let bi = bBodyStart;
  while (bi < bBodyEnd) {
    if (ai >= aBodyEnd) return false;
    const ac = a.charCodeAt(ai);
    const bc = b.charCodeAt(bi);
    if (isAnySlash(ac) && isAnySlash(bc)) {
      while (ai < aBodyEnd && isAnySlash(a.charCodeAt(ai))) ai++;
      while (bi < bBodyEnd && isAnySlash(b.charCodeAt(bi))) bi++;
    } else if (ac === bc) {
      ai++;
      bi++;
    } else {
      return false;
    }
  }
  return ai === aBodyEnd || isAnySlash(a.charCodeAt(ai));
}

function normalizedEndsWith(a: string, b: string): boolean {
  const aKind = getRootKind(a);
  const bKind = getRootKind(b);
  const aPrefixEnd = getPrefixEnd(a, aKind);
  const bPrefixEnd = getPrefixEnd(b, bKind);
  const aBodyStart = getBodyStart(a, aKind, aPrefixEnd);
  const bBodyStart = getBodyStart(b, bKind, bPrefixEnd);
  const aBodyEnd = getBodyEnd(a, aBodyStart);
  const bBodyEnd = getBodyEnd(b, bBodyStart);

  if (bKind !== ROOT_NONE) {
    if (aKind !== bKind) return false;
    if (
      bKind === ROOT_PREFIX &&
      !eqPathRange(a, 0, aPrefixEnd, b, 0, bPrefixEnd)
    ) {
      return false;
    }
    return eqPathRange(a, aBodyStart, aBodyEnd, b, bBodyStart, bBodyEnd);
  }

  let ai = aBodyEnd - 1;
  let bi = bBodyEnd - 1;
  while (bi >= bBodyStart) {
    if (ai < aBodyStart) return false;
    const ac = a.charCodeAt(ai);
    const bc = b.charCodeAt(bi);
    if (isAnySlash(ac) && isAnySlash(bc)) {
      while (ai >= aBodyStart && isAnySlash(a.charCodeAt(ai))) ai--;
      while (bi >= bBodyStart && isAnySlash(b.charCodeAt(bi))) bi--;
    } else if (ac === bc) {
      ai--;
      bi--;
    } else {
      return false;
    }
  }
  return ai < aBodyStart || isAnySlash(a.charCodeAt(ai));
}

function isFileUrl(path: string): boolean {
  if (path.length < 7) return false;
  const c0 = path.charCodeAt(0);
  if (c0 !== 102 && c0 !== 70) return false;
  return path.charCodeAt(4) === 58 &&
    path.charCodeAt(5) === 47 &&
    path.charCodeAt(6) === 47 &&
    (path.charCodeAt(1) | 32) === 105 &&
    (path.charCodeAt(2) | 32) === 108 &&
    (path.charCodeAt(3) | 32) === 101;
}

function formatInvalidArg(value: unknown): string {
  try {
    return String(value);
  } catch {
    return Object.prototype.toString.call(value);
  }
}

function isSimpleSegment(seg: string): boolean {
  if (typeof seg !== "string" || seg.length === 0) return false;
  if (seg === "." || seg === "..") return false;
  for (let i = 0; i < seg.length; i++) {
    const c = seg.charCodeAt(i);
    if (c === 47 || c === 92 || (IS_WINDOWS_PATH && c === 58)) {
      return false;
    }
  }
  return true;
}

function trimTrailingSeparatorsEnd(p: string): number {
  let end = p.length;
  while (end > 0 && isPlatformSeparator(p.charCodeAt(end - 1))) {
    end--;
  }
  return end;
}

function getRootKind(p: string): number {
  if (p.length === 0) return ROOT_NONE;
  const c0 = p.charCodeAt(0);
  if (c0 === 92 && p.length >= 2 && p.charCodeAt(1) === 92) {
    return p.length > 2 && !isAnySlash(p.charCodeAt(2))
      ? ROOT_PREFIX
      : ROOT_SLASH;
  }
  if (isAnySlash(c0)) {
    return ROOT_SLASH;
  }
  if (
    p.length >= 3 && isAsciiLetter(c0) && p.charCodeAt(1) === 58 &&
    isAnySlash(p.charCodeAt(2))
  ) {
    return ROOT_PREFIX;
  }
  return ROOT_NONE;
}

function getPrefixEnd(p: string, rootKind: number): number {
  if (rootKind !== ROOT_PREFIX) return 0;
  if (
    p.length >= 4 && p.charCodeAt(0) === 92 && p.charCodeAt(1) === 92 &&
    p.charCodeAt(2) === 63 && p.charCodeAt(3) === 92
  ) {
    if (
      p.length > 8 &&
      (p.charCodeAt(4) | 32) === 117 &&
      (p.charCodeAt(5) | 32) === 110 &&
      (p.charCodeAt(6) | 32) === 99 &&
      isAnySlash(p.charCodeAt(7)) &&
      !isAnySlash(p.charCodeAt(8))
    ) {
      return scanUncPrefixEnd(p, 8);
    }
    const end = nextSlash(p, 4);
    return end === -1 ? p.length : end;
  }
  if (p.charCodeAt(0) === 92 && p.charCodeAt(1) === 92) {
    return scanUncPrefixEnd(p, 2);
  }
  return 2;
}

function scanUncPrefixEnd(p: string, start: number): number {
  const serverEnd = nextSlash(p, start);
  if (serverEnd === -1) return p.length;
  if (serverEnd + 1 >= p.length || isAnySlash(p.charCodeAt(serverEnd + 1))) {
    return serverEnd;
  }
  const shareEnd = nextSlash(p, serverEnd + 1);
  return shareEnd === -1 ? p.length : shareEnd;
}

function getBodyStart(p: string, rootKind: number, prefixEnd: number): number {
  let i = rootKind === ROOT_PREFIX ? prefixEnd : 0;
  if (rootKind !== ROOT_NONE) {
    while (i < p.length && isAnySlash(p.charCodeAt(i))) {
      i++;
    }
  }
  return i;
}

function getBodyEnd(p: string, bodyStart: number): number {
  let end = p.length;
  while (end > bodyStart && isAnySlash(p.charCodeAt(end - 1))) {
    end--;
  }
  return end;
}

function eqPathRange(
  a: string,
  aStart: number,
  aEnd: number,
  b: string,
  bStart: number,
  bEnd: number,
): boolean {
  let ai = aStart;
  let bi = bStart;
  while (ai < aEnd && bi < bEnd) {
    const ac = a.charCodeAt(ai);
    const bc = b.charCodeAt(bi);
    if (isAnySlash(ac) && isAnySlash(bc)) {
      while (ai < aEnd && isAnySlash(a.charCodeAt(ai))) ai++;
      while (bi < bEnd && isAnySlash(b.charCodeAt(bi))) bi++;
    } else if (ac === bc) {
      ai++;
      bi++;
    } else {
      return false;
    }
  }
  return ai === aEnd && bi === bEnd;
}

function nextSlash(path: string, start: number, end = path.length): number {
  for (let i = start; i < end; i++) {
    if (isAnySlash(path.charCodeAt(i))) {
      return i;
    }
  }
  return -1;
}

function isAnySlash(c: number): boolean {
  return c === 47 || c === 92;
}

function isPlatformSeparator(c: number): boolean {
  return IS_WINDOWS_PATH ? (c === 47 || c === 92) : c === 47;
}

function isAsciiLetter(c: number): boolean {
  const lower = c | 32;
  return lower >= 97 && lower <= 122;
}
