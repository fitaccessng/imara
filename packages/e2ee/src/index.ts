import { entropyToMnemonic, mnemonicToEntropy } from "@scure/bip39";
import { wordlist } from "@scure/bip39/wordlists/english";

export const PROTOCOL_VERSION = 1 as const;
export const CIPHERTEXT_CHUNK_SIZE = 8 * 1024 * 1024;
export const GCM_TAG_SIZE = 16;
export const PLAINTEXT_CHUNK_SIZE = CIPHERTEXT_CHUNK_SIZE - GCM_TAG_SIZE;
export const MAX_PART_INDEX = 0xffff_ffff;

export type ProtocolVersion = typeof PROTOCOL_VERSION;
export type FileVersion = number;

const VAULT_KEY_SIZE = 32;
const AES_GCM_NONCE_SIZE = 12;
const PART_NONCE_PREFIX_SIZE = 8;
const HKDF_SALT_SIZE = 32;
const MAX_METADATA_SIZE = 1024 * 1024;
const SHARE_KEY_INFO = "imara/e2ee/v1/share-dek";
const RECOVERY_KEY_INFO = "imara/e2ee/v1/recovery-vault-key";
const BLIND_INDEX_KEY_INFO = "imara/e2ee/v1/blind-index-key";
const RECIPIENT_KEY_INFO = "imara/e2ee/v1/recipient-envelope";
const encoder = new TextEncoder();

export type VaultKey = Uint8Array;
export type MasterKey = VaultKey;
export type DataEncryptionKey = Uint8Array;
export type FileKey = DataEncryptionKey;

export type FileKeyContext = Pick<FileKeyEnvelope, "vaultId" | "opaqueFileId" | "fileVersion">;
export type FileContentContext = FileKeyContext & Pick<FileKeyEnvelope, "noncePrefix">;
export type FileSource = Blob | AsyncIterable<Uint8Array> | Iterable<Uint8Array>;
export type EncryptedFileSource = Blob | AsyncIterable<EncryptedChunk> | Iterable<EncryptedChunk>;

export interface AesGcmEnvelope {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

export interface RecoveryEnvelope extends AesGcmEnvelope {
  protocolVersion: ProtocolVersion;
  vaultId: string;
}

export interface VaultSetup {
  vaultId: string;
  vaultKey: VaultKey;
  recoveryPhrase: string;
  recoveryEnvelope: RecoveryEnvelope;
}

export interface VaultMaterial {
  vaultId: string;
  masterKey: MasterKey;
  recoveryPhrase: string;
  envelope: RecoveryEnvelope;
}

export interface FileKeyEnvelope {
  protocolVersion: ProtocolVersion;
  vaultId: string;
  opaqueFileId: string;
  fileVersion: FileVersion;
  noncePrefix: Uint8Array;
  wrappedDek: AesGcmEnvelope;
}

export interface EncryptedMetadata {
  protocolVersion: ProtocolVersion;
  vaultId: string;
  opaqueFileId: string;
  fileVersion: FileVersion;
  value: AesGcmEnvelope;
}

export interface FileMetadata {
  originalName: string;
  mimeType: string;
  logicalSize: number;
  fields?: Record<string, unknown>;
}

export interface EncryptedChunk {
  index: number;
  ciphertext: Uint8Array;
}

export interface ShareKeyEnvelope extends AesGcmEnvelope {
  protocolVersion: ProtocolVersion;
  vaultId: string;
  opaqueFileId: string;
  fileVersion: FileVersion;
}

export interface ShareKeyWrap {
  shareKey: Uint8Array;
  envelope: ShareKeyEnvelope;
}

export interface RecipientEnvelope {
  protocolVersion: ProtocolVersion;
  context: string;
  recipientFingerprint: string;
  ephemeralPublicKey: Uint8Array;
  hkdfSalt: Uint8Array;
  nonce: Uint8Array;
  ciphertext: Uint8Array;
}

function cryptoApi(): Crypto {
  const api = globalThis.crypto;
  if (!api?.subtle || !api.getRandomValues) {
    throw new Error("WebCrypto is required; no insecure fallback is available");
  }
  return api;
}

function toArrayBuffer(value: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(value.byteLength);
  new Uint8Array(buffer).set(value);
  return buffer;
}

function validateByteArray(value: Uint8Array, name: string, exactLength?: number): void {
  if (!(value instanceof Uint8Array)) throw new TypeError(`${name} must be a Uint8Array`);
  if (exactLength !== undefined && value.byteLength !== exactLength) {
    throw new RangeError(`${name} must be exactly ${exactLength} bytes`);
  }
}

function validateProtocolVersion(version: number): asserts version is typeof PROTOCOL_VERSION {
  if (version !== PROTOCOL_VERSION) throw new RangeError("Unsupported protocol version");
}

function validateIdentifier(value: string, name: string): void {
  if (typeof value !== "string" || value.length === 0 || encoder.encode(value).byteLength > 256) {
    throw new RangeError(`${name} must contain between 1 and 256 UTF-8 bytes`);
  }
}

function validateFileVersion(version: number): void {
  if (!Number.isSafeInteger(version) || version < 1) {
    throw new RangeError("fileVersion must be a positive safe integer");
  }
}

function validateLogicalSize(size: number): void {
  if (!Number.isSafeInteger(size) || size < 0) {
    throw new RangeError("logicalSize must be a non-negative safe integer");
  }
}

function contextAad(domain: string, values: Record<string, string | number>): Uint8Array {
  return encoder.encode(JSON.stringify({ domain, protocolVersion: PROTOCOL_VERSION, ...values }));
}

function randomBytes(length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 1 || length > 65536) {
    throw new RangeError("Random byte length must be between 1 and 65536");
  }
  return cryptoApi().getRandomValues(new Uint8Array(length));
}

async function importAesKey(rawKey: Uint8Array): Promise<CryptoKey> {
  validateByteArray(rawKey, "AES key", VAULT_KEY_SIZE);
  return cryptoApi().subtle.importKey("raw", toArrayBuffer(rawKey), "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function aesGcmEncrypt(
  key: CryptoKey,
  nonce: Uint8Array,
  plaintext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  validateByteArray(nonce, "nonce", AES_GCM_NONCE_SIZE);
  const result = await cryptoApi().subtle.encrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(plaintext),
  );
  return new Uint8Array(result);
}

async function aesGcmDecrypt(
  key: CryptoKey,
  nonce: Uint8Array,
  ciphertext: Uint8Array,
  aad: Uint8Array,
): Promise<Uint8Array> {
  validateByteArray(nonce, "nonce", AES_GCM_NONCE_SIZE);
  if (ciphertext.byteLength < GCM_TAG_SIZE) throw new RangeError("Ciphertext is shorter than its GCM tag");
  const result = await cryptoApi().subtle.decrypt(
    {
      name: "AES-GCM",
      iv: toArrayBuffer(nonce),
      additionalData: toArrayBuffer(aad),
      tagLength: 128,
    },
    key,
    toArrayBuffer(ciphertext),
  );
  return new Uint8Array(result);
}

async function deriveHkdfKey(
  inputKey: Uint8Array,
  salt: Uint8Array,
  info: string,
  algorithm: "AES-GCM" | "HMAC",
): Promise<CryptoKey> {
  const crypto = cryptoApi();
  const material = await crypto.subtle.importKey("raw", toArrayBuffer(inputKey), "HKDF", false, ["deriveKey"]);
  const derived = await crypto.subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: toArrayBuffer(salt),
      info: toArrayBuffer(encoder.encode(info)),
    },
    material,
    algorithm === "AES-GCM"
      ? { name: "AES-GCM", length: 256 }
      : { name: "HMAC", hash: "SHA-256", length: 256 },
    false,
    algorithm === "AES-GCM" ? ["encrypt", "decrypt"] : ["sign"],
  );
  return derived;
}

function validateFileContext(vaultId: string, opaqueFileId: string, fileVersion: number): void {
  validateIdentifier(vaultId, "vaultId");
  validateIdentifier(opaqueFileId, "opaqueFileId");
  validateFileVersion(fileVersion);
}

function fileContextAad(domain: string, vaultId: string, opaqueFileId: string, fileVersion: number, index?: number) {
  return contextAad(domain, {
    vaultId,
    opaqueFileId,
    fileVersion,
    ...(index === undefined ? {} : { index }),
  });
}

function partNonce(prefix: Uint8Array, index: number): Uint8Array {
  validateByteArray(prefix, "noncePrefix", PART_NONCE_PREFIX_SIZE);
  if (!Number.isSafeInteger(index) || index < 0 || index > MAX_PART_INDEX) {
    throw new RangeError(`part index must be between 0 and ${MAX_PART_INDEX}`);
  }
  const nonce = new Uint8Array(AES_GCM_NONCE_SIZE);
  nonce.set(prefix);
  new DataView(nonce.buffer).setUint32(PART_NONCE_PREFIX_SIZE, index, false);
  return nonce;
}

export function generateVaultId(): string {
  return encodeBase64Url(randomBytes(16));
}

export async function createVault(vaultId = generateVaultId()): Promise<VaultSetup> {
  validateIdentifier(vaultId, "vaultId");
  const entropy = randomBytes(32);
  const recoveryPhrase = entropyToMnemonic(entropy, wordlist);
  const vaultKey = randomBytes(VAULT_KEY_SIZE);
  const key = await deriveHkdfKey(entropy, encoder.encode(vaultId), RECOVERY_KEY_INFO, "AES-GCM");
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const ciphertext = await aesGcmEncrypt(
    key,
    nonce,
    vaultKey,
    contextAad("recovery-envelope", { vaultId }),
  );
  return {
    vaultId,
    vaultKey,
    recoveryPhrase,
    recoveryEnvelope: { protocolVersion: PROTOCOL_VERSION, vaultId, nonce, ciphertext },
  };
}

export async function generateVaultMaterial(vaultId?: string): Promise<VaultMaterial> {
  const setup = await createVault(vaultId);
  return {
    vaultId: setup.vaultId,
    masterKey: setup.vaultKey,
    recoveryPhrase: setup.recoveryPhrase,
    envelope: setup.recoveryEnvelope,
  };
}

export async function recoverVaultKey(
  recoveryPhrase: string,
  envelope: RecoveryEnvelope,
): Promise<VaultKey> {
  validateProtocolVersion(envelope.protocolVersion);
  validateIdentifier(envelope.vaultId, "vaultId");
  validateByteArray(envelope.nonce, "recovery nonce", AES_GCM_NONCE_SIZE);
  if (envelope.ciphertext.byteLength !== VAULT_KEY_SIZE + GCM_TAG_SIZE) {
    throw new RangeError("Recovery envelope has an invalid ciphertext size");
  }
  let entropy: Uint8Array;
  try {
    entropy = mnemonicToEntropy(recoveryPhrase.trim().split(/\s+/).join(" "), wordlist);
  } catch {
    throw new Error("Invalid recovery phrase");
  }
  validateByteArray(entropy, "recovery entropy", 32);
  const key = await deriveHkdfKey(entropy, encoder.encode(envelope.vaultId), RECOVERY_KEY_INFO, "AES-GCM");
  return aesGcmDecrypt(
    key,
    envelope.nonce,
    envelope.ciphertext,
    contextAad("recovery-envelope", { vaultId: envelope.vaultId }),
  );
}

export async function unlockVaultKey(phrase: string, envelope: RecoveryEnvelope): Promise<MasterKey> {
  return recoverVaultKey(phrase, envelope);
}

export function exportRawVaultKey(masterKey: MasterKey): Uint8Array {
  validateByteArray(masterKey, "masterKey", VAULT_KEY_SIZE);
  return new Uint8Array(masterKey);
}

export function importRawVaultKey(rawMasterKey: Uint8Array): MasterKey {
  validateByteArray(rawMasterKey, "rawMasterKey", VAULT_KEY_SIZE);
  return new Uint8Array(rawMasterKey);
}

export async function wrapFileKey(
  masterKey: MasterKey,
  fileKey: FileKey,
  context: FileKeyContext,
): Promise<FileKeyEnvelope> {
  validateByteArray(masterKey, "masterKey", VAULT_KEY_SIZE);
  validateByteArray(fileKey, "fileKey", VAULT_KEY_SIZE);
  validateFileContext(context.vaultId, context.opaqueFileId, context.fileVersion);
  const noncePrefix = randomBytes(PART_NONCE_PREFIX_SIZE);
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const key = await importAesKey(masterKey);
  const ciphertext = await aesGcmEncrypt(
    key,
    nonce,
    fileKey,
    fileContextAad(
      "file-dek-wrap",
      context.vaultId,
      context.opaqueFileId,
      context.fileVersion,
    ),
  );
  return {
    protocolVersion: PROTOCOL_VERSION,
    ...context,
    noncePrefix,
    wrappedDek: { nonce, ciphertext },
  };
}

export async function createFileVersion(
  vaultKey: VaultKey,
  vaultId: string,
  opaqueFileId: string,
  fileVersion: number,
): Promise<{ dek: DataEncryptionKey; envelope: FileKeyEnvelope }> {
  const dek = randomBytes(VAULT_KEY_SIZE);
  return {
    dek,
    envelope: await wrapFileKey(vaultKey, dek, { vaultId, opaqueFileId, fileVersion }),
  };
}

export async function unwrapFileDek(vaultKey: VaultKey, envelope: FileKeyEnvelope): Promise<DataEncryptionKey> {
  validateByteArray(vaultKey, "vaultKey", VAULT_KEY_SIZE);
  validateProtocolVersion(envelope.protocolVersion);
  validateFileContext(envelope.vaultId, envelope.opaqueFileId, envelope.fileVersion);
  validateByteArray(envelope.noncePrefix, "noncePrefix", PART_NONCE_PREFIX_SIZE);
  validateByteArray(envelope.wrappedDek.nonce, "DEK wrap nonce", AES_GCM_NONCE_SIZE);
  if (envelope.wrappedDek.ciphertext.byteLength !== VAULT_KEY_SIZE + GCM_TAG_SIZE) {
    throw new RangeError("Wrapped DEK has an invalid ciphertext size");
  }
  const key = await importAesKey(vaultKey);
  return aesGcmDecrypt(
    key,
    envelope.wrappedDek.nonce,
    envelope.wrappedDek.ciphertext,
    fileContextAad("file-dek-wrap", envelope.vaultId, envelope.opaqueFileId, envelope.fileVersion),
  );
}

export async function unwrapFileKey(masterKey: MasterKey, envelope: FileKeyEnvelope): Promise<FileKey> {
  return unwrapFileDek(masterKey, envelope);
}

export async function encryptMetadata(
  dek: DataEncryptionKey,
  context: FileKeyContext,
  metadata: FileMetadata,
): Promise<EncryptedMetadata> {
  validateByteArray(dek, "dek", VAULT_KEY_SIZE);
  validateFileContext(context.vaultId, context.opaqueFileId, context.fileVersion);
  validateLogicalSize(metadata.logicalSize);
  if (typeof metadata.originalName !== "string" || typeof metadata.mimeType !== "string") {
    throw new TypeError("Metadata name and MIME type must be strings");
  }
  const serialized = encoder.encode(JSON.stringify(metadata));
  if (serialized.byteLength > MAX_METADATA_SIZE) {
    throw new RangeError("Encrypted metadata exceeds 1 MiB");
  }
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const key = await importAesKey(dek);
  const ciphertext = await aesGcmEncrypt(
    key,
    nonce,
    serialized,
    fileContextAad("file-metadata", context.vaultId, context.opaqueFileId, context.fileVersion),
  );
  return {
    protocolVersion: PROTOCOL_VERSION,
    ...context,
    value: { nonce, ciphertext },
  };
}

export async function decryptMetadata(
  dek: DataEncryptionKey,
  envelope: EncryptedMetadata,
): Promise<FileMetadata> {
  validateByteArray(dek, "dek", VAULT_KEY_SIZE);
  validateProtocolVersion(envelope.protocolVersion);
  validateFileContext(envelope.vaultId, envelope.opaqueFileId, envelope.fileVersion);
  validateByteArray(envelope.value.nonce, "metadata nonce", AES_GCM_NONCE_SIZE);
  validateByteArray(envelope.value.ciphertext, "metadata ciphertext");
  if (envelope.value.ciphertext.byteLength > MAX_METADATA_SIZE + GCM_TAG_SIZE) {
    throw new RangeError("Encrypted metadata exceeds 1 MiB");
  }
  const key = await importAesKey(dek);
  const plaintext = await aesGcmDecrypt(
    key,
    envelope.value.nonce,
    envelope.value.ciphertext,
    fileContextAad("file-metadata", envelope.vaultId, envelope.opaqueFileId, envelope.fileVersion),
  );
  const value: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(plaintext));
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new TypeError("Decrypted metadata is not an object");
  }
  const metadata = value as Partial<FileMetadata>;
  if (typeof metadata.originalName !== "string" || typeof metadata.mimeType !== "string") {
    throw new TypeError("Decrypted metadata is missing its name or MIME type");
  }
  validateLogicalSize(metadata.logicalSize as number);
  return metadata as FileMetadata;
}

async function* plaintextChunks(
  source: AsyncIterable<Uint8Array>,
  expectedSize: number,
): AsyncGenerator<Uint8Array> {
  validateLogicalSize(expectedSize);
  const buffer = new Uint8Array(PLAINTEXT_CHUNK_SIZE);
  let used = 0;
  let total = 0;
  for await (const input of source) {
    validateByteArray(input, "plaintext part");
    for (let offset = 0; offset < input.byteLength;) {
      const count = Math.min(PLAINTEXT_CHUNK_SIZE - used, input.byteLength - offset);
      buffer.set(input.subarray(offset, offset + count), used);
      used += count;
      offset += count;
      total += count;
      if (total > expectedSize) throw new RangeError("Plaintext exceeds logicalSize");
      if (used === PLAINTEXT_CHUNK_SIZE) {
        yield buffer.slice(0, used);
        used = 0;
      }
    }
  }
  if (used > 0) yield buffer.slice(0, used);
  if (total !== expectedSize) throw new RangeError("Plaintext length does not match logicalSize");
}

export async function* encryptFileContent(
  source: AsyncIterable<Uint8Array>,
  context: FileContentContext,
  dek: DataEncryptionKey,
  logicalSize: number,
): AsyncGenerator<EncryptedChunk> {
  validateByteArray(dek, "dek", VAULT_KEY_SIZE);
  validateFileContext(context.vaultId, context.opaqueFileId, context.fileVersion);
  validateByteArray(context.noncePrefix, "noncePrefix", PART_NONCE_PREFIX_SIZE);
  validateLogicalSize(logicalSize);
  const key = await importAesKey(dek);
  let index = 0;
  for await (const plaintext of plaintextChunks(source, logicalSize)) {
    if (index > MAX_PART_INDEX) throw new RangeError("File exceeds the maximum chunk index");
    const ciphertext = await aesGcmEncrypt(
      key,
      partNonce(context.noncePrefix, index),
      plaintext,
      fileContextAad("file-content", context.vaultId, context.opaqueFileId, context.fileVersion, index),
    );
    if (ciphertext.byteLength > CIPHERTEXT_CHUNK_SIZE) {
      throw new RangeError("Encrypted part exceeds the protocol chunk size");
    }
    yield { index, ciphertext };
    index += 1;
  }
  const expectedParts = Math.ceil(logicalSize / PLAINTEXT_CHUNK_SIZE);
  if (index !== expectedParts) throw new RangeError("Encrypted part count does not match logicalSize");
}

export async function* decryptFileContent(
  parts: AsyncIterable<EncryptedChunk>,
  context: FileContentContext,
  dek: DataEncryptionKey,
  logicalSize: number,
): AsyncGenerator<Uint8Array> {
  validateByteArray(dek, "dek", VAULT_KEY_SIZE);
  validateFileContext(context.vaultId, context.opaqueFileId, context.fileVersion);
  validateByteArray(context.noncePrefix, "noncePrefix", PART_NONCE_PREFIX_SIZE);
  validateLogicalSize(logicalSize);
  const key = await importAesKey(dek);
  const expectedParts = Math.ceil(logicalSize / PLAINTEXT_CHUNK_SIZE);
  let index = 0;
  let total = 0;
  for await (const part of parts) {
    if (index >= expectedParts) throw new RangeError("Ciphertext contains more parts than logicalSize");
    if (!part || part.index !== index) throw new RangeError("Ciphertext part indices must be consecutive from zero");
    const expectedPlaintextSize = Math.min(PLAINTEXT_CHUNK_SIZE, logicalSize - total);
    if (part.ciphertext.byteLength !== expectedPlaintextSize + GCM_TAG_SIZE) {
      throw new RangeError("Ciphertext part has an invalid size");
    }
    const plaintext = await aesGcmDecrypt(
      key,
      partNonce(context.noncePrefix, index),
      part.ciphertext,
      fileContextAad("file-content", context.vaultId, context.opaqueFileId, context.fileVersion, index),
    );
    total += plaintext.byteLength;
    yield plaintext;
    index += 1;
  }
  if (index !== expectedParts || total !== logicalSize) {
    throw new RangeError("Ciphertext part count does not match logicalSize");
  }
}

async function* toAsyncIterable<T>(source: AsyncIterable<T> | Iterable<T>): AsyncGenerator<T> {
  if (typeof (source as AsyncIterable<T>)[Symbol.asyncIterator] === "function") {
    yield* source as AsyncIterable<T>;
  } else {
    yield* source as Iterable<T>;
  }
}

function isBlob(source: Blob | AsyncIterable<unknown> | Iterable<unknown>): source is Blob {
  return typeof Blob !== "undefined" && source instanceof Blob;
}

async function* blobBytes(blob: Blob): AsyncGenerator<Uint8Array> {
  const reader = blob.stream().getReader();
  let completed = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        completed = true;
        break;
      }
      if (value.byteLength > 0) yield value;
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function expectedEncryptedFileSize(logicalSize: number): { partCount: number; ciphertextSize: number } {
  validateLogicalSize(logicalSize);
  const partCount = Math.ceil(logicalSize / PLAINTEXT_CHUNK_SIZE);
  const ciphertextSize = logicalSize + partCount * GCM_TAG_SIZE;
  if (!Number.isSafeInteger(ciphertextSize)) {
    throw new RangeError("Encrypted file size exceeds the safe integer range");
  }
  return { partCount, ciphertextSize };
}

async function* blobCiphertextParts(blob: Blob, logicalSize: number): AsyncGenerator<EncryptedChunk> {
  const { partCount, ciphertextSize } = expectedEncryptedFileSize(logicalSize);
  if (blob.size !== ciphertextSize) {
    throw new RangeError("Ciphertext Blob size does not match logicalSize and the protocol tags");
  }
  let offset = 0;
  let remaining = logicalSize;
  for (let index = 0; index < partCount; index += 1) {
    const plaintextSize = Math.min(PLAINTEXT_CHUNK_SIZE, remaining);
    const partSize = plaintextSize + GCM_TAG_SIZE;
    const ciphertext = new Uint8Array(await blob.slice(offset, offset + partSize).arrayBuffer());
    yield { index, ciphertext };
    offset += partSize;
    remaining -= plaintextSize;
  }
}

export async function* encryptFile(
  fileKey: FileKey,
  context: FileContentContext,
  source: FileSource,
  logicalSize?: number,
): AsyncGenerator<EncryptedChunk> {
  const isBlobSource = isBlob(source);
  const size = isBlobSource ? source.size : logicalSize;
  if (size === undefined) throw new RangeError("logicalSize is required for chunk-stream input");
  if (isBlobSource && logicalSize !== undefined && logicalSize !== source.size) {
    throw new RangeError("logicalSize must match the source Blob size");
  }
  const chunks = isBlobSource ? blobBytes(source) : toAsyncIterable(source);
  yield* encryptFileContent(chunks, context, fileKey, size);
}

export async function* decryptFile(
  fileKey: FileKey,
  context: FileContentContext,
  source: EncryptedFileSource,
  logicalSize: number,
): AsyncGenerator<Uint8Array> {
  const parts = isBlob(source) ? blobCiphertextParts(source, logicalSize) : toAsyncIterable(source);
  yield* decryptFileContent(parts, context, fileKey, logicalSize);
}

export async function createShareKeyWrap(
  dek: DataEncryptionKey,
  context: Pick<FileKeyEnvelope, "vaultId" | "opaqueFileId" | "fileVersion">,
): Promise<ShareKeyWrap> {
  validateByteArray(dek, "dek", VAULT_KEY_SIZE);
  validateFileContext(context.vaultId, context.opaqueFileId, context.fileVersion);
  const shareKey = randomBytes(VAULT_KEY_SIZE);
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const key = await importAesKey(shareKey);
  const ciphertext = await aesGcmEncrypt(
    key,
    nonce,
    dek,
    fileContextAad("share-dek-wrap", context.vaultId, context.opaqueFileId, context.fileVersion),
  );
  return {
    shareKey,
    envelope: { protocolVersion: PROTOCOL_VERSION, ...context, nonce, ciphertext },
  };
}

export async function unwrapShareKey(
  shareKey: Uint8Array,
  envelope: ShareKeyEnvelope,
): Promise<DataEncryptionKey> {
  validateByteArray(shareKey, "shareKey", VAULT_KEY_SIZE);
  validateProtocolVersion(envelope.protocolVersion);
  validateFileContext(envelope.vaultId, envelope.opaqueFileId, envelope.fileVersion);
  validateByteArray(envelope.nonce, "share nonce", AES_GCM_NONCE_SIZE);
  if (envelope.ciphertext.byteLength !== VAULT_KEY_SIZE + GCM_TAG_SIZE) {
    throw new RangeError("Share envelope has an invalid ciphertext size");
  }
  return aesGcmDecrypt(
    await importAesKey(shareKey),
    envelope.nonce,
    envelope.ciphertext,
    fileContextAad("share-dek-wrap", envelope.vaultId, envelope.opaqueFileId, envelope.fileVersion),
  );
}

export async function wrapFileKeyForShare(
  fileKey: FileKey,
  context: FileKeyContext,
): Promise<ShareKeyWrap> {
  return createShareKeyWrap(fileKey, context);
}

export async function unwrapShareFileKey(
  shareKey: Uint8Array,
  envelope: ShareKeyEnvelope,
): Promise<FileKey> {
  return unwrapShareKey(shareKey, envelope);
}

export async function generateRecipientKeyPair(): Promise<CryptoKeyPair> {
  const crypto = cryptoApi();
  const generated = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const privateJwk = await crypto.subtle.exportKey("jwk", generated.privateKey);
  const publicKeyBytes = await exportRecipientPublicKey(generated.publicKey);
  const publicKey = await importRecipientPublicKey(publicKeyBytes);
  const privateKey = await crypto.subtle.importKey(
    "jwk",
    privateJwk,
    { name: "ECDH", namedCurve: "P-256" },
    false,
    ["deriveBits"],
  );
  return { publicKey, privateKey };
}

export async function exportRecipientPublicKey(publicKey: CryptoKey): Promise<Uint8Array> {
  if (
    publicKey.type !== "public" ||
    publicKey.algorithm.name !== "ECDH" ||
    (publicKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256"
  ) {
    throw new TypeError("Expected a P-256 ECDH public key");
  }
  return new Uint8Array(await cryptoApi().subtle.exportKey("raw", publicKey));
}

export async function importRecipientPublicKey(rawPublicKey: Uint8Array): Promise<CryptoKey> {
  validateByteArray(rawPublicKey, "recipient public key", 65);
  if (rawPublicKey[0] !== 0x04) throw new TypeError("Recipient public key must be an uncompressed P-256 point");
  return cryptoApi().subtle.importKey(
    "raw",
    toArrayBuffer(rawPublicKey),
    { name: "ECDH", namedCurve: "P-256" },
    true,
    [],
  );
}

export async function recipientPublicKeyFingerprint(publicKey: CryptoKey | Uint8Array): Promise<string> {
  const raw = publicKey instanceof Uint8Array ? publicKey : await exportRecipientPublicKey(publicKey);
  validateByteArray(raw, "recipient public key", 65);
  if (raw[0] !== 0x04) throw new TypeError("Recipient public key must be an uncompressed P-256 point");
  const digest = new Uint8Array(await cryptoApi().subtle.digest("SHA-256", toArrayBuffer(raw)));
  return `sha256:${encodeHex(digest)}`;
}

export async function encryptForRecipient(
  plaintext: Uint8Array,
  recipientPublicKey: CryptoKey,
  context: string,
): Promise<RecipientEnvelope> {
  validateByteArray(plaintext, "recipient plaintext");
  if (plaintext.byteLength > 1024 * 1024) throw new RangeError("Recipient envelope payload exceeds 1 MiB");
  validateIdentifier(context, "context");
  if (
    recipientPublicKey.type !== "public" ||
    recipientPublicKey.algorithm.name !== "ECDH" ||
    (recipientPublicKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256"
  ) {
    throw new TypeError("Expected a P-256 ECDH recipient public key");
  }
  const crypto = cryptoApi();
  const ephemeral = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const ephemeralPublicKey = await exportRecipientPublicKey(ephemeral.publicKey);
  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits({ name: "ECDH", public: recipientPublicKey }, ephemeral.privateKey, 256),
  );
  const hkdfSalt = randomBytes(HKDF_SALT_SIZE);
  const key = await deriveHkdfKey(sharedSecret, hkdfSalt, `${RECIPIENT_KEY_INFO}:${context}`, "AES-GCM");
  const nonce = randomBytes(AES_GCM_NONCE_SIZE);
  const recipientFingerprint = await recipientPublicKeyFingerprint(recipientPublicKey);
  const ciphertext = await aesGcmEncrypt(
    key,
    nonce,
    plaintext,
    contextAad("recipient-envelope", { context, recipientFingerprint }),
  );
  return {
    protocolVersion: PROTOCOL_VERSION,
    context,
    recipientFingerprint,
    ephemeralPublicKey,
    hkdfSalt,
    nonce,
    ciphertext,
  };
}

export async function decryptFromRecipient(
  envelope: RecipientEnvelope,
  recipientPrivateKey: CryptoKey,
  expectedContext: string,
  expectedRecipientFingerprint?: string,
): Promise<Uint8Array> {
  validateProtocolVersion(envelope.protocolVersion);
  validateIdentifier(expectedContext, "context");
  if (envelope.context !== expectedContext) throw new Error("Recipient envelope context mismatch");
  if (
    recipientPrivateKey.type !== "private" ||
    recipientPrivateKey.algorithm.name !== "ECDH" ||
    (recipientPrivateKey.algorithm as EcKeyAlgorithm).namedCurve !== "P-256"
  ) {
    throw new TypeError("Expected a P-256 ECDH recipient private key");
  }
  validateByteArray(envelope.ephemeralPublicKey, "ephemeral public key", 65);
  validateByteArray(envelope.hkdfSalt, "HKDF salt", HKDF_SALT_SIZE);
  validateByteArray(envelope.nonce, "recipient nonce", AES_GCM_NONCE_SIZE);
  if (envelope.ciphertext.byteLength > 1024 * 1024 + GCM_TAG_SIZE) {
    throw new RangeError("Recipient envelope payload exceeds 1 MiB");
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(envelope.recipientFingerprint)) {
    throw new TypeError("Recipient fingerprint is malformed");
  }
  if (
    expectedRecipientFingerprint !== undefined &&
    envelope.recipientFingerprint !== expectedRecipientFingerprint
  ) {
    throw new Error("Recipient public-key fingerprint mismatch");
  }
  const ephemeralPublicKey = await importRecipientPublicKey(envelope.ephemeralPublicKey);
  const sharedSecret = new Uint8Array(
    await cryptoApi().subtle.deriveBits(
      { name: "ECDH", public: ephemeralPublicKey },
      recipientPrivateKey,
      256,
    ),
  );
  const key = await deriveHkdfKey(
    sharedSecret,
    envelope.hkdfSalt,
    `${RECIPIENT_KEY_INFO}:${expectedContext}`,
    "AES-GCM",
  );
  return aesGcmDecrypt(
    key,
    envelope.nonce,
    envelope.ciphertext,
    contextAad("recipient-envelope", {
      context: expectedContext,
      recipientFingerprint: envelope.recipientFingerprint,
    }),
  );
}

export async function wrapFileKeyForRecipient(
  fileKey: FileKey,
  recipientPublicKey: CryptoKey,
  context: string,
): Promise<RecipientEnvelope> {
  validateByteArray(fileKey, "fileKey", VAULT_KEY_SIZE);
  return encryptForRecipient(fileKey, recipientPublicKey, context);
}

export async function unwrapRecipientFileKey(
  envelope: RecipientEnvelope,
  recipientPrivateKey: CryptoKey,
  expectedContext: string,
  expectedRecipientFingerprint?: string,
): Promise<FileKey> {
  const fileKey = await decryptFromRecipient(
    envelope,
    recipientPrivateKey,
    expectedContext,
    expectedRecipientFingerprint,
  );
  validateByteArray(fileKey, "decrypted fileKey", VAULT_KEY_SIZE);
  return fileKey;
}

export async function createBlindIndexFromSha256(
  vaultKey: VaultKey,
  vaultId: string,
  plaintextSha256: Uint8Array,
): Promise<Uint8Array> {
  validateByteArray(vaultKey, "vaultKey", VAULT_KEY_SIZE);
  validateIdentifier(vaultId, "vaultId");
  validateByteArray(plaintextSha256, "plaintext SHA-256 digest", 32);
  const key = await deriveHkdfKey(
    vaultKey,
    encoder.encode(vaultId),
    BLIND_INDEX_KEY_INFO,
    "HMAC",
  );
  return new Uint8Array(await cryptoApi().subtle.sign("HMAC", key, toArrayBuffer(plaintextSha256)));
}

export async function createBlindIndex(
  vaultKey: MasterKey,
  vaultId: string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  validateByteArray(plaintext, "plaintext");
  const digest = new Uint8Array(await cryptoApi().subtle.digest("SHA-256", toArrayBuffer(plaintext)));
  return createBlindIndexFromSha256(vaultKey, vaultId, digest);
}

export function encodeBase64Url(bytes: Uint8Array): string {
  validateByteArray(bytes, "bytes");
  let binary = "";
  const blockSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += blockSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + blockSize));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function decodeBase64Url(value: string): Uint8Array {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]*$/.test(value) || value.length % 4 === 1) {
    throw new TypeError("Invalid unpadded base64url value");
  }
  const base64 = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  if (encodeBase64Url(bytes) !== value) throw new TypeError("Non-canonical base64url value");
  return bytes;
}

export function encodeHex(bytes: Uint8Array): string {
  validateByteArray(bytes, "bytes");
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function decodeHex(value: string): Uint8Array {
  if (typeof value !== "string" || value.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(value)) {
    throw new TypeError("Invalid hexadecimal value");
  }
  const bytes = new Uint8Array(value.length / 2);
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16);
  }
  return bytes;
}
