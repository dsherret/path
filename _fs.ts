import { dirname, join } from "@std/path";

const IS_WINDOWS = globalThis.process?.platform === "win32";
const NO_THROW_STAT_OPTIONS = { throwIfNoEntry: false } as const;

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

/** A file handle backed by a Node.js file descriptor. */
export class FsFile {
  /** @internal */
  _fd: number;

  /** @internal */
  constructor(fd: number) {
    this._fd = fd;
  }

  /** Writes data to the file, resolving to the number of bytes written.
   *
   * Strings are encoded as UTF-8.
   */
  write(data: string | Uint8Array): Promise<number> {
    const bytes = typeof data === "string"
      ? new TextEncoder().encode(data)
      : data;
    return new Promise<number>((resolve, reject) => {
      getNodeFs().write(
        this._fd,
        bytes,
        0,
        bytes.length,
        null,
        (err, written: number) => {
          if (err) reject(err);
          else resolve(written);
        },
      );
    });
  }

  /** Synchronously writes data to the file, returning the number of bytes written.
   *
   * Strings are encoded as UTF-8.
   */
  writeSync(data: string | Uint8Array): number {
    const bytes = typeof data === "string"
      ? new TextEncoder().encode(data)
      : data;
    return getNodeFs().writeSync(this._fd, bytes, 0, bytes.length);
  }

  /** Reads into `buf`, resolving to the number of bytes read (0 at EOF). */
  read(buf: Uint8Array): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      getNodeFs().read(
        this._fd,
        buf,
        0,
        buf.length,
        null,
        (err, bytesRead: number) => {
          if (err) reject(err);
          else resolve(bytesRead);
        },
      );
    });
  }

  /** Synchronously reads into `buf`, returning the number of bytes read (0 at EOF). */
  readSync(buf: Uint8Array): number {
    return getNodeFs().readSync(this._fd, buf, 0, buf.length, null);
  }

  /** Closes the file handle. */
  close(): void {
    getNodeFs().closeSync(this._fd);
  }

  /** A writable stream that writes to this file. */
  get writable(): WritableStream<Uint8Array> {
    const fd = this._fd;
    return new WritableStream({
      write(chunk) {
        return new Promise<void>((resolve, reject) => {
          getNodeFs().write(fd, chunk, 0, chunk.length, null, (err) => {
            if (err) reject(err);
            else resolve();
          });
        });
      },
    });
  }

  /** A readable stream that reads from this file. */
  get readable(): ReadableStream<Uint8Array> {
    const fd = this._fd;
    return new ReadableStream({
      pull(controller) {
        return new Promise<void>((resolve, reject) => {
          const buf = new Uint8Array(16384);
          getNodeFs().read(
            fd,
            buf,
            0,
            buf.length,
            null,
            (err, bytesRead: number) => {
              if (err) {
                reject(err);
                return;
              }
              if (bytesRead === 0) {
                controller.close();
              } else {
                controller.enqueue(buf.subarray(0, bytesRead));
              }
              resolve();
            },
          );
        });
      },
    });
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

export async function* readDir(path: string): AsyncGenerator<DirEntryInfo> {
  const entries = await getNodeFsPromises().readdir(path, {
    withFileTypes: true,
  });
  yield* entries;
}

export function* readDirSync(path: string): Generator<DirEntryInfo> {
  yield* getNodeFs().readdirSync(path, { withFileTypes: true });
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

export function openFile(
  path: string,
  options?: OpenOptions,
): Promise<FsFile> {
  return new Promise<FsFile>((resolve, reject) => {
    getNodeFs().open(
      path,
      openOptionsToFlags(options),
      options?.mode,
      (err, fd) => {
        if (err) reject(err);
        else resolve(new FsFile(fd));
      },
    );
  });
}

export function openFileSync(path: string, options?: OpenOptions): FsFile {
  const fd = getNodeFs().openSync(
    path,
    openOptionsToFlags(options),
    options?.mode,
  );
  return new FsFile(fd);
}

export function closeFileAsync(file: FsFile): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    getNodeFs().close(file._fd, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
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
  if (options?.recursive) {
    await getNodeFsPromises().rm(path, { recursive: true });
    return;
  }
  // without `recursive`, remove files and empty directories only
  const info = await getNodeFsPromises().lstat(path);
  if (info.isDirectory()) {
    await getNodeFsPromises().rmdir(path);
  } else {
    await getNodeFsPromises().unlink(path);
  }
}

export function removeSync(path: string, options?: RemoveOptions): void {
  if (options?.recursive) {
    getNodeFs().rmSync(path, { recursive: true });
    return;
  }
  const info = getNodeFs().lstatSync(path);
  if (info.isDirectory()) {
    getNodeFs().rmdirSync(path);
  } else {
    getNodeFs().unlinkSync(path);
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
  const info = await lstatOrUndefined(path);
  if (info != null) {
    if (info.isFile()) return;
    throw new Error(`Path '${path}' already exists and is not a file.`);
  }
  await mkdirFn(dirname(path), { recursive: true });
  (await createFile(path)).close();
}

export function ensureFileSync(path: string): void {
  const info = lstatSyncOrUndefined(path);
  if (info != null) {
    if (info.isFile()) return;
    throw new Error(`Path '${path}' already exists and is not a file.`);
  }
  mkdirSyncFn(dirname(path), { recursive: true });
  createFileSync(path).close();
}

export async function emptyDir(path: string): Promise<void> {
  try {
    const entries: DirEntryInfo[] = [];
    for await (const entry of readDir(path)) {
      entries.push(entry);
    }
    for (const entry of entries) {
      await remove(join(path, entry.name), { recursive: true });
    }
  } catch (err) {
    if (!isNotFoundError(err)) throw err;
    await mkdirFn(path, { recursive: true });
  }
}

export function emptyDirSync(path: string): void {
  try {
    const entries = [...readDirSync(path)];
    for (const entry of entries) {
      removeSync(join(path, entry.name), { recursive: true });
    }
  } catch (err) {
    if (!isNotFoundError(err)) throw err;
    mkdirSyncFn(path, { recursive: true });
  }
}

export async function copy(
  src: string,
  dest: string,
  options?: { overwrite?: boolean },
): Promise<void> {
  const overwrite = options?.overwrite ?? false;
  const srcInfo = await stat(src);
  await copyRecursive(src, dest, srcInfo, overwrite);
}

export function copySync(
  src: string,
  dest: string,
  options?: { overwrite?: boolean },
): void {
  const overwrite = options?.overwrite ?? false;
  const srcInfo = statSync(src);
  copyRecursiveSync(src, dest, srcInfo, overwrite);
}

async function copyRecursive(
  src: string,
  dest: string,
  srcInfo: FileInfo,
  overwrite: boolean,
): Promise<void> {
  let destInfo = await lstatOrUndefined(dest);
  if (destInfo != null && !overwrite) {
    throw new Error(`'${dest}' already exists.`);
  }

  if (srcInfo.isDirectory()) {
    if (destInfo != null && !destInfo.isDirectory()) {
      await remove(dest);
      destInfo = undefined;
    }
    if (destInfo == null) {
      await mkdirFn(dest, { recursive: true });
    }
    for await (const entry of readDir(src)) {
      const srcChild = join(src, entry.name);
      const destChild = join(dest, entry.name);
      const childInfo = await stat(srcChild);
      await copyRecursive(srcChild, destChild, childInfo, overwrite);
    }
  } else {
    if (destInfo != null && destInfo.isDirectory()) {
      throw new Error(
        `Cannot overwrite directory '${dest}' with file '${src}'.`,
      );
    }
    await copyFileFn(src, dest);
  }
}

function copyRecursiveSync(
  src: string,
  dest: string,
  srcInfo: FileInfo,
  overwrite: boolean,
): void {
  let destInfo = lstatSyncOrUndefined(dest);
  if (destInfo != null && !overwrite) {
    throw new Error(`'${dest}' already exists.`);
  }

  if (srcInfo.isDirectory()) {
    if (destInfo != null && !destInfo.isDirectory()) {
      removeSync(dest);
      destInfo = undefined;
    }
    if (destInfo == null) {
      mkdirSyncFn(dest, { recursive: true });
    }
    for (const entry of readDirSync(src)) {
      const srcChild = join(src, entry.name);
      const destChild = join(dest, entry.name);
      const childInfo = statSync(srcChild);
      copyRecursiveSync(srcChild, destChild, childInfo, overwrite);
    }
  } else {
    if (destInfo != null && destInfo.isDirectory()) {
      throw new Error(
        `Cannot overwrite directory '${dest}' with file '${src}'.`,
      );
    }
    copyFileSyncFn(src, dest);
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

function openOptionsToFlags(options?: OpenOptions): number {
  const C = getNodeFs().constants;
  if (!options) return C.O_RDONLY;
  const { read, write, append, truncate, create, createNew } = options;
  // createNew / create / append imply write unless read was explicitly requested too
  const needsWrite = write || append || create || createNew;
  let flags: number;
  if (read && needsWrite) flags = C.O_RDWR;
  else if (needsWrite) flags = C.O_WRONLY;
  else flags = C.O_RDONLY;
  if (append) flags |= C.O_APPEND;
  if (truncate) flags |= C.O_TRUNC;
  if (createNew) flags |= C.O_CREAT | C.O_EXCL;
  else if (create) flags |= C.O_CREAT;
  return flags;
}
