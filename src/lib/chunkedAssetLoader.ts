export interface ChunkedAssetPart {
  file: string;
  bytes: number;
  sha256: string;
}

export interface ChunkedAssetManifest {
  schemaVersion: 1;
  originalName: string;
  mimeType?: string;
  totalBytes: number;
  sha256: string;
  uncompressedSha256?: string;
  parts: ChunkedAssetPart[];
}

export interface ChunkedAssetProgress {
  loaded: number;
  total: number;
  partIndex: number;
  partCount: number;
}

export interface ChunkedAssetOptions {
  signal?: AbortSignal;
  onProgress?: (progress: ChunkedAssetProgress) => void;
  expectedBytes?: number;
  expectedSha256?: string;
  fetcher?: typeof fetch;
  cache?: RequestCache;
  credentials?: RequestCredentials;
  redirect?: RequestRedirect;
}

export type ChunkedAssetErrorCode = "fetch-failed" | "manifest-invalid" | "integrity-mismatch";

export class ChunkedAssetError extends Error {
  readonly code: ChunkedAssetErrorCode;

  constructor(message: string, code: ChunkedAssetErrorCode, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ChunkedAssetError";
    this.code = code;
  }
}

type ManifestFetchOptions = Pick<ChunkedAssetOptions, "signal" | "fetcher" | "cache" | "credentials" | "redirect">;

const SHA256_HEX = /^[0-9a-f]{64}$/;
const HEX_DIGITS = "0123456789abcdef";

function createAbortError(): DOMException {
  return new DOMException("The operation was aborted.", "AbortError");
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw createAbortError();
}

function isAbortError(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function assertSafeFileName(name: unknown, label: string): asserts name is string {
  if (typeof name !== "string" || name.length === 0 || name === "." || name === "..") {
    throw new ChunkedAssetError(`Invalid chunked asset manifest: ${label} must be a non-empty file name`, "manifest-invalid");
  }
  if (name.includes("/") || name.includes("\\") || name.includes("..") || name.includes("\0")) {
    throw new ChunkedAssetError(`Invalid chunked asset manifest: ${label} must not contain path separators or traversal segments`, "manifest-invalid");
  }
}

function assertSha256Hex(value: unknown, label: string): asserts value is string {
  if (typeof value !== "string" || !SHA256_HEX.test(value)) {
    throw new ChunkedAssetError(`Invalid chunked asset manifest: ${label} must be 64 lowercase hex characters`, "manifest-invalid");
  }
}

function assertPositiveSafeInteger(value: unknown, label: string): asserts value is number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value <= 0) {
    throw new ChunkedAssetError(`Invalid chunked asset manifest: ${label} must be a positive safe integer`, "manifest-invalid");
  }
}

export async function sha256Hex(data: ArrayBuffer | ArrayBufferView): Promise<string> {
  let source: BufferSource;
  if (data instanceof ArrayBuffer) {
    source = data;
  } else if (ArrayBuffer.isView(data)) {
    source = new Uint8Array(data.buffer, data.byteOffset, data.byteLength) as unknown as BufferSource;
  } else {
    source = data as unknown as BufferSource;
  }
  const digest = await globalThis.crypto.subtle.digest("SHA-256", source);
  const bytes = new Uint8Array(digest);
  let hex = "";
  for (const byte of bytes) hex += HEX_DIGITS[(byte >> 4) & 0x0f] + HEX_DIGITS[byte & 0x0f];
  return hex;
}

export function parseChunkedAssetManifest(raw: unknown): ChunkedAssetManifest {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ChunkedAssetError("Invalid chunked asset manifest: root must be an object", "manifest-invalid");
  }
  const record = raw as Record<string, unknown>;
  if (record.schemaVersion !== 1) {
    throw new ChunkedAssetError(`Invalid chunked asset manifest: unsupported schemaVersion ${JSON.stringify(record.schemaVersion)}`, "manifest-invalid");
  }
  assertSafeFileName(record.originalName, "originalName");
  if (record.mimeType !== undefined && typeof record.mimeType !== "string") {
    throw new ChunkedAssetError("Invalid chunked asset manifest: mimeType must be a string", "manifest-invalid");
  }
  assertPositiveSafeInteger(record.totalBytes, "totalBytes");
  assertSha256Hex(record.sha256, "sha256");
  if (record.uncompressedSha256 !== undefined) assertSha256Hex(record.uncompressedSha256, "uncompressedSha256");
  if (!Array.isArray(record.parts) || record.parts.length === 0) {
    throw new ChunkedAssetError("Invalid chunked asset manifest: parts must be a non-empty array", "manifest-invalid");
  }
  let declaredBytes = 0;
  const parts: ChunkedAssetPart[] = [];
  for (const [index, rawPart] of record.parts.entries()) {
    if (rawPart === null || typeof rawPart !== "object" || Array.isArray(rawPart)) {
      throw new ChunkedAssetError(`Invalid chunked asset manifest: parts[${index}] must be an object`, "manifest-invalid");
    }
    const partRecord = rawPart as Record<string, unknown>;
    assertSafeFileName(partRecord.file, `parts[${index}].file`);
    assertPositiveSafeInteger(partRecord.bytes, `parts[${index}].bytes`);
    assertSha256Hex(partRecord.sha256, `parts[${index}].sha256`);
    declaredBytes += partRecord.bytes;
    parts.push({ file: partRecord.file, bytes: partRecord.bytes, sha256: partRecord.sha256 });
  }
  if (declaredBytes !== record.totalBytes) {
    throw new ChunkedAssetError(
      `Invalid chunked asset manifest: parts bytes sum ${declaredBytes} does not match totalBytes ${record.totalBytes}`,
      "manifest-invalid",
    );
  }
  const manifest: ChunkedAssetManifest = {
    schemaVersion: 1,
    originalName: record.originalName,
    totalBytes: record.totalBytes,
    sha256: record.sha256,
    parts,
  };
  if (typeof record.mimeType === "string") manifest.mimeType = record.mimeType;
  if (typeof record.uncompressedSha256 === "string") manifest.uncompressedSha256 = record.uncompressedSha256;
  return manifest;
}

function resolveFetch(options: ManifestFetchOptions): typeof fetch {
  if (options.fetcher) return options.fetcher;
  return (input, init) => globalThis.fetch(input, init);
}

function requestInit(options: ManifestFetchOptions): RequestInit {
  return {
    signal: options.signal,
    cache: options.cache,
    credentials: options.credentials,
    redirect: options.redirect,
  };
}

async function request(url: string, options: ManifestFetchOptions): Promise<Response> {
  throwIfAborted(options.signal);
  const fetcher = resolveFetch(options);
  try {
    const response = await fetcher(url, requestInit(options));
    throwIfAborted(options.signal);
    if (!response.ok) {
      throw new ChunkedAssetError(`Failed to fetch ${url}: HTTP ${response.status}`, "fetch-failed");
    }
    return response;
  } catch (error) {
    if (error instanceof ChunkedAssetError) throw error;
    if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
    throw new ChunkedAssetError(`Failed to fetch ${url}: ${errorMessage(error)}`, "fetch-failed", { cause: error });
  }
}

function resolveBaseUrl(partsJsonUrl: string): URL {
  const location = (globalThis as { location?: { href?: string } }).location;
  return new URL(partsJsonUrl, typeof location?.href === "string" ? location.href : undefined);
}

async function cancelReader(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  try {
    await reader.cancel();
  } catch {
  }
  try {
    reader.releaseLock();
  } catch {
  }
}

export async function fetchChunkedAssetManifest(partsJsonUrl: string, options: ManifestFetchOptions = {}): Promise<ChunkedAssetManifest> {
  throwIfAborted(options.signal);
  let baseUrl: URL;
  try {
    baseUrl = resolveBaseUrl(partsJsonUrl);
  } catch (error) {
    throw new ChunkedAssetError(`Invalid manifest URL ${partsJsonUrl}: ${errorMessage(error)}`, "manifest-invalid", { cause: error });
  }
  const response = await request(baseUrl.href, options);
  throwIfAborted(options.signal);
  let raw: unknown;
  try {
    raw = await response.json();
  } catch (error) {
    if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
    throw new ChunkedAssetError(`Invalid chunked asset manifest JSON at ${baseUrl.href}: ${errorMessage(error)}`, "manifest-invalid", { cause: error });
  }
  throwIfAborted(options.signal);
  return parseChunkedAssetManifest(raw);
}

export async function fetchChunkedAssetBytes(
  partsJsonUrl: string,
  options: ChunkedAssetOptions = {},
): Promise<{ bytes: Uint8Array; manifest: ChunkedAssetManifest }> {
  throwIfAborted(options.signal);
  const baseUrl = resolveBaseUrl(partsJsonUrl);
  const manifest = await fetchChunkedAssetManifest(baseUrl.href, options);
  throwIfAborted(options.signal);

  if (options.expectedBytes !== undefined && options.expectedBytes !== manifest.totalBytes) {
    throw new ChunkedAssetError(
      `Chunked asset bytes mismatch: expected ${options.expectedBytes}, manifest declares ${manifest.totalBytes}`,
      "integrity-mismatch",
    );
  }
  if (options.expectedSha256 !== undefined && options.expectedSha256 !== manifest.sha256) {
    throw new ChunkedAssetError(
      `Chunked asset sha256 mismatch: expected ${options.expectedSha256}, manifest declares ${manifest.sha256}`,
      "integrity-mismatch",
    );
  }

  const output = new Uint8Array(manifest.totalBytes);
  let offset = 0;
  const partCount = manifest.parts.length;

  for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
    throwIfAborted(options.signal);
    const part = manifest.parts[partIndex];
    const partUrl = new URL(part.file, baseUrl).href;
    const response = await request(partUrl, options);
    const reader = response.body?.getReader();
    if (!reader) {
      throw new ChunkedAssetError(`Failed to read ${partUrl}: response body is missing`, "fetch-failed");
    }
    const partStart = offset;
    let partLoaded = 0;
    try {
      for (;;) {
        throwIfAborted(options.signal);
        const { done, value } = await reader.read();
        throwIfAborted(options.signal);
        if (done) break;
        if (!value || value.byteLength === 0) continue;
        if (partLoaded + value.byteLength > part.bytes) {
          await cancelReader(reader);
          throw new ChunkedAssetError(
            `Part ${part.file} exceeds declared ${part.bytes} bytes`,
            "integrity-mismatch",
          );
        }
        output.set(value, offset);
        offset += value.byteLength;
        partLoaded += value.byteLength;
        options.onProgress?.({
          loaded: offset,
          total: manifest.totalBytes,
          partIndex,
          partCount,
        });
      }
    } catch (error) {
      await cancelReader(reader);
      if (error instanceof ChunkedAssetError) throw error;
      if (isAbortError(error) || options.signal?.aborted) throw createAbortError();
      throw new ChunkedAssetError(`Failed to read part ${part.file}: ${errorMessage(error)}`, "fetch-failed", { cause: error });
    }
    try {
      reader.releaseLock();
    } catch {
    }
    if (partLoaded !== part.bytes) {
      throw new ChunkedAssetError(
        `Part ${part.file} truncated: expected ${part.bytes} bytes, received ${partLoaded}`,
        "integrity-mismatch",
      );
    }
    const partSha = await sha256Hex(output.subarray(partStart, partStart + part.bytes));
    if (partSha !== part.sha256) {
      throw new ChunkedAssetError(`Part ${part.file} SHA-256 mismatch`, "integrity-mismatch");
    }
  }

  if (offset !== manifest.totalBytes) {
    throw new ChunkedAssetError(
      `Chunked asset total bytes mismatch: expected ${manifest.totalBytes}, assembled ${offset}`,
      "integrity-mismatch",
    );
  }
  const sha256 = await sha256Hex(output);
  if (sha256 !== manifest.sha256) {
    throw new ChunkedAssetError(`Chunked asset SHA-256 mismatch: expected ${manifest.sha256}, actual ${sha256}`, "integrity-mismatch");
  }
  return { bytes: output, manifest };
}

export async function fetchChunkedAssetBlobUrl(
  partsJsonUrl: string,
  options: ChunkedAssetOptions & { mimeType?: string } = {},
): Promise<{ url: string; bytes: Uint8Array; manifest: ChunkedAssetManifest }> {
  const { bytes, manifest } = await fetchChunkedAssetBytes(partsJsonUrl, options);
  const type = options.mimeType ?? manifest.mimeType ?? "application/octet-stream";
  const url = URL.createObjectURL(new Blob([bytes as unknown as BlobPart], { type }));
  return { url, bytes, manifest };
}
