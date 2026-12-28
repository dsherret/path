import {
  basename,
  dirname,
  isAbsolute,
  parse,
  resolve,
  SEPARATOR,
} from "@std/path";

const IS_WINDOWS = globalThis.process?.platform === "win32";
const NO_THROW_STAT_OPTIONS = { throwIfNoEntry: false } as const;
const WITH_FILE_TYPES_OPTIONS = { withFileTypes: true } as const;
const RM_RECURSIVE_OPTIONS = { recursive: true } as const;
const RM_RECURSIVE_FORCE_OPTIONS = { recursive: true, force: true } as const;
const ENSURE_FILE_OPEN_OPTIONS: OpenOptions = {
  write: true,
  createNew: true,
};
const FS_CONCURRENCY = 16;
const STREAM_READ_CHUNK_SIZE = 65536;
const APPEND_FILE_OPTIONS = { flag: "a" } as const;
const textEncoder = new TextEncoder();

/** Information about a file or directory. Shape matches `node:fs` `Stats`. */
export interface FileInfo {
  /** True if this is info about a regular file. */
  isFile(): boolean;
  /** True if this is info about a directory. */
  isDirectory(): boolean;
  /** True if this is info about a symbolic link. */
  isSymbolicLink(): boolean;
  /** Size of the file in bytes. */
  size: number;
  /** Last modified time. */
  mtime: Date;
  /** Last access time. */
  atime: Date;
  /** Creation time. */
  birthtime: Date;
  /** Numeric identifier of the device containing the file. */
  dev: number;
  /** File system specific inode number. */
  ino: number;
  /** File type and mode. */
  mode: number;
  /** Number of hard links. */
  nlink: number;
  /** User ID of the file's owner. */
  uid: number;
  /** Group ID of the file's owner. */
  gid: number;
}

/** A directory entry returned by readDir. Shape matches `node:fs` `Dirent`. */
export interface DirEntryInfo {
  /** Name of this entry (not the full path). */
  name: string;
  /** True if this entry is a regular file. */
  isFile(): boolean;
  /** True if this entry is a directory. */
  isDirectory(): boolean;
  /** True if this entry is a symbolic link. */
  isSymbolicLink(): boolean;
}

/** Options for `mkdir`. */
export interface MkdirOptions {
  /** Create parent directories as needed (like `mkdir -p`). */
  recursive?: boolean;
  /** Permission mode to apply to newly-created directories. */
  mode?: number;
}

/** Options for opening a file. */
export interface OpenOptions {
  /** Open for reading. */
  read?: boolean;
  /** Open for writing. */
  write?: boolean;
  /** Create the file if it doesn't exist. */
  create?: boolean;
  /** Create the file, failing if it already exists. */
  createNew?: boolean;
  /** Open in append mode. */
  append?: boolean;
  /** Truncate the file to zero length if it already exists. */
  truncate?: boolean;
  /** Permission mode to apply when creating a file. */
  mode?: number;
}

/** Options for writing to a file. */
export interface WriteFileOptions {
  /** Append to the file instead of overwriting. */
  append?: boolean;
  /** Create the file if it doesn't exist. */
  create?: boolean;
  /** Create the file, failing if it already exists. */
  createNew?: boolean;
  /** Permission mode to apply when creating a file. */
  mode?: number;
  /** Abort the write when the signal is triggered. */
  signal?: AbortSignal;
}

/** Options for removing a file or directory. */
export interface RemoveOptions {
  /** Recursively remove directory contents. */
  recursive?: boolean;
}

/** Options for reading a file. */
export interface ReadFileOptions {
  /** Abort the read when the signal is triggered. */
  signal?: AbortSignal;
}

/** Checks if an error is a "not found" error. */
export function isNotFoundError(err: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  return (err as any)?.code === "ENOENT";
}

/** Checks if an error indicates a missing entry or non-directory ancestor. */
export function isNotFoundOrNotDirError(err: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const code = (err as any)?.code;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Creates a "not found" error. */
export function createNotFoundError(message: string): Error {
  const err = new Error(message);
  // deno-lint-ignore no-explicit-any
  (err as any).code = "ENOENT";
  return err;
}

/** Returns true if running on Windows. */
export function isWindows(): boolean {
  return IS_WINDOWS;
}

/** Encodes a string as UTF-8 bytes. */
export function encodeUtf8(text: string): Uint8Array {
  return textEncoder.encode(text);
}

/** A file handle backed by a Node.js file descriptor. */
export class FsFile {
  /** @internal */
  _fd: number;
  #inFlightCount = 0;
  #onIdle: (() => void)[] | undefined;
  #closePromise: Promise<void> | undefined;
  #readable: ReadableStream<Uint8Array> | undefined;
  #writable: WritableStream<Uint8Array> | undefined;

  /** @internal */
  constructor(fd: number) {
    this._fd = fd;
  }

  /** Writes data to the file, resolving to the number of bytes written.
   *
   * Strings are encoded as UTF-8.
   */
  write(data: string | Uint8Array): Promise<number> {
    const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
    return new Promise<number>((resolve, reject) => {
      this.#beginOp();
      try {
        getNodeFs().write(
          this._fd,
          bytes,
          0,
          bytes.length,
          null,
          (err, written: number) => {
            this.#endOp();
            if (err) reject(err);
            else resolve(written);
          },
        );
      } catch (err) {
        this.#endOp();
        reject(err);
      }
    });
  }

  /** Synchronously writes data to the file, returning the number of bytes written.
   *
   * Strings are encoded as UTF-8.
   */
  writeSync(data: string | Uint8Array): number {
    const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
    return getNodeFs().writeSync(this._fd, bytes, 0, bytes.length);
  }

  /** Reads into `buf`, resolving to the number of bytes read (0 at EOF). */
  read(buf: Uint8Array): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      this.#beginOp();
      try {
        getNodeFs().read(
          this._fd,
          buf,
          0,
          buf.length,
          null,
          (err, bytesRead: number) => {
            this.#endOp();
            if (err) reject(err);
            else resolve(bytesRead);
          },
        );
      } catch (err) {
        this.#endOp();
        reject(err);
      }
    });
  }

  /** Synchronously reads into `buf`, returning the number of bytes read (0 at EOF). */
  readSync(buf: Uint8Array): number {
    return getNodeFs().readSync(this._fd, buf, 0, buf.length, null);
  }

  /** Closes the file handle. */
  close(): void {
    const fd = this._fd;
    if (fd < 0) return;
    this._fd = -1;
    getNodeFs().closeSync(fd);
  }

  /** A writable stream that writes to this file. */
  get writable(): WritableStream<Uint8Array> {
    return this.#writable ??= new WritableStream({
      write: (chunk) => {
        if (chunk.length === 0) return;
        const fs = getNodeFs();
        return new Promise<void>((resolve, reject) => {
          this.#beginOp();
          const finish = (err?: unknown) => {
            this.#endOp();
            if (err !== undefined) reject(err);
            else resolve();
          };
          const writeNext = (offset: number) => {
            try {
              fs.write(
                this._fd,
                chunk,
                offset,
                chunk.length - offset,
                null,
                (err, written: number) => {
                  if (err) {
                    finish(err);
                    return;
                  }
                  if (written === 0) {
                    finish(new Error("Write returned 0 bytes."));
                    return;
                  }
                  const nextOffset = offset + written;
                  if (nextOffset < chunk.length) {
                    writeNext(nextOffset);
                  } else {
                    finish();
                  }
                },
              );
            } catch (err) {
              finish(err);
            }
          };
          writeNext(0);
        });
      },
      close: () => this._closeAsync(),
      abort: async () => {
        try {
          await this._closeAsync();
        } catch {
          // ignore
        }
      },
    });
  }

  /** A readable stream that reads from this file. */
  get readable(): ReadableStream<Uint8Array> {
    if (this.#readable !== undefined) {
      return this.#readable;
    }
    let cancelled = false;
    return this.#readable = new ReadableStream({
      pull: async (controller) => {
        const fs = getNodeFs();
        const buf = new Uint8Array(STREAM_READ_CHUNK_SIZE);
        let bytesRead: number;
        try {
          bytesRead = await new Promise<number>((resolve, reject) => {
            this.#beginOp();
            try {
              fs.read(
                this._fd,
                buf,
                0,
                buf.length,
                null,
                (err, n: number) => {
                  this.#endOp();
                  if (err) reject(err);
                  else resolve(n);
                },
              );
            } catch (err) {
              this.#endOp();
              reject(err);
            }
          });
        } catch (err) {
          try {
            await this._closeAsync();
          } catch {
            // ignore
          }
          throw err;
        }
        if (cancelled) return;
        if (bytesRead === 0) {
          try {
            await this._closeAsync();
          } catch {
            // ignore
          }
          if (!cancelled) {
            controller.close();
          }
        } else {
          controller.enqueue(
            bytesRead === buf.length ? buf : buf.slice(0, bytesRead),
          );
        }
      },
      cancel: async () => {
        cancelled = true;
        try {
          await this._closeAsync();
        } catch {
          // ignore
        }
      },
    });
  }

  /** @internal */
  _closeAsync(): Promise<void> {
    if (this.#closePromise !== undefined) {
      return this.#closePromise;
    }
    if (this._fd < 0) {
      return Promise.resolve();
    }
    const promise = this.#performCloseAsync();
    this.#closePromise = promise;
    return promise;
  }

  async #performCloseAsync(): Promise<void> {
    try {
      while (this.#inFlightCount > 0) {
        await new Promise<void>((resolve) => {
          (this.#onIdle ??= []).push(resolve);
        });
      }
      const fd = this._fd;
      if (fd < 0) return;
      this._fd = -1;
      await new Promise<void>((resolve, reject) => {
        getNodeFs().close(fd, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    } finally {
      this.#closePromise = undefined;
    }
  }

  #beginOp(): void {
    this.#inFlightCount++;
  }

  #endOp(): void {
    if (--this.#inFlightCount === 0 && this.#onIdle !== undefined) {
      const callbacks = this.#onIdle;
      this.#onIdle = undefined;
      for (const cb of callbacks) {
        cb();
      }
    }
  }
}

export function stat(path: string): Promise<FileInfo> {
  try {
    return getNodeFsPromises().stat(path);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function statSync(path: string): FileInfo {
  return getNodeFs().statSync(path);
}

export function statSyncOrUndefined(path: string): FileInfo | undefined {
  try {
    return getNodeFs().statSync(path, NO_THROW_STAT_OPTIONS);
  } catch (err) {
    if (isNotFoundOrNotDirError(err)) {
      return undefined;
    }
    throw err;
  }
}

export function lstat(path: string): Promise<FileInfo> {
  try {
    return getNodeFsPromises().lstat(path);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function lstatSync(path: string): FileInfo {
  return getNodeFs().lstatSync(path);
}

export function lstatSyncOrUndefined(path: string): FileInfo | undefined {
  try {
    return getNodeFs().lstatSync(path, NO_THROW_STAT_OPTIONS);
  } catch (err) {
    if (isNotFoundOrNotDirError(err)) {
      return undefined;
    }
    throw err;
  }
}

export function realPath(path: string): Promise<string> {
  try {
    return getNodeFsPromises().realpath(path);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function realPathSync(path: string): string {
  return getNodeFs().realpathSync(path);
}

export async function mkdirFn(
  path: string,
  options?: MkdirOptions,
): Promise<void> {
  await getNodeFsPromises().mkdir(path, options);
}

export function mkdirSyncFn(path: string, options?: MkdirOptions): void {
  getNodeFs().mkdirSync(path, options);
}

export function linkFn(oldPath: string, newPath: string): Promise<void> {
  try {
    return getNodeFsPromises().link(oldPath, newPath);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function linkSyncFn(oldPath: string, newPath: string): void {
  getNodeFs().linkSync(oldPath, newPath);
}

export function symlinkFn(
  target: string,
  path: string,
  type?: { type: "file" | "dir" | "junction" },
): Promise<void> {
  try {
    return getNodeFsPromises().symlink(target, path, type?.type);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function symlinkSyncFn(
  target: string,
  path: string,
  type?: { type: "file" | "dir" | "junction" },
): void {
  getNodeFs().symlinkSync(target, path, type?.type);
}

export function readDirEntries(path: string): Promise<DirEntryInfo[]> {
  try {
    return getNodeFsPromises().readdir(path, WITH_FILE_TYPES_OPTIONS);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function readDirEntriesSync(path: string): DirEntryInfo[] {
  return getNodeFs().readdirSync(path, WITH_FILE_TYPES_OPTIONS);
}

export function readDirNames(path: string): Promise<string[]> {
  try {
    return getNodeFsPromises().readdir(path);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function readDirNamesSync(path: string): string[] {
  return getNodeFs().readdirSync(path);
}

export async function readFile(
  path: string,
  options?: ReadFileOptions,
): Promise<Uint8Array> {
  const signal = options?.signal;
  return toUint8Array(
    await getNodeFsPromises().readFile(
      path,
      signal !== undefined ? { signal } : undefined,
    ),
  );
}

export function readFileSync(path: string): Uint8Array {
  return toUint8Array(getNodeFs().readFileSync(path));
}

export function readTextFile(
  path: string,
  options?: ReadFileOptions,
): Promise<string> {
  try {
    const signal = options?.signal;
    return getNodeFsPromises().readFile(
      path,
      signal !== undefined ? { encoding: "utf8", signal } : "utf8",
    );
  } catch (err) {
    return Promise.reject(err);
  }
}

export function readTextFileSync(path: string): string {
  return getNodeFs().readFileSync(path, "utf8");
}

export function chmod(path: string, mode: number): Promise<void> {
  try {
    return getNodeFsPromises().chmod(path, mode);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function chmodSync(path: string, mode: number): void {
  getNodeFs().chmodSync(path, mode);
}

export function chown(
  path: string,
  uid: number | null,
  gid: number | null,
): Promise<void> {
  try {
    return getNodeFsPromises().chown(path, uid ?? -1, gid ?? -1);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function chownSync(
  path: string,
  uid: number | null,
  gid: number | null,
): void {
  getNodeFs().chownSync(path, uid ?? -1, gid ?? -1);
}

export function writeFile(
  path: string,
  data: string | Uint8Array,
  options?: WriteFileOptions,
): Promise<void> {
  try {
    const signal = options?.signal;
    signal?.throwIfAborted();
    if (options === undefined) {
      return getNodeFsPromises().writeFile(path, data);
    }
    const mode = options.mode;
    if (
      options.append === true &&
      options.create === undefined &&
      options.createNew === undefined &&
      mode === undefined &&
      signal === undefined
    ) {
      return getNodeFsPromises().writeFile(path, data, APPEND_FILE_OPTIONS);
    }
    if (
      IS_WINDOWS &&
      options.create === false &&
      options.createNew !== true &&
      options.append !== true
    ) {
      return writeExistingFileTruncated(path, data, signal);
    }
    const flag = writeOptionsToFlags(options);
    const opts: {
      flag: number | string;
      mode?: number;
      signal?: AbortSignal;
    } = { flag };
    if (mode !== undefined) opts.mode = mode;
    if (signal !== undefined) opts.signal = signal;
    return getNodeFsPromises().writeFile(path, data, opts);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function writeFileSync(
  path: string,
  data: string | Uint8Array,
  options?: WriteFileOptions,
): void {
  options?.signal?.throwIfAborted();
  if (options === undefined) {
    getNodeFs().writeFileSync(path, data);
    return;
  }
  const mode = options.mode;
  if (
    options.append === true &&
    options.create === undefined &&
    options.createNew === undefined &&
    mode === undefined
  ) {
    getNodeFs().writeFileSync(path, data, APPEND_FILE_OPTIONS);
    return;
  }
  if (
    IS_WINDOWS &&
    options.create === false &&
    options.createNew !== true &&
    options.append !== true
  ) {
    writeExistingFileTruncatedSync(path, data);
    return;
  }
  const flag = writeOptionsToFlags(options) as string;
  getNodeFs().writeFileSync(
    path,
    data,
    mode !== undefined ? { flag, mode } : { flag },
  );
}

export function openFd(
  path: string,
  options?: OpenOptions,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let truncateAfterOpen: boolean;
    let flags: number;
    let fs: typeof import("node:fs");
    try {
      truncateAfterOpen = needsWinTruncate(options);
      fs = getNodeFs();
      flags = openOptionsToFlags(options, !truncateAfterOpen);
    } catch (err) {
      reject(err);
      return;
    }
    const closeAndReject = (fd: number, err: unknown) => {
      try {
        fs.close(fd, () => reject(err));
      } catch {
        reject(err);
      }
    };
    fs.open(
      path,
      flags,
      options?.mode,
      (err, fd) => {
        if (err) {
          reject(err);
          return;
        }
        if (!truncateAfterOpen) {
          resolve(fd);
          return;
        }
        try {
          fs.ftruncate(fd, 0, (truncErr) => {
            if (truncErr) {
              closeAndReject(fd, truncErr);
            } else {
              resolve(fd);
            }
          });
        } catch (truncErr) {
          closeAndReject(fd, truncErr);
        }
      },
    );
  });
}

export function openFdSync(path: string, options?: OpenOptions): number {
  const truncateAfterOpen = needsWinTruncate(options);
  const fs = getNodeFs();
  const fd = fs.openSync(
    path,
    openOptionsToFlags(options, !truncateAfterOpen),
    options?.mode,
  );
  if (truncateAfterOpen) {
    try {
      fs.ftruncateSync(fd, 0);
    } catch (err) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
      throw err;
    }
  }
  return fd;
}

export function openFile(
  path: string,
  options?: OpenOptions,
): Promise<FsFile> {
  return openFd(path, options).then((fd) => new FsFile(fd));
}

export function openFileSync(path: string, options?: OpenOptions): FsFile {
  return new FsFile(openFdSync(path, options));
}

export function closeFileAsync(file: FsFile): Promise<void> {
  return file._closeAsync();
}

export function createFile(path: string): Promise<FsFile> {
  return openFile(path, {
    write: true,
    create: true,
    truncate: true,
    read: true,
  });
}

export function createFileSync(path: string): FsFile {
  return openFileSync(path, {
    write: true,
    create: true,
    truncate: true,
    read: true,
  });
}

export async function remove(
  path: string,
  options?: RemoveOptions,
): Promise<void> {
  if (endsWithDotSegment(path)) {
    throw createInvalidArgError(`EINVAL: invalid argument, remove '${path}'`);
  }
  const target = resolvePathPreservingTrailingSep(path);
  const fsp = getNodeFsPromises();
  if (endsWithPlatformSep(target)) {
    const stripped = stripTrailingPlatformSeps(target);
    if (stripped !== undefined) {
      // inspect the entry itself so trailing separators cannot delete files or traverse symlinks
      const info = await lstatOrUndefined(stripped);
      if (info != null && !info.isDirectory()) {
        throw createNotDirError(`ENOTDIR: not a directory, remove '${path}'`);
      }
      if (!options?.recursive) {
        await fsp.rmdir(target);
        return;
      }
    }
  }
  if (options?.recursive) {
    await fsp.rm(target, RM_RECURSIVE_OPTIONS);
    return;
  }
  // without `recursive`, remove files and empty directories only
  try {
    await fsp.unlink(target);
  } catch (err) {
    // deno-lint-ignore no-explicit-any
    const code = (err as any)?.code;
    if (code === "EISDIR") {
      await fsp.rmdir(target);
      return;
    }
    if (code === "EPERM") {
      // macOS and Windows return EPERM when unlinking directories (and Windows directory symlinks/junctions)
      const info = await lstatOrUndefined(target);
      if (info?.isDirectory()) {
        await fsp.rmdir(target);
        return;
      }
      if (IS_WINDOWS && info?.isSymbolicLink()) {
        try {
          await fsp.rmdir(target);
          return;
        } catch {
          throw err;
        }
      }
    }
    throw err;
  }
}

export function removeSync(path: string, options?: RemoveOptions): void {
  if (endsWithDotSegment(path)) {
    throw createInvalidArgError(`EINVAL: invalid argument, remove '${path}'`);
  }
  const fs = getNodeFs();
  if (endsWithPlatformSep(path)) {
    const stripped = stripTrailingPlatformSeps(path);
    if (stripped !== undefined) {
      // inspect the entry itself so trailing separators cannot delete files or traverse symlinks
      const info = lstatSyncOrUndefined(stripped);
      if (info != null && !info.isDirectory()) {
        throw createNotDirError(`ENOTDIR: not a directory, remove '${path}'`);
      }
      if (!options?.recursive) {
        fs.rmdirSync(path);
        return;
      }
    }
  }
  if (options?.recursive) {
    fs.rmSync(path, RM_RECURSIVE_OPTIONS);
    return;
  }
  try {
    fs.unlinkSync(path);
  } catch (err) {
    // deno-lint-ignore no-explicit-any
    const code = (err as any)?.code;
    if (code === "EISDIR") {
      fs.rmdirSync(path);
      return;
    }
    if (code === "EPERM") {
      const info = lstatSyncOrUndefined(path);
      if (info?.isDirectory()) {
        fs.rmdirSync(path);
        return;
      }
      if (IS_WINDOWS && info?.isSymbolicLink()) {
        try {
          fs.rmdirSync(path);
          return;
        } catch {
          throw err;
        }
      }
    }
    throw err;
  }
}

export async function ensureRemove(
  path: string,
  options?: RemoveOptions,
): Promise<void> {
  if (options?.recursive) {
    if (endsWithDotSegment(path)) {
      throw createInvalidArgError(`EINVAL: invalid argument, remove '${path}'`);
    }
    const target = resolvePathPreservingTrailingSep(path);
    if (endsWithPlatformSep(target)) {
      const stripped = stripTrailingPlatformSeps(target);
      if (stripped !== undefined) {
        const info = await lstatOrUndefined(stripped);
        if (info == null || !info.isDirectory()) return;
      }
    }
    try {
      await getNodeFsPromises().rm(target, RM_RECURSIVE_FORCE_OPTIONS);
    } catch (err) {
      if (!isNotFoundOrNotDirError(err)) throw err;
    }
    return;
  }
  try {
    await remove(path);
  } catch (err) {
    if (!isNotFoundOrNotDirError(err)) throw err;
  }
}

export function ensureRemoveSync(
  path: string,
  options?: RemoveOptions,
): void {
  if (options?.recursive) {
    if (endsWithDotSegment(path)) {
      throw createInvalidArgError(`EINVAL: invalid argument, remove '${path}'`);
    }
    if (endsWithPlatformSep(path)) {
      const stripped = stripTrailingPlatformSeps(path);
      if (stripped !== undefined) {
        const info = lstatSyncOrUndefined(stripped);
        if (info == null || !info.isDirectory()) return;
      }
    }
    try {
      getNodeFs().rmSync(path, RM_RECURSIVE_FORCE_OPTIONS);
    } catch (err) {
      if (!isNotFoundOrNotDirError(err)) throw err;
    }
    return;
  }
  try {
    removeSync(path);
  } catch (err) {
    if (!isNotFoundOrNotDirError(err)) throw err;
  }
}

export function copyFileFn(src: string, dest: string): Promise<void> {
  try {
    return getNodeFsPromises().copyFile(src, dest);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function copyFileSyncFn(src: string, dest: string): void {
  getNodeFs().copyFileSync(src, dest);
}

export function renameFn(
  oldPath: string,
  newPath: string,
): Promise<void> {
  try {
    return getNodeFsPromises().rename(oldPath, newPath);
  } catch (err) {
    return Promise.reject(err);
  }
}

export function renameSyncFn(oldPath: string, newPath: string): void {
  getNodeFs().renameSync(oldPath, newPath);
}

export async function ensureDir(path: string): Promise<void> {
  await mkdirFn(path, { recursive: true });
}

export function ensureDirSync(path: string): void {
  mkdirSyncFn(path, { recursive: true });
}

export async function ensureFile(path: string): Promise<void> {
  if (endsWithPlatformSep(path) || endsWithDotSegment(path)) {
    const info = await statOrUndefined(path);
    if (info?.isDirectory()) {
      throw new Error(`Path '${path}' already exists and is not a file.`);
    }
    throw createNotDirError(`ENOTDIR: not a directory, open '${path}'`);
  }
  const target = resolvePathPreservingTrailingSep(path);
  if (await verifyExistingFile(target, path)) return;
  try {
    await createExclusiveFile(target, path);
  } catch (err) {
    if (target.length === 0 || !isNotFoundError(err)) throw err;
    await mkdirFn(dirname(target), { recursive: true });
    await createExclusiveFile(target, path);
  }
}

export function ensureFileSync(path: string): void {
  if (endsWithPlatformSep(path) || endsWithDotSegment(path)) {
    const info = statSyncOrUndefined(path);
    if (info?.isDirectory()) {
      throw new Error(`Path '${path}' already exists and is not a file.`);
    }
    throw createNotDirError(`ENOTDIR: not a directory, open '${path}'`);
  }
  if (verifyExistingFileSync(path)) return;
  try {
    createExclusiveFileSync(path);
  } catch (err) {
    if (path.length === 0 || !isNotFoundError(err)) throw err;
    mkdirSyncFn(dirname(path), { recursive: true });
    createExclusiveFileSync(path);
  }
}

export async function emptyDir(path: string): Promise<void> {
  const target = path.length === 0 ? path : resolve(path);
  let names: string[];
  try {
    names = await readDirNames(target);
  } catch (err) {
    if (target.length === 0 || !isNotFoundError(err)) throw err;
    await mkdirFn(target, { recursive: true });
    return;
  }
  if (names.length === 0) return;
  const prefix = resolvedDirPrefix(target);
  const fsp = getNodeFsPromises();
  await mapConcurrent(
    names,
    FS_CONCURRENCY,
    (name) => fsp.rm(prefix + name, RM_RECURSIVE_FORCE_OPTIONS),
  );
}

export function emptyDirSync(path: string): void {
  const target = path.length === 0 ? path : resolve(path);
  let names: string[];
  try {
    names = readDirNamesSync(target);
  } catch (err) {
    if (target.length === 0 || !isNotFoundError(err)) throw err;
    mkdirSyncFn(target, { recursive: true });
    return;
  }
  if (names.length === 0) return;
  const fs = getNodeFs();
  const prefix = resolvedDirPrefix(target);
  for (let i = 0; i < names.length; i++) {
    fs.rmSync(prefix + names[i], RM_RECURSIVE_FORCE_OPTIONS);
  }
}

export async function copy(
  src: string,
  dest: string,
  options?: { overwrite?: boolean },
): Promise<void> {
  const overwrite = options?.overwrite ?? false;
  const srcTarget = resolvePathPreservingTrailingSep(src);
  let destTarget = resolvePathPreservingTrailingSep(dest);
  const srcInfo = await stat(srcTarget);
  if (destTarget.length === 0) {
    throw createNotFoundError(
      `ENOENT: no such file or directory, copy '${src}' -> ''`,
    );
  }
  let destInfo: FileInfo | undefined;
  if (endsWithPlatformSep(destTarget)) {
    const stripped = stripTrailingPlatformSeps(destTarget);
    if (!srcInfo.isDirectory()) {
      const info = await lstatOrUndefined(stripped ?? destTarget);
      if (info?.isDirectory()) {
        if (!overwrite) {
          throw new Error(`'${dest}' already exists.`);
        }
        throw new Error(
          `Cannot overwrite directory '${dest}' with file '${src}'.`,
        );
      }
      throw createNotDirError(
        `ENOTDIR: not a directory, copy '${src}' -> '${dest}'`,
      );
    }
    if (stripped !== undefined) {
      const strippedInfo = await lstatOrUndefined(stripped);
      if (strippedInfo != null) {
        if (!strippedInfo.isDirectory() && !strippedInfo.isSymbolicLink()) {
          throw createNotDirError(
            `ENOTDIR: not a directory, copy '${src}' -> '${dest}'`,
          );
        }
        if (strippedInfo.isSymbolicLink()) {
          destTarget = stripped;
        }
        destInfo = strippedInfo;
      }
    } else {
      destInfo = await lstatOrUndefined(destTarget);
    }
  } else {
    destInfo = await lstatOrUndefined(destTarget);
  }

  if (!srcInfo.isDirectory()) {
    await copySingleFile(
      src,
      dest,
      srcTarget,
      destTarget,
      srcInfo,
      destInfo,
      overwrite,
    );
    return;
  }

  const srcReal = await canonicalPath(srcTarget);
  await validateDirCopyTarget(
    src,
    dest,
    srcTarget,
    srcReal,
    srcInfo,
    destTarget,
    destInfo,
  );
  const limiter = new ConcurrencyLimiter(FS_CONCURRENCY);
  const state: CopyState = {
    overwrite,
    limiter,
    realPathCache: new Map([[srcTarget, Promise.resolve(srcReal)]]),
    statCache: new Map([[srcTarget, Promise.resolve(srcInfo)]]),
    destRootReal: undefined,
    destRootInfo: undefined,
    hasError: false,
    firstError: undefined,
  };
  await copyDirRoot(srcTarget, destTarget, dest, destInfo, state);
  if (state.hasError) {
    throw state.firstError;
  }
}

export function copySync(
  src: string,
  dest: string,
  options?: { overwrite?: boolean },
): void {
  const overwrite = options?.overwrite ?? false;
  const srcTarget = resolvePathPreservingTrailingSep(src);
  let destTarget = resolvePathPreservingTrailingSep(dest);
  const srcInfo = statSync(srcTarget);
  if (destTarget.length === 0) {
    throw createNotFoundError(
      `ENOENT: no such file or directory, copy '${src}' -> ''`,
    );
  }
  let destInfo: FileInfo | undefined;
  if (endsWithPlatformSep(destTarget)) {
    const stripped = stripTrailingPlatformSeps(destTarget);
    if (!srcInfo.isDirectory()) {
      const info = lstatSyncOrUndefined(stripped ?? destTarget);
      if (info?.isDirectory()) {
        if (!overwrite) {
          throw new Error(`'${dest}' already exists.`);
        }
        throw new Error(
          `Cannot overwrite directory '${dest}' with file '${src}'.`,
        );
      }
      throw createNotDirError(
        `ENOTDIR: not a directory, copy '${src}' -> '${dest}'`,
      );
    }
    if (stripped !== undefined) {
      const strippedInfo = lstatSyncOrUndefined(stripped);
      if (strippedInfo != null) {
        if (!strippedInfo.isDirectory() && !strippedInfo.isSymbolicLink()) {
          throw createNotDirError(
            `ENOTDIR: not a directory, copy '${src}' -> '${dest}'`,
          );
        }
        if (strippedInfo.isSymbolicLink()) {
          destTarget = stripped;
        }
        destInfo = strippedInfo;
      }
    } else {
      destInfo = lstatSyncOrUndefined(destTarget);
    }
  } else {
    destInfo = lstatSyncOrUndefined(destTarget);
  }

  if (!srcInfo.isDirectory()) {
    copySingleFileSync(
      src,
      dest,
      srcTarget,
      destTarget,
      srcInfo,
      destInfo,
      overwrite,
    );
    return;
  }

  const srcReal = canonicalPathSync(srcTarget);
  validateDirCopyTargetSync(
    src,
    dest,
    srcTarget,
    srcReal,
    srcInfo,
    destTarget,
    destInfo,
  );
  const realPathCache = new Map<string, string>([[srcTarget, srcReal]]);
  const statCache = new Map<string, FileInfo | undefined>([
    [srcTarget, srcInfo],
  ]);
  copyDirRootSync(
    srcTarget,
    destTarget,
    dest,
    destInfo,
    overwrite,
    realPathCache,
    statCache,
  );
}

interface CopyState {
  readonly overwrite: boolean;
  readonly limiter: ConcurrencyLimiter;
  readonly realPathCache: Map<string, Promise<string>>;
  readonly statCache: Map<string, Promise<FileInfo | undefined>>;
  destRootReal: string | undefined;
  destRootInfo: FileInfo | undefined;
  hasError: boolean;
  firstError: unknown;
}

interface CopySyncContext {
  readonly overwrite: boolean;
  readonly destRootReal: string;
  readonly destRootInfo: FileInfo;
  readonly realPathCache: Map<string, string>;
  readonly statCache: Map<string, FileInfo | undefined>;
}

interface EffectiveDest {
  readonly effectivePath: string;
  readonly collapsedPath: string;
}

class ConcurrencyLimiter {
  #active = 0;
  readonly #limit: number;
  readonly #queue: (() => void)[] = [];

  constructor(limit: number) {
    this.#limit = Math.max(1, limit);
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.#active >= this.#limit) {
      await new Promise<void>((resolve) => {
        this.#queue.push(resolve);
      });
    } else {
      this.#active++;
    }
    try {
      return await fn();
    } finally {
      // hand off the active slot directly so waiters cannot be bypassed
      const next = this.#queue.shift();
      if (next !== undefined) next();
      else this.#active--;
    }
  }
}

async function copySingleFile(
  displaySrc: string,
  displayDest: string,
  srcTarget: string,
  destTarget: string,
  srcInfo: FileInfo,
  destInfo: FileInfo | undefined,
  overwrite: boolean,
): Promise<void> {
  let copySrc = srcTarget;
  if (destInfo != null) {
    if (destInfo.isSymbolicLink()) {
      await assertNotSameEntry(displaySrc, srcTarget, destTarget, destInfo);
      if (!overwrite) {
        throw new Error(`'${displayDest}' already exists.`);
      }
      // resolve before unlinking dest so src accessed through destLink stays reachable
      copySrc = await canonicalPath(srcTarget);
      // replace the symlink itself rather than overwriting its target
      await remove(destTarget);
    } else {
      if (isSameFile(srcInfo, destInfo)) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
      if (
        srcInfo.ino === 0 &&
        pathsEqual(
          await canonicalPath(srcTarget),
          await canonicalPath(destTarget),
        )
      ) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
      if (!overwrite) {
        throw new Error(`'${displayDest}' already exists.`);
      }
      if (destInfo.isDirectory()) {
        throw new Error(
          `Cannot overwrite directory '${displayDest}' with file '${displaySrc}'.`,
        );
      }
    }
  }
  await copyFileAtomic(copySrc, destTarget, displayDest, overwrite);
}

function copySingleFileSync(
  displaySrc: string,
  displayDest: string,
  srcTarget: string,
  destTarget: string,
  srcInfo: FileInfo,
  destInfo: FileInfo | undefined,
  overwrite: boolean,
): void {
  let copySrc = srcTarget;
  if (destInfo != null) {
    if (destInfo.isSymbolicLink()) {
      assertNotSameEntrySync(displaySrc, srcTarget, destTarget, destInfo);
      if (!overwrite) {
        throw new Error(`'${displayDest}' already exists.`);
      }
      // resolve before unlinking dest so src accessed through destLink stays reachable
      copySrc = canonicalPathSync(srcTarget);
      // replace the symlink itself rather than overwriting its target
      removeSync(destTarget);
    } else {
      if (isSameFile(srcInfo, destInfo)) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
      if (
        srcInfo.ino === 0 &&
        pathsEqual(canonicalPathSync(srcTarget), canonicalPathSync(destTarget))
      ) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
      if (!overwrite) {
        throw new Error(`'${displayDest}' already exists.`);
      }
      if (destInfo.isDirectory()) {
        throw new Error(
          `Cannot overwrite directory '${displayDest}' with file '${displaySrc}'.`,
        );
      }
    }
  }
  copyFileAtomicSync(copySrc, destTarget, displayDest, overwrite);
}

async function validateDirCopyTarget(
  displaySrc: string,
  displayDest: string,
  srcTarget: string,
  srcReal: string,
  srcInfo: FileInfo,
  destTarget: string,
  destInfo: FileInfo | undefined,
): Promise<void> {
  if (destInfo != null) {
    if (destInfo.isSymbolicLink()) {
      await assertNotSameEntry(displaySrc, srcTarget, destTarget, destInfo);
      if (
        srcInfo.ino !== 0 &&
        isSameFileOrUndefined(srcInfo, await statTargetOrUndefined(destTarget))
      ) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
      const destReal = await canonicalPathOrUndefined(destTarget);
      if (destReal !== undefined) {
        if (await isSamePathWithIno(destReal, srcReal, srcInfo)) {
          throw new Error(`Cannot copy '${displaySrc}' to itself.`);
        }
        if (await isSubpathWithIno(destReal, srcReal, srcInfo)) {
          throw new Error(
            `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
          );
        }
      }
      const parentReal = await canonicalPath(dirname(destTarget));
      if (
        (await isSamePathWithIno(parentReal, srcReal, srcInfo)) ||
        (await isSubpathWithIno(parentReal, srcReal, srcInfo))
      ) {
        throw new Error(
          `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
        );
      }
      return;
    }
    if (isSameFile(srcInfo, destInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    const destReal = await canonicalPath(destTarget);
    if (await isSamePathWithIno(destReal, srcReal, srcInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    if (await isSubpathWithIno(destReal, srcReal, srcInfo)) {
      throw new Error(
        `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
      );
    }
    return;
  }
  const effective = await resolveEffectiveDest(destTarget);
  if (effective !== undefined) {
    const { effectivePath, collapsedPath } = effective;
    if (await isSamePathWithIno(effectivePath, srcReal, srcInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    if (await isSubpathWithIno(effectivePath, srcReal, srcInfo)) {
      throw new Error(
        `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
      );
    }
    if (collapsedPath !== effectivePath) {
      const collapsedParent = dirname(collapsedPath);
      if (collapsedParent !== collapsedPath) {
        const collapsedParentReal =
          (await canonicalPathOrUndefined(collapsedParent)) ?? collapsedParent;
        if (
          (await isSamePathWithIno(collapsedParentReal, srcReal, srcInfo)) ||
          (await isSubpathWithIno(collapsedParentReal, srcReal, srcInfo))
        ) {
          throw new Error(
            `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
          );
        }
      }
    }
  }
}

function validateDirCopyTargetSync(
  displaySrc: string,
  displayDest: string,
  srcTarget: string,
  srcReal: string,
  srcInfo: FileInfo,
  destTarget: string,
  destInfo: FileInfo | undefined,
): void {
  if (destInfo != null) {
    if (destInfo.isSymbolicLink()) {
      assertNotSameEntrySync(displaySrc, srcTarget, destTarget, destInfo);
      if (
        srcInfo.ino !== 0 &&
        isSameFileOrUndefined(srcInfo, statTargetSyncOrUndefined(destTarget))
      ) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
      const destReal = canonicalPathSyncOrUndefined(destTarget);
      if (destReal !== undefined) {
        if (isSamePathWithInoSync(destReal, srcReal, srcInfo)) {
          throw new Error(`Cannot copy '${displaySrc}' to itself.`);
        }
        if (isSubpathWithInoSync(destReal, srcReal, srcInfo)) {
          throw new Error(
            `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
          );
        }
      }
      const parentReal = canonicalPathSync(dirname(destTarget));
      if (
        isSamePathWithInoSync(parentReal, srcReal, srcInfo) ||
        isSubpathWithInoSync(parentReal, srcReal, srcInfo)
      ) {
        throw new Error(
          `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
        );
      }
      return;
    }
    if (isSameFile(srcInfo, destInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    const destReal = canonicalPathSync(destTarget);
    if (isSamePathWithInoSync(destReal, srcReal, srcInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    if (isSubpathWithInoSync(destReal, srcReal, srcInfo)) {
      throw new Error(
        `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
      );
    }
    return;
  }
  const effective = resolveEffectiveDestSync(destTarget);
  if (effective !== undefined) {
    const { effectivePath, collapsedPath } = effective;
    if (isSamePathWithInoSync(effectivePath, srcReal, srcInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    if (isSubpathWithInoSync(effectivePath, srcReal, srcInfo)) {
      throw new Error(
        `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
      );
    }
    if (collapsedPath !== effectivePath) {
      const collapsedParent = dirname(collapsedPath);
      if (collapsedParent !== collapsedPath) {
        const collapsedParentReal =
          canonicalPathSyncOrUndefined(collapsedParent) ?? collapsedParent;
        if (
          isSamePathWithInoSync(collapsedParentReal, srcReal, srcInfo) ||
          isSubpathWithInoSync(collapsedParentReal, srcReal, srcInfo)
        ) {
          throw new Error(
            `Cannot copy directory '${displaySrc}' into a subdirectory of itself '${displayDest}'.`,
          );
        }
      }
    }
  }
}

async function copyDirRoot(
  src: string,
  dest: string,
  displayDest: string,
  destInfo: FileInfo | undefined,
  state: CopyState,
): Promise<void> {
  if (destInfo != null && !state.overwrite) {
    throw new Error(`'${displayDest}' already exists.`);
  }
  let createdNewDir = false;
  if (destInfo != null && !destInfo.isDirectory()) {
    await remove(dest);
    destInfo = undefined;
  }
  if (destInfo == null) {
    await mkdirFn(dest, { recursive: true });
    createdNewDir = true;
  }
  const [destRootReal, destRootInfo] = await Promise.all([
    canonicalPath(dest),
    stat(dest),
  ]);
  state.destRootReal = destRootReal;
  state.destRootInfo = destRootInfo;
  await copyDirChildren(src, dest, createdNewDir, [src], state);
}

function copyDirRootSync(
  src: string,
  dest: string,
  displayDest: string,
  destInfo: FileInfo | undefined,
  overwrite: boolean,
  realPathCache: Map<string, string>,
  statCache: Map<string, FileInfo | undefined>,
): void {
  if (destInfo != null && !overwrite) {
    throw new Error(`'${displayDest}' already exists.`);
  }
  let createdNewDir = false;
  if (destInfo != null && !destInfo.isDirectory()) {
    removeSync(dest);
    destInfo = undefined;
  }
  if (destInfo == null) {
    mkdirSyncFn(dest, { recursive: true });
    createdNewDir = true;
  }
  const ctx: CopySyncContext = {
    overwrite,
    destRootReal: canonicalPathSync(dest),
    destRootInfo: statSync(dest),
    realPathCache,
    statCache,
  };
  copyDirChildrenSync(src, dest, createdNewDir, [src], ctx);
}

async function copyDirChildren(
  src: string,
  dest: string,
  destIsNew: boolean,
  ancestors: readonly string[],
  state: CopyState,
): Promise<void> {
  const entries = await state.limiter.run(() =>
    state.hasError ? Promise.resolve(undefined) : readDirEntries(src)
  );
  if (entries === undefined || entries.length === 0 || state.hasError) return;
  const srcPrefix = resolvedDirPrefix(src);
  const destPrefix = resolvedDirPrefix(dest);
  const tasks: Promise<void>[] = new Array(entries.length);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    tasks[i] = copyDirChild(
      entry,
      srcPrefix + entry.name,
      destPrefix + entry.name,
      destIsNew,
      ancestors,
      state,
    );
  }
  await Promise.all(tasks);
}

async function copyEntry(
  src: string,
  dest: string,
  isDir: boolean,
  knownSrcInfo: FileInfo | undefined,
  destIsNew: boolean,
  ancestors: readonly string[],
  state: CopyState,
): Promise<void> {
  if (state.hasError) return;
  let destInfo = destIsNew
    ? undefined
    : await state.limiter.run(() =>
      state.hasError ? Promise.resolve(undefined) : lstatOrUndefined(dest)
    );
  if (state.hasError) return;
  if (destInfo != null && !state.overwrite) {
    throw new Error(`'${dest}' already exists.`);
  }

  if (isDir) {
    let copySrc = src;
    let createdNewDir = destIsNew;
    if (destInfo != null && !destInfo.isDirectory()) {
      if (destInfo.isSymbolicLink() && knownSrcInfo !== undefined) {
        copySrc = await getCachedRealPath(src, state);
        if (state.hasError) return;
      }
      await state.limiter.run(() =>
        state.hasError ? Promise.resolve() : remove(dest)
      );
      if (state.hasError) return;
      destInfo = undefined;
    }
    if (destInfo == null) {
      await state.limiter.run(() =>
        state.hasError ? Promise.resolve() : mkdirFn(dest, { recursive: true })
      );
      if (state.hasError) return;
      createdNewDir = true;
    }
    await copyDirChildren(copySrc, dest, createdNewDir, ancestors, state);
  } else {
    let copySrc = src;
    if (destInfo != null) {
      if (destInfo.isDirectory()) {
        throw new Error(
          `Cannot overwrite directory '${dest}' with file '${src}'.`,
        );
      }
      if (destInfo.isSymbolicLink()) {
        if (knownSrcInfo !== undefined) {
          copySrc = await getCachedRealPath(src, state);
          if (state.hasError) return;
        }
        await state.limiter.run(() =>
          state.hasError ? Promise.resolve() : remove(dest)
        );
        if (state.hasError) return;
      } else {
        const srcInfo = knownSrcInfo ??
          await state.limiter.run(() =>
            state.hasError ? Promise.resolve(undefined) : stat(src)
          );
        if (srcInfo === undefined || state.hasError) return;
        if (isSameFile(srcInfo, destInfo)) {
          throw new Error(`Cannot copy '${src}' to itself.`);
        }
        if (srcInfo.ino === 0) {
          const [srcReal, destReal] = await Promise.all([
            getCachedRealPath(src, state),
            getCachedRealPath(dest, state),
          ]);
          if (state.hasError) return;
          if (pathsEqual(srcReal, destReal)) {
            throw new Error(`Cannot copy '${src}' to itself.`);
          }
        }
      }
    }
    await state.limiter.run(() =>
      state.hasError
        ? Promise.resolve()
        : copyFileAtomic(copySrc, dest, dest, state.overwrite)
    );
  }
}

async function copyDirChild(
  entry: DirEntryInfo,
  srcChild: string,
  destChild: string,
  destIsNew: boolean,
  ancestors: readonly string[],
  state: CopyState,
): Promise<void> {
  if (state.hasError) return;
  try {
    let isDir: boolean;
    let knownSrcInfo: FileInfo | undefined;
    let nextAncestors = ancestors;
    if (entry.isFile()) {
      isDir = false;
    } else if (entry.isDirectory()) {
      isDir = true;
      nextAncestors = [...ancestors, srcChild];
    } else {
      const childInfo = await state.limiter.run(() =>
        state.hasError ? Promise.resolve(undefined) : stat(srcChild)
      );
      if (childInfo === undefined || state.hasError) return;
      state.statCache.set(srcChild, Promise.resolve(childInfo));
      knownSrcInfo = childInfo;
      isDir = childInfo.isDirectory();
      if (isDir) {
        await assertNoSymlinkCycle(srcChild, childInfo, ancestors, state);
        if (state.hasError) return;
        nextAncestors = [...ancestors, srcChild];
      }
    }
    await copyEntry(
      srcChild,
      destChild,
      isDir,
      knownSrcInfo,
      destIsNew,
      nextAncestors,
      state,
    );
  } catch (err) {
    if (!state.hasError) {
      state.hasError = true;
      state.firstError = err;
    }
  }
}

function copyDirChildrenSync(
  src: string,
  dest: string,
  destIsNew: boolean,
  ancestors: readonly string[],
  ctx: CopySyncContext,
): void {
  const entries = readDirEntriesSync(src);
  const srcPrefix = resolvedDirPrefix(src);
  const destPrefix = resolvedDirPrefix(dest);
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const srcChild = srcPrefix + entry.name;
    const destChild = destPrefix + entry.name;
    let childIsDir: boolean;
    let knownSrcInfo: FileInfo | undefined;
    let nextAncestors = ancestors;
    if (entry.isFile()) {
      childIsDir = false;
    } else if (entry.isDirectory()) {
      childIsDir = true;
      nextAncestors = [...ancestors, srcChild];
    } else {
      const childInfo = statSync(srcChild);
      ctx.statCache.set(srcChild, childInfo);
      knownSrcInfo = childInfo;
      childIsDir = childInfo.isDirectory();
      if (childIsDir) {
        assertNoSymlinkCycleSync(srcChild, childInfo, ancestors, ctx);
        nextAncestors = [...ancestors, srcChild];
      }
    }
    copyEntrySync(
      srcChild,
      destChild,
      childIsDir,
      knownSrcInfo,
      destIsNew,
      nextAncestors,
      ctx,
    );
  }
}

function copyEntrySync(
  src: string,
  dest: string,
  isDir: boolean,
  knownSrcInfo: FileInfo | undefined,
  destIsNew: boolean,
  ancestors: readonly string[],
  ctx: CopySyncContext,
): void {
  let destInfo = destIsNew ? undefined : lstatSyncOrUndefined(dest);
  if (destInfo != null && !ctx.overwrite) {
    throw new Error(`'${dest}' already exists.`);
  }

  if (isDir) {
    let copySrc = src;
    let createdNewDir = destIsNew;
    if (destInfo != null && !destInfo.isDirectory()) {
      if (destInfo.isSymbolicLink() && knownSrcInfo !== undefined) {
        copySrc = getCachedRealPathSync(src, ctx.realPathCache);
      }
      removeSync(dest);
      destInfo = undefined;
    }
    if (destInfo == null) {
      mkdirSyncFn(dest, { recursive: true });
      createdNewDir = true;
    }
    copyDirChildrenSync(copySrc, dest, createdNewDir, ancestors, ctx);
  } else {
    let copySrc = src;
    if (destInfo != null) {
      if (destInfo.isDirectory()) {
        throw new Error(
          `Cannot overwrite directory '${dest}' with file '${src}'.`,
        );
      }
      if (destInfo.isSymbolicLink()) {
        if (knownSrcInfo !== undefined) {
          copySrc = getCachedRealPathSync(src, ctx.realPathCache);
        }
        removeSync(dest);
      } else {
        const srcInfo = knownSrcInfo ?? statSync(src);
        if (isSameFile(srcInfo, destInfo)) {
          throw new Error(`Cannot copy '${src}' to itself.`);
        }
        if (
          srcInfo.ino === 0 &&
          pathsEqual(
            getCachedRealPathSync(src, ctx.realPathCache),
            getCachedRealPathSync(dest, ctx.realPathCache),
          )
        ) {
          throw new Error(`Cannot copy '${src}' to itself.`);
        }
      }
    }
    copyFileAtomicSync(copySrc, dest, dest, ctx.overwrite);
  }
}

async function assertNotSameEntry(
  displaySrc: string,
  srcTarget: string,
  destTarget: string,
  destInfo: FileInfo,
): Promise<void> {
  if (pathsEqual(srcTarget, destTarget)) {
    throw new Error(`Cannot copy '${displaySrc}' to itself.`);
  }
  const srcLstat = await lstatOrUndefined(srcTarget);
  if (srcLstat != null) {
    if (isSameFile(srcLstat, destInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    if (srcLstat.ino === 0 && destInfo.ino === 0) {
      const [srcParentReal, destParentReal] = await Promise.all([
        canonicalPath(dirname(srcTarget)),
        canonicalPath(dirname(destTarget)),
      ]);
      if (
        pathsEqual(srcParentReal, destParentReal) &&
        pathsEqual(basename(srcTarget), basename(destTarget))
      ) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
    }
  }
}

function assertNotSameEntrySync(
  displaySrc: string,
  srcTarget: string,
  destTarget: string,
  destInfo: FileInfo,
): void {
  if (pathsEqual(srcTarget, destTarget)) {
    throw new Error(`Cannot copy '${displaySrc}' to itself.`);
  }
  const srcLstat = lstatSyncOrUndefined(srcTarget);
  if (srcLstat != null) {
    if (isSameFile(srcLstat, destInfo)) {
      throw new Error(`Cannot copy '${displaySrc}' to itself.`);
    }
    if (srcLstat.ino === 0 && destInfo.ino === 0) {
      if (
        pathsEqual(
          canonicalPathSync(dirname(srcTarget)),
          canonicalPathSync(dirname(destTarget)),
        ) &&
        pathsEqual(basename(srcTarget), basename(destTarget))
      ) {
        throw new Error(`Cannot copy '${displaySrc}' to itself.`);
      }
    }
  }
}

async function copyFileAtomic(
  src: string,
  dest: string,
  displayDest: string,
  overwrite: boolean,
): Promise<void> {
  const fsp = getNodeFsPromises();
  if (overwrite) {
    await fsp.copyFile(src, dest);
    return;
  }
  try {
    await fsp.copyFile(src, dest, getNodeFs().constants.COPYFILE_EXCL);
  } catch (err) {
    // deno-lint-ignore no-explicit-any
    if ((err as any)?.code === "EEXIST") {
      throw new Error(`'${displayDest}' already exists.`);
    }
    throw err;
  }
}

function copyFileAtomicSync(
  src: string,
  dest: string,
  displayDest: string,
  overwrite: boolean,
): void {
  const fs = getNodeFs();
  if (overwrite) {
    fs.copyFileSync(src, dest);
    return;
  }
  try {
    fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL);
  } catch (err) {
    // deno-lint-ignore no-explicit-any
    if ((err as any)?.code === "EEXIST") {
      throw new Error(`'${displayDest}' already exists.`);
    }
    throw err;
  }
}

async function assertNoSymlinkCycle(
  linkPath: string,
  targetInfo: FileInfo,
  ancestors: readonly string[],
  state: CopyState,
): Promise<void> {
  const targetReal = await getCachedRealPath(linkPath, state);
  if (state.hasError) return;
  const destRootReal = state.destRootReal;
  const destRootInfo = state.destRootInfo;
  if (
    destRootReal !== undefined &&
    (pathsEqual(targetReal, destRootReal) ||
      (destRootInfo != null && isSameFile(targetInfo, destRootInfo)) ||
      (await isSubpathWithIno(destRootReal, targetReal, targetInfo, state)) ||
      (destRootInfo != null &&
        (await isSubpathWithIno(
          targetReal,
          destRootReal,
          destRootInfo,
          state,
        ))))
  ) {
    throw new Error(`Cannot copy cyclic symlink '${linkPath}'.`);
  }
  for (let i = 0; i < ancestors.length; i++) {
    const ancestorReal = await getCachedRealPath(ancestors[i], state);
    if (state.hasError) return;
    if (
      pathsEqual(targetReal, ancestorReal) ||
      (await isSubpathWithIno(ancestorReal, targetReal, targetInfo, state))
    ) {
      throw new Error(`Cannot copy cyclic symlink '${linkPath}'.`);
    }
    if (targetInfo.ino !== 0) {
      const ancestorInfo = await getCachedStat(ancestors[i], state);
      if (state.hasError) return;
      if (isSameFileOrUndefined(targetInfo, ancestorInfo)) {
        throw new Error(`Cannot copy cyclic symlink '${linkPath}'.`);
      }
    }
  }
}

function assertNoSymlinkCycleSync(
  linkPath: string,
  targetInfo: FileInfo,
  ancestors: readonly string[],
  ctx: CopySyncContext,
): void {
  const targetReal = getCachedRealPathSync(linkPath, ctx.realPathCache);
  const { destRootReal, destRootInfo } = ctx;
  if (
    pathsEqual(targetReal, destRootReal) ||
    isSameFile(targetInfo, destRootInfo) ||
    isSubpathWithInoSync(destRootReal, targetReal, targetInfo, ctx.statCache) ||
    isSubpathWithInoSync(targetReal, destRootReal, destRootInfo, ctx.statCache)
  ) {
    throw new Error(`Cannot copy cyclic symlink '${linkPath}'.`);
  }
  for (let i = 0; i < ancestors.length; i++) {
    const ancestorReal = getCachedRealPathSync(ancestors[i], ctx.realPathCache);
    if (
      pathsEqual(targetReal, ancestorReal) ||
      isSubpathWithInoSync(ancestorReal, targetReal, targetInfo, ctx.statCache)
    ) {
      throw new Error(`Cannot copy cyclic symlink '${linkPath}'.`);
    }
    if (targetInfo.ino !== 0) {
      const ancestorInfo = getCachedStatSync(ancestors[i], ctx.statCache);
      if (isSameFileOrUndefined(targetInfo, ancestorInfo)) {
        throw new Error(`Cannot copy cyclic symlink '${linkPath}'.`);
      }
    }
  }
}

function getCachedRealPath(
  path: string,
  state: CopyState,
): Promise<string> {
  let cached = state.realPathCache.get(path);
  if (cached === undefined) {
    cached = state.limiter.run(() =>
      state.hasError ? Promise.resolve("") : canonicalPath(path)
    );
    state.realPathCache.set(path, cached);
  }
  return cached;
}

function getCachedRealPathSync(
  path: string,
  cache: Map<string, string>,
): string {
  let cached = cache.get(path);
  if (cached === undefined) {
    cached = canonicalPathSync(path);
    cache.set(path, cached);
  }
  return cached;
}

function getCachedStat(
  path: string,
  state: CopyState,
): Promise<FileInfo | undefined> {
  let cached = state.statCache.get(path);
  if (cached === undefined) {
    cached = state.limiter.run(() =>
      state.hasError ? Promise.resolve(undefined) : statTargetOrUndefined(path)
    );
    state.statCache.set(path, cached);
  }
  return cached;
}

function getCachedStatSync(
  path: string,
  cache: Map<string, FileInfo | undefined>,
): FileInfo | undefined {
  let cached = cache.get(path);
  if (cached === undefined && !cache.has(path)) {
    cached = statTargetSyncOrUndefined(path);
    cache.set(path, cached);
  }
  return cached;
}

async function resolveEffectiveDest(
  destTarget: string,
): Promise<EffectiveDest | undefined> {
  // resolve through existing ancestors and collapse any `..` segments in missing tails
  let candidate = destTarget;
  for (let pass = 0; pass < 2; pass++) {
    if (pass > 0) {
      try {
        return {
          effectivePath: await canonicalPath(candidate),
          collapsedPath: candidate,
        };
      } catch (err) {
        if (!isBrokenLinkError(err)) throw err;
      }
    }
    const tail: string[] = [];
    let current = candidate;
    let ancestorReal: string | undefined;
    while (true) {
      const parent = dirname(current);
      if (parent === current) break;
      const seg = extractLastSegment(current, parent.length);
      if (seg.length > 0) tail.push(seg);
      current = parent;
      try {
        ancestorReal = await canonicalPath(current);
        break;
      } catch (err) {
        if (!isNotFoundOrNotDirError(err)) throw err;
      }
    }
    if (ancestorReal === undefined) return undefined;
    if (tail.length === 0) {
      return { effectivePath: ancestorReal, collapsedPath: ancestorReal };
    }
    tail.reverse();
    const resolved = resolve(ancestorReal, ...tail);
    if (resolved === candidate) {
      return { effectivePath: resolved, collapsedPath: resolved };
    }
    candidate = resolved;
  }
  return { effectivePath: candidate, collapsedPath: candidate };
}

function resolveEffectiveDestSync(
  destTarget: string,
): EffectiveDest | undefined {
  let candidate = destTarget;
  for (let pass = 0; pass < 2; pass++) {
    if (pass > 0) {
      try {
        return {
          effectivePath: canonicalPathSync(candidate),
          collapsedPath: candidate,
        };
      } catch (err) {
        if (!isBrokenLinkError(err)) throw err;
      }
    }
    const tail: string[] = [];
    let current = candidate;
    let ancestorReal: string | undefined;
    while (true) {
      const parent = dirname(current);
      if (parent === current) break;
      const seg = extractLastSegment(current, parent.length);
      if (seg.length > 0) tail.push(seg);
      current = parent;
      try {
        ancestorReal = canonicalPathSync(current);
        break;
      } catch (err) {
        if (!isNotFoundOrNotDirError(err)) throw err;
      }
    }
    if (ancestorReal === undefined) return undefined;
    if (tail.length === 0) {
      return { effectivePath: ancestorReal, collapsedPath: ancestorReal };
    }
    tail.reverse();
    const resolved = resolve(ancestorReal, ...tail);
    if (resolved === candidate) {
      return { effectivePath: resolved, collapsedPath: resolved };
    }
    candidate = resolved;
  }
  return { effectivePath: candidate, collapsedPath: candidate };
}

// verify case-insensitive matches by inode on POSIX (e.g. macOS APFS) without walking above parent
async function isSamePathWithIno(
  candidate: string,
  targetReal: string,
  targetInfo: FileInfo,
): Promise<boolean> {
  if (pathsEqual(candidate, targetReal)) return true;
  if (IS_WINDOWS || targetInfo.ino === 0) return false;
  if (candidate.toLowerCase() !== targetReal.toLowerCase()) return false;
  return isSameFileOrUndefined(
    targetInfo,
    await statTargetOrUndefined(candidate),
  );
}

function isSamePathWithInoSync(
  candidate: string,
  targetReal: string,
  targetInfo: FileInfo,
): boolean {
  if (pathsEqual(candidate, targetReal)) return true;
  if (IS_WINDOWS || targetInfo.ino === 0) return false;
  if (candidate.toLowerCase() !== targetReal.toLowerCase()) return false;
  return isSameFileOrUndefined(
    targetInfo,
    statTargetSyncOrUndefined(candidate),
  );
}

async function isSubpathWithIno(
  child: string,
  parentReal: string,
  parentInfo: FileInfo,
  state?: CopyState,
): Promise<boolean> {
  if (isSubpathOf(child, parentReal)) return true;
  if (IS_WINDOWS || parentInfo.ino === 0) return false;
  const ancestor = extractCaseInsensitiveAncestor(child, parentReal);
  if (ancestor === undefined) return false;
  const info = state !== undefined
    ? await getCachedStat(ancestor, state)
    : await statTargetOrUndefined(ancestor);
  return isSameFileOrUndefined(parentInfo, info);
}

function isSubpathWithInoSync(
  child: string,
  parentReal: string,
  parentInfo: FileInfo,
  cache?: Map<string, FileInfo | undefined>,
): boolean {
  if (isSubpathOf(child, parentReal)) return true;
  if (IS_WINDOWS || parentInfo.ino === 0) return false;
  const ancestor = extractCaseInsensitiveAncestor(child, parentReal);
  if (ancestor === undefined) return false;
  const info = cache !== undefined
    ? getCachedStatSync(ancestor, cache)
    : statTargetSyncOrUndefined(ancestor);
  return isSameFileOrUndefined(parentInfo, info);
}

function extractCaseInsensitiveAncestor(
  child: string,
  parent: string,
): string | undefined {
  const parentPrefix = resolvedDirPrefix(parent);
  const childLower = child.toLowerCase();
  const parentPrefixLower = parentPrefix.toLowerCase();
  if (!childLower.startsWith(parentPrefixLower)) {
    return undefined;
  }
  if (
    child.length === childLower.length &&
    parentPrefix.length === parentPrefixLower.length
  ) {
    return child.slice(0, parent.length);
  }
  // when Unicode case folding changes string length, locate the matching separator depth
  let seps = 0;
  for (let i = 0; i < parentPrefix.length; i++) {
    if (parentPrefix.charCodeAt(i) === 47) seps++;
  }
  let seen = 0;
  for (let i = 0; i < child.length; i++) {
    if (child.charCodeAt(i) === 47) {
      seen++;
      if (seen === seps) return child.slice(0, i === 0 ? 1 : i);
    }
  }
  return undefined;
}

function isSameFileOrUndefined(
  a: FileInfo,
  b: FileInfo | undefined,
): boolean {
  return b != null && isSameFile(a, b);
}

function extractLastSegment(path: string, start: number): string {
  let segStart = start;
  while (
    segStart < path.length && isPlatformSepCode(path.charCodeAt(segStart))
  ) {
    segStart++;
  }
  let segEnd = path.length;
  while (
    segEnd > segStart && isPlatformSepCode(path.charCodeAt(segEnd - 1))
  ) {
    segEnd--;
  }
  return segEnd > segStart ? path.slice(segStart, segEnd) : "";
}

function isSameFile(a: FileInfo, b: FileInfo): boolean {
  return a.ino !== 0 && a.dev === b.dev && a.ino === b.ino;
}

function pathsEqual(a: string, b: string): boolean {
  return IS_WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function isSubpathOf(child: string, parent: string): boolean {
  const prefix = resolvedDirPrefix(parent);
  return IS_WINDOWS
    ? child.toLowerCase().startsWith(prefix.toLowerCase())
    : child.startsWith(prefix);
}

async function verifyExistingFile(
  resolvedPath: string,
  displayPath: string,
): Promise<boolean> {
  const info = await lstatOrUndefined(resolvedPath);
  if (info == null) return false;
  if (info.isFile()) return true;
  if (info.isSymbolicLink()) {
    const target = await statOrUndefined(resolvedPath);
    if (target?.isFile()) return true;
  }
  throw new Error(`Path '${displayPath}' already exists and is not a file.`);
}

function verifyExistingFileSync(path: string): boolean {
  const info = lstatSyncOrUndefined(path);
  if (info == null) return false;
  if (info.isFile()) return true;
  if (info.isSymbolicLink()) {
    const target = statSyncOrUndefined(path);
    if (target?.isFile()) return true;
  }
  throw new Error(`Path '${path}' already exists and is not a file.`);
}

async function createExclusiveFile(
  resolvedPath: string,
  displayPath: string,
): Promise<void> {
  try {
    const file = await openFile(resolvedPath, ENSURE_FILE_OPEN_OPTIONS);
    await closeFileAsync(file);
  } catch (err) {
    // deno-lint-ignore no-explicit-any
    if ((err as any)?.code === "EEXIST") {
      if (await verifyExistingFile(resolvedPath, displayPath)) return;
    }
    throw err;
  }
}

function createExclusiveFileSync(path: string): void {
  try {
    openFileSync(path, ENSURE_FILE_OPEN_OPTIONS).close();
  } catch (err) {
    // deno-lint-ignore no-explicit-any
    if ((err as any)?.code === "EEXIST") {
      if (verifyExistingFileSync(path)) return;
    }
    throw err;
  }
}

async function statOrUndefined(path: string): Promise<FileInfo | undefined> {
  try {
    return await stat(path);
  } catch (err) {
    if (isNotFoundOrNotDirError(err)) return undefined;
    throw err;
  }
}

async function lstatOrUndefined(path: string): Promise<FileInfo | undefined> {
  try {
    return await lstat(path);
  } catch (err) {
    if (isNotFoundOrNotDirError(err)) return undefined;
    throw err;
  }
}

async function statTargetOrUndefined(
  path: string,
): Promise<FileInfo | undefined> {
  try {
    return await stat(path);
  } catch (err) {
    if (isBrokenLinkError(err)) return undefined;
    throw err;
  }
}

function statTargetSyncOrUndefined(path: string): FileInfo | undefined {
  try {
    return getNodeFs().statSync(path, NO_THROW_STAT_OPTIONS);
  } catch (err) {
    if (isBrokenLinkError(err)) return undefined;
    throw err;
  }
}

// use realpath.native on Windows so 8.3 short paths (e.g. RUNNER~1) and SUBST drives match long paths
function canonicalPath(path: string): Promise<string> {
  if (!IS_WINDOWS) {
    return realPath(path);
  }
  return new Promise<string>((resolvePath, reject) => {
    try {
      getNodeFs().realpath.native(path, (err, resolved) => {
        if (!err) {
          resolvePath(resolved);
        } else if (isBrokenLinkError(err)) {
          reject(err);
        } else {
          realPath(path).then(resolvePath, reject);
        }
      });
    } catch (err) {
      reject(err);
    }
  });
}

function canonicalPathSync(path: string): string {
  if (!IS_WINDOWS) {
    return realPathSync(path);
  }
  try {
    return getNodeFs().realpathSync.native(path);
  } catch (err) {
    if (isBrokenLinkError(err)) throw err;
    return realPathSync(path);
  }
}

async function canonicalPathOrUndefined(
  path: string,
): Promise<string | undefined> {
  try {
    return await canonicalPath(path);
  } catch (err) {
    if (isBrokenLinkError(err)) return undefined;
    throw err;
  }
}

function canonicalPathSyncOrUndefined(path: string): string | undefined {
  try {
    return canonicalPathSync(path);
  } catch (err) {
    if (isBrokenLinkError(err)) return undefined;
    throw err;
  }
}

function isBrokenLinkError(err: unknown): boolean {
  // deno-lint-ignore no-explicit-any
  const code = (err as any)?.code;
  return code === "ENOENT" || code === "ENOTDIR" || code === "ELOOP";
}

async function mapConcurrent<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  const len = items.length;
  if (len === 0) return;
  const workerCount = Math.min(Math.max(1, concurrency), len);
  let index = 0;
  let hasError = false;
  let firstError: unknown;
  const worker = async () => {
    while (!hasError) {
      const i = index++;
      if (i >= len) return;
      try {
        await fn(items[i]);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  };
  if (workerCount === 1) {
    await worker();
  } else {
    const workers: Promise<void>[] = new Array(workerCount);
    for (let i = 0; i < workerCount; i++) {
      workers[i] = worker();
    }
    await Promise.all(workers);
  }
  if (hasError) {
    throw firstError;
  }
}

function resolvePathPreservingTrailingSep(path: string): string {
  if (path.length === 0 || isFullyQualifiedPath(path)) {
    return path;
  }
  const resolved = resolve(path);
  if (endsWithPlatformSep(path) && !endsWithPlatformSep(resolved)) {
    return resolved + SEPARATOR;
  }
  return resolved;
}

function isFullyQualifiedPath(path: string): boolean {
  if (!IS_WINDOWS) {
    return isAbsolute(path);
  }
  if (path.length < 2) return false;
  const c0 = path.charCodeAt(0);
  const c1 = path.charCodeAt(1);
  // UNC / device paths (`\\server\share`, `\\?\...`, `//server/share`)
  if (isPlatformSepCode(c0) && isPlatformSepCode(c1)) return true;
  // drive-qualified paths (`C:\...`, `C:/...`), excluding drive-relative `\foo`
  return path.length >= 3 &&
    ((c0 >= 65 && c0 <= 90) || (c0 >= 97 && c0 <= 122)) &&
    c1 === 58 &&
    isPlatformSepCode(path.charCodeAt(2));
}

function stripTrailingPlatformSeps(path: string): string | undefined {
  let end = path.length;
  while (end > 0 && isPlatformSepCode(path.charCodeAt(end - 1))) {
    end--;
  }
  if (end === 0) return undefined;
  if (IS_WINDOWS) {
    if (end <= parse(path).root.length || isExtendedUncRoot(path, end)) {
      return undefined;
    }
  }
  return path.slice(0, end);
}

function isExtendedUncRoot(path: string, end: number): boolean {
  if (
    end < 8 ||
    !isPlatformSepCode(path.charCodeAt(0)) ||
    !isPlatformSepCode(path.charCodeAt(1)) ||
    path.charCodeAt(2) !== 63 ||
    !isPlatformSepCode(path.charCodeAt(3)) ||
    !isPlatformSepCode(path.charCodeAt(7))
  ) {
    return false;
  }
  const u = path.charCodeAt(4);
  const n = path.charCodeAt(5);
  const c = path.charCodeAt(6);
  if (
    (u !== 85 && u !== 117) ||
    (n !== 78 && n !== 110) ||
    (c !== 67 && c !== 99)
  ) {
    return false;
  }
  let components = 0;
  let inComponent = false;
  for (let i = 8; i < end; i++) {
    if (isPlatformSepCode(path.charCodeAt(i))) {
      inComponent = false;
    } else if (!inComponent) {
      inComponent = true;
      components++;
      if (components > 2) return false;
    }
  }
  return true;
}

function endsWithDotSegment(path: string): boolean {
  let end = path.length;
  while (end > 0 && isPlatformSepCode(path.charCodeAt(end - 1))) {
    end--;
  }
  if (end === 0 || path.charCodeAt(end - 1) !== 46) return false;
  if (end === 1 || isSegmentBoundary(path, end - 2)) return true;
  if (path.charCodeAt(end - 2) !== 46) return false;
  return end === 2 || isSegmentBoundary(path, end - 3);
}

function isSegmentBoundary(path: string, idx: number): boolean {
  const code = path.charCodeAt(idx);
  return isPlatformSepCode(code) || (IS_WINDOWS && idx === 1 && code === 58);
}

function resolvedDirPrefix(resolvedDir: string): string {
  return endsWithPlatformSep(resolvedDir)
    ? resolvedDir
    : resolvedDir + SEPARATOR;
}

function endsWithPlatformSep(path: string): boolean {
  if (path.length === 0) return false;
  return isPlatformSepCode(path.charCodeAt(path.length - 1));
}

function isPlatformSepCode(code: number): boolean {
  return code === 47 || (IS_WINDOWS && code === 92);
}

function createNotDirError(message: string): Error {
  const err = new Error(message);
  // deno-lint-ignore no-explicit-any
  (err as any).code = "ENOTDIR";
  return err;
}

function createInvalidArgError(message: string): Error {
  const err = new Error(message);
  // deno-lint-ignore no-explicit-any
  (err as any).code = "EINVAL";
  return err;
}

let nodeFs: typeof import("node:fs") | undefined;
let nodeFsPromises: typeof import("node:fs/promises") | undefined;

function getNodeFs(): typeof import("node:fs") {
  return nodeFs ??= loadBuiltinModule<typeof import("node:fs")>("node:fs");
}

function getNodeFsPromises(): typeof import("node:fs/promises") {
  return nodeFsPromises ??= loadBuiltinModule<
    typeof import("node:fs/promises")
  >(
    "node:fs/promises",
  );
}

function loadBuiltinModule<T>(specifier: string): T {
  const mod = globalThis.process?.getBuiltinModule?.(specifier) as
    | T
    | undefined;
  if (mod == null) {
    throw new Error(
      `Filesystem operations require a runtime with process.getBuiltinModule("${specifier}") support (Node.js >= 20.16 / 22.3 or Deno).`,
    );
  }
  return mod;
}

function toUint8Array(buf: Uint8Array): Uint8Array {
  // reuse the backing buffer when it isn't a slice of a larger pool slab
  if (buf.byteOffset === 0 && buf.byteLength === buf.buffer.byteLength) {
    return buf.constructor === Uint8Array ? buf : new Uint8Array(buf.buffer);
  }
  return new Uint8Array(buf);
}

async function writeExistingFileTruncated(
  path: string,
  data: string | Uint8Array,
  signal?: AbortSignal,
): Promise<void> {
  signal?.throwIfAborted();
  const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
  const fd = await openFd(path, { write: true });
  const file = new FsFile(fd);
  try {
    signal?.throwIfAborted();
    await ftruncateFd(fd);
    signal?.throwIfAborted();
    let offset = 0;
    while (offset < bytes.length) {
      signal?.throwIfAborted();
      const written = await file.write(
        offset === 0 ? bytes : bytes.subarray(offset),
      );
      if (written === 0) {
        throw new Error("Write returned 0 bytes.");
      }
      offset += written;
    }
  } catch (err) {
    try {
      await file._closeAsync();
    } catch {
      // ignore
    }
    throw err;
  }
  await file._closeAsync();
}

function writeExistingFileTruncatedSync(
  path: string,
  data: string | Uint8Array,
): void {
  const bytes = typeof data === "string" ? textEncoder.encode(data) : data;
  const fd = openFdSync(path, { write: true, truncate: true });
  const fs = getNodeFs();
  try {
    let offset = 0;
    while (offset < bytes.length) {
      const written = fs.writeSync(fd, bytes, offset, bytes.length - offset);
      if (written === 0) {
        throw new Error("Write returned 0 bytes.");
      }
      offset += written;
    }
  } catch (err) {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    throw err;
  }
  fs.closeSync(fd);
}

function ftruncateFd(fd: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getNodeFs().ftruncate(fd, 0, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

// libuv on Windows rejects O_TRUNC without O_CREAT with EINVAL, so open and ftruncate instead
function needsWinTruncate(options?: OpenOptions): boolean {
  return IS_WINDOWS && options?.truncate === true && !options.create &&
    !options.createNew;
}

function openOptionsToFlags(
  options?: OpenOptions,
  includeTrunc = true,
): number {
  const C = getNodeFs().constants;
  if (!options) return C.O_RDONLY;
  const { read, write, append, truncate, create, createNew } = options;
  // createNew / create / append / truncate imply write access (O_RDWR when read is also set)
  const needsWrite = write || append || truncate || create || createNew;
  let flags: number;
  if (read && needsWrite) flags = C.O_RDWR;
  else if (needsWrite) flags = C.O_WRONLY;
  else flags = C.O_RDONLY;
  if (append) flags |= C.O_APPEND;
  if (truncate && includeTrunc) flags |= C.O_TRUNC;
  if (createNew) flags |= C.O_CREAT | C.O_EXCL;
  else if (create) flags |= C.O_CREAT;
  return flags;
}

function writeOptionsToFlags(options: WriteFileOptions): number | string {
  const append = options.append === true;
  if (options.createNew === true) {
    return append ? "ax" : "wx";
  }
  if (options.create === false) {
    const C = getNodeFs().constants;
    return C.O_WRONLY | (append ? C.O_APPEND : C.O_TRUNC);
  }
  return append ? "a" : "w";
}
