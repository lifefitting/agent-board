/**
 * Minimal ambient type declarations for zero-dependency strict TypeScript
 * checking (`tsc --noEmit`) with Bun runtime built-ins and static HTML imports.
 *
 * IMPORTANT: Keep this file strictly ambient (no top-level `import` or `export`)
 * so TypeScript treats `declare module` blocks as ambient module declarations.
 */

declare module "*.html" {
  const content: string;
  export default content;
}

// Frontend assets under `src/ui/` are embedded as text (`with { type: "text" }`),
// never executed by the server.
declare module "*.js" {
  const content: string;
  export default content;
}

declare module "*.css" {
  const content: string;
  export default content;
}

declare module "bun:sqlite" {
  export type SQLQueryBindings =
    | string
    | number
    | bigint
    | boolean
    | Uint8Array
    | null
    | Record<string, string | number | bigint | boolean | Uint8Array | null>;

  export interface DatabaseOptions {
    readonly?: boolean;
    create?: boolean;
    readwrite?: boolean;
    safeIntegers?: boolean;
    strict?: boolean;
  }

  export interface Changes {
    changes: number;
    lastInsertRowid: number | bigint;
  }

  export class Statement<
    ReturnType = Record<string, unknown>,
    ParamsType extends readonly unknown[] = SQLQueryBindings[],
  > {
    all(...params: ParamsType): ReturnType[];
    get(...params: ParamsType): ReturnType | null;
    run(...params: ParamsType): Changes;
    values(...params: ParamsType): unknown[][];
    finalize(): void;
  }

  export class Database {
    readonly filename: string;
    readonly inTransaction: boolean;
    constructor(filename?: string, options?: number | DatabaseOptions);
    exec(sql: string): void;
    run(sql: string, ...params: SQLQueryBindings[]): Changes;
    query<
      ReturnType = Record<string, unknown>,
      ParamsType extends readonly unknown[] = SQLQueryBindings[],
    >(
      sql: string,
    ): Statement<ReturnType, ParamsType>;
    prepare<
      ReturnType = Record<string, unknown>,
      ParamsType extends readonly unknown[] = SQLQueryBindings[],
    >(
      sql: string,
    ): Statement<ReturnType, ParamsType>;
    transaction<T extends (...args: never[]) => unknown>(fn: T): T;
    close(throwOnError?: boolean): void;
  }

  export default Database;
}

declare module "bun:test" {
  export interface Matchers<T> {
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toStrictEqual(expected: unknown): void;
    toContain(expected: unknown): void;
    toContainEqual(expected: unknown): void;
    toHaveLength(expected: number): void;
    toMatch(expected: string | RegExp): void;
    toMatchObject(expected: Record<string, unknown>): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeNull(): void;
    toBeUndefined(): void;
    toBeDefined(): void;
    toBeGreaterThan(expected: number | bigint): void;
    toBeGreaterThanOrEqual(expected: number | bigint): void;
    toBeLessThan(expected: number | bigint): void;
    toBeLessThanOrEqual(expected: number | bigint): void;
    toBeCloseTo(expected: number, numDigits?: number): void;
    toThrow(expected?: string | RegExp | Error | (new (...args: never[]) => Error)): void;
    toHaveProperty(keyPath: string | string[], value?: unknown): void;
    toBeInstanceOf(expected: abstract new (...args: never[]) => unknown): void;
    toHaveBeenCalled(): void;
    toHaveBeenCalledTimes(expected: number): void;
    toHaveBeenCalledWith(...args: unknown[]): void;
    readonly not: Matchers<T>;
    readonly resolves: Matchers<Awaited<T>>;
    readonly rejects: Matchers<unknown>;
  }

  export interface TestFn {
    (name: string, fn: () => unknown | Promise<unknown>, timeoutMs?: number): void;
    skip(name: string, fn: () => unknown | Promise<unknown>): void;
    only(name: string, fn: () => unknown | Promise<unknown>, timeoutMs?: number): void;
  }

  export interface DescribeFn {
    (name: string, fn: () => void): void;
    skip(name: string, fn: () => void): void;
    only(name: string, fn: () => void): void;
  }

  export const describe: DescribeFn;
  export const test: TestFn;
  export const it: TestFn;
  export function expect<T>(actual: T): Matchers<T>;
  export function beforeAll(fn: () => unknown | Promise<unknown>): void;
  export function afterAll(fn: () => unknown | Promise<unknown>): void;
  export function beforeEach(fn: () => unknown | Promise<unknown>): void;
  export function afterEach(fn: () => unknown | Promise<unknown>): void;
  export function mock<T extends (...args: never[]) => unknown>(
    fn?: T,
  ): T & { mock: { calls: unknown[][] }; mockClear(): void; mockReset(): void };
  export function spyOn<T extends object, K extends keyof T>(
    obj: T,
    method: K,
  ): { mockRestore(): void; mockClear(): void; mock: { calls: unknown[][] } };
}

declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
  export function platform(): string;
  const _default: {
    homedir: typeof homedir;
    tmpdir: typeof tmpdir;
    platform: typeof platform;
  };
  export default _default;
}

declare module "node:path" {
  export const sep: string;
  export function join(...paths: string[]): string;
  export function resolve(...paths: string[]): string;
  export function relative(from: string, to: string): string;
  export function dirname(p: string): string;
  export function basename(p: string, suffix?: string): string;
  export function extname(p: string): string;
  export function normalize(p: string): string;
  export function isAbsolute(p: string): boolean;
  export const posix: {
    readonly sep: string;
    join(...paths: string[]): string;
    normalize(p: string): string;
    relative(from: string, to: string): string;
    basename(p: string, suffix?: string): string;
    dirname(p: string): string;
  };
  const _default: {
    sep: typeof sep;
    join: typeof join;
    resolve: typeof resolve;
    relative: typeof relative;
    dirname: typeof dirname;
    basename: typeof basename;
    extname: typeof extname;
    normalize: typeof normalize;
    isAbsolute: typeof isAbsolute;
    posix: typeof posix;
  };
  export default _default;
}

declare module "node:fs" {
  export interface Stats {
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
    size: number;
    mtimeMs: number;
    mtime: Date;
    mode: number;
  }

  export interface Dirent {
    name: string;
    isFile(): boolean;
    isDirectory(): boolean;
    isSymbolicLink(): boolean;
  }

  export const constants: {
    readonly F_OK: number;
    readonly R_OK: number;
    readonly W_OK: number;
    readonly X_OK: number;
  };

  export function existsSync(path: string): boolean;
  export function statSync(path: string): Stats;
  export function lstatSync(path: string): Stats;
  export function realpathSync(path: string): string;
  export function accessSync(path: string, mode?: number): void;
  export function readFileSync(
    path: string,
    encoding: "utf8" | "utf-8" | { encoding: "utf8" | "utf-8" },
  ): string;
  export function readFileSync(path: string): Buffer;
  export function writeFileSync(path: string, data: string | Uint8Array): void;
  export function mkdirSync(path: string, options?: { recursive?: boolean }): string | undefined;
  export function mkdtempSync(prefix: string): string;
  export function utimesSync(path: string, atime: number, mtime: number): void;
  export function rmSync(
    path: string,
    options?: { recursive?: boolean; force?: boolean },
  ): void;
  export function unlinkSync(path: string): void;
  export function symlinkSync(target: string, path: string, type?: string): void;
  export function readdirSync(path: string): string[];
  export function readdirSync(path: string, options: { withFileTypes: true }): Dirent[];

  const _default: {
    constants: typeof constants;
    existsSync: typeof existsSync;
    statSync: typeof statSync;
    lstatSync: typeof lstatSync;
    realpathSync: typeof realpathSync;
    accessSync: typeof accessSync;
    readFileSync: typeof readFileSync;
    writeFileSync: typeof writeFileSync;
    mkdirSync: typeof mkdirSync;
    mkdtempSync: typeof mkdtempSync;
    rmSync: typeof rmSync;
    unlinkSync: typeof unlinkSync;
    symlinkSync: typeof symlinkSync;
    readdirSync: typeof readdirSync;
  };
  export default _default;
}

declare module "node:fs/promises" {
  import type { Stats, Dirent } from "node:fs";
  export function stat(path: string): Promise<Stats>;
  export function lstat(path: string): Promise<Stats>;
  export function realpath(path: string): Promise<string>;
  export function access(path: string, mode?: number): Promise<void>;
  export function readFile(path: string, encoding: "utf8" | "utf-8"): Promise<string>;
  export function readFile(path: string): Promise<Buffer>;
  export function writeFile(path: string, data: string | Uint8Array): Promise<void>;
  export function mkdir(
    path: string,
    options?: { recursive?: boolean },
  ): Promise<string | undefined>;
  export function mkdtemp(prefix: string): Promise<string>;
  export function rm(
    path: string,
    options?: { recursive?: boolean; force?: boolean },
  ): Promise<void>;
  export function unlink(path: string): Promise<void>;
  export function symlink(target: string, path: string, type?: string): Promise<void>;
  export function readdir(path: string): Promise<string[]>;
  export function readdir(path: string, options: { withFileTypes: true }): Promise<Dirent[]>;
}

declare module "node:crypto" {
  export interface Hash {
    update(data: string | Uint8Array): Hash;
    digest(encoding: "hex" | "base64"): string;
    digest(): Uint8Array;
  }

  export function createHash(algorithm: string): Hash;
  export function randomUUID(): string;
  const _default: {
    createHash: typeof createHash;
    randomUUID: typeof randomUUID;
  };
  export default _default;
}

declare module "node:url" {
  export function fileURLToPath(url: string | URL): string;
  export function pathToFileURL(path: string): URL;
  const _default: {
    fileURLToPath: typeof fileURLToPath;
    pathToFileURL: typeof pathToFileURL;
  };
  export default _default;
}

interface Buffer extends Uint8Array {
  toString(encoding?: "utf8" | "utf-8" | "hex" | "base64" | "ascii"): string;
}

interface BufferConstructor {
  from(input: string, encoding?: "utf8" | "utf-8" | "hex" | "base64" | "ascii"): Buffer;
  from(input: ArrayBuffer | Uint8Array | readonly number[]): Buffer;
  isBuffer(obj: unknown): obj is Buffer;
  byteLength(input: string | Uint8Array): number;
  concat(list: readonly Uint8Array[]): Buffer;
}

declare var Buffer: BufferConstructor;

interface NodeProcess {
  readonly argv: string[];
  readonly env: Record<string, string | undefined>;
  readonly pid: number;
  readonly platform: string;
  cwd(): string;
  exit(code?: number): never;
  on(event: string, listener: (...args: unknown[]) => void): NodeProcess;
  once(event: string, listener: (...args: unknown[]) => void): NodeProcess;
  off(event: string, listener: (...args: unknown[]) => void): NodeProcess;
  readonly stdout: { write(chunk: string | Uint8Array): boolean };
  readonly stderr: { write(chunk: string | Uint8Array): boolean };
}

declare var process: NodeProcess;

interface BunServer {
  readonly port: number;
  readonly hostname: string;
  readonly url: URL;
  stop(closeActiveConnections?: boolean): void | Promise<void>;
}

interface BunServeOptions {
  port?: number;
  hostname?: string;
  /** Seconds before closing idle connections (set 0 to disable timeout for SSE streams) */
  idleTimeout?: number;
  fetch(req: Request, server: BunServer): Response | Promise<Response>;
  error?(error: Error): Response | Promise<Response>;
}

interface BunSpawnOptions {
  cwd?: string;
  env?: Record<string, string | undefined>;
  stdin?: "pipe" | "ignore" | "inherit" | null;
  stdout?: "pipe" | "ignore" | "inherit" | null;
  stderr?: "pipe" | "ignore" | "inherit" | null;
  onExit?(
    proc: BunSubprocess,
    exitCode: number | null,
    signalCode: number | null,
    error?: Error,
  ): void;
}

interface BunSubprocess {
  readonly pid: number;
  readonly stdout: ReadableStream<Uint8Array> | number | null;
  readonly stderr: ReadableStream<Uint8Array> | number | null;
  readonly exited: Promise<number>;
  readonly exitCode: number | null;
  readonly killed: boolean;
  kill(signal?: number | string): void;
  unref(): void;
}

interface BunSyncSubprocess {
  readonly exitCode: number;
  readonly success: boolean;
  readonly stdout: Buffer;
  readonly stderr: Buffer;
  readonly signalCode: string | null;
}

interface BunFile {
  readonly size: number;
  exists(): Promise<boolean>;
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

interface BunCryptoHasher {
  update(data: string | Uint8Array): BunCryptoHasher;
  digest(encoding: "hex" | "base64"): string;
  digest(): Uint8Array;
}

interface BunNamespace {
  readonly version: string;
  readonly env: Record<string, string | undefined>;
  serve(options: BunServeOptions): BunServer;
  spawn(cmd: string[], options?: BunSpawnOptions): BunSubprocess;
  spawnSync(cmd: string[], options?: BunSpawnOptions): BunSyncSubprocess;
  file(path: string): BunFile;
  sleep(ms: number): Promise<void>;
  which(bin: string): string | null;
  hash(input: string | Uint8Array): number | bigint;
  readableStreamToText(stream: ReadableStream<Uint8Array>): Promise<string>;
  readableStreamToBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array>;
  CryptoHasher: new (algorithm: "sha256" | "sha512" | "sha1" | "md5" | "blake2b256") => BunCryptoHasher;
}

declare var Bun: BunNamespace;

interface ImportMeta {
  readonly main: boolean;
  readonly dir: string;
  readonly file: string;
  readonly path: string;
}

