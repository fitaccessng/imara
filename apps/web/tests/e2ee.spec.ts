import { webcrypto } from "node:crypto";
import {
  CIPHERTEXT_CHUNK_SIZE,
  PLAINTEXT_CHUNK_SIZE,
  createBlindIndex,
  createFileVersion,
  createVault,
  decodeBase64Url,
  decodeHex,
  decryptFile,
  decryptFileContent,
  decryptMetadata,
  encodeBase64Url,
  encodeHex,
  encryptFile,
  encryptFileContent,
  encryptMetadata,
  exportRawVaultKey,
  exportRecipientPublicKey,
  generateRecipientKeyPair,
  generateVaultMaterial,
  importRawVaultKey,
  importRecipientPublicKey,
  recipientPublicKeyFingerprint,
  recoverVaultKey,
  unlockVaultKey,
  unwrapFileDek,
  unwrapFileKey,
  unwrapRecipientFileKey,
  unwrapShareFileKey,
  wrapFileKey,
  wrapFileKeyForRecipient,
  wrapFileKeyForShare,
} from "@imara/e2ee";

Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });

async function* fromBytes(bytes: Uint8Array, step = 512 * 1024): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < bytes.length; offset += step) {
    yield bytes.subarray(offset, Math.min(bytes.length, offset + step));
  }
}

async function collect(source: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of source) {
    chunks.push(chunk);
    size += chunk.length;
  }
  const result = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.length;
  }
  return result;
}

describe("@imara/e2ee protocol v1", () => {
  test("rejects a wrong recovery phrase", async () => {
    const vault = await createVault("vault-test");
    const otherVault = await createVault("other-vault");
    await expect(recoverVaultKey(otherVault.recoveryPhrase, vault.recoveryEnvelope)).rejects.toThrow();
    await expect(recoverVaultKey(vault.recoveryPhrase, vault.recoveryEnvelope)).resolves.toEqual(vault.vaultKey);
  });

  test("exposes stable vault, raw master-key, and wrapped file-key APIs", async () => {
    const material = await generateVaultMaterial("vault-stable");
    expect(material.recoveryPhrase.trim().split(/\s+/)).toHaveLength(24);
    const storedKey = exportRawVaultKey(material.masterKey);
    expect(importRawVaultKey(storedKey)).toEqual(material.masterKey);
    await expect(unlockVaultKey(material.recoveryPhrase, material.envelope)).resolves.toEqual(
      material.masterKey,
    );

    const fileKey = new Uint8Array(32).fill(17);
    const context = { vaultId: material.vaultId, opaqueFileId: "opaque-stable", fileVersion: 1 };
    const envelope = await wrapFileKey(material.masterKey, fileKey, context);
    await expect(unwrapFileKey(material.masterKey, envelope)).resolves.toEqual(fileKey);
  });

  test.each([0, PLAINTEXT_CHUNK_SIZE + 17])(
    "streams and roundtrips a %i byte file across protocol chunk boundaries",
    async (size) => {
      const vault = await createVault("vault-stream");
      const { dek, envelope } = await createFileVersion(vault.vaultKey, vault.vaultId, "opaque-1", 1);
      const input = new Uint8Array(size);
      for (let index = 0; index < input.length; index += 1) input[index] = index % 251;

      const ciphertextParts = [];
      for await (const part of encryptFileContent(fromBytes(input), envelope, dek, size)) {
        ciphertextParts.push(part);
      }
      expect(ciphertextParts.map((part) => part.index)).toEqual(
        size === 0 ? [] : [0, 1],
      );
      expect(ciphertextParts.every((part) => part.ciphertext.length <= CIPHERTEXT_CHUNK_SIZE)).toBe(true);

      const reopenedDek = await unwrapFileDek(vault.vaultKey, envelope);
      const output = await collect(decryptFileContent(fromBytesAsParts(ciphertextParts), envelope, reopenedDek, size));
      expect(output.byteLength).toBe(input.byteLength);
      expect(output.every((value, index) => value === input[index])).toBe(true);
    },
  );

  test("authenticates file AAD and ciphertext and enforces nonce-part indices", async () => {
    const vault = await createVault("vault-tamper");
    const { dek, envelope } = await createFileVersion(vault.vaultKey, vault.vaultId, "opaque-2", 4);
    const input = new Uint8Array([9, 8, 7]);
    const [part] = await collectEncrypted(encryptFileContent(fromBytes(input), envelope, dek, input.length));
    const changedContext = { ...envelope, opaqueFileId: "other-file" };
    await expect(collect(decryptFileContent(fromBytesAsParts([part]), changedContext, dek, input.length))).rejects.toThrow();
    const changedBytes = { ...part, ciphertext: new Uint8Array(part.ciphertext) };
    changedBytes.ciphertext[0] ^= 0x80;
    await expect(collect(decryptFileContent(fromBytesAsParts([changedBytes]), envelope, dek, input.length))).rejects.toThrow();
    await expect(collect(decryptFileContent(fromBytesAsParts([{ ...part, index: 1 }]), envelope, dek, input.length))).rejects.toThrow(/indices/);
    await expect(
      collect(
        decryptFileContent(
          fromBytesAsParts([part]),
          { ...envelope, noncePrefix: new Uint8Array(7) },
          dek,
          input.length,
        ),
      ),
    ).rejects.toThrow(/noncePrefix/);
    expect(() => decodeHex("0")).toThrow();
  });

  test("encrypts Blob input and decrypts concatenated ciphertext Blob", async () => {
    const vault = await generateVaultMaterial("vault-blob");
    const fileKey = new Uint8Array(32).fill(29);
    const envelope = await wrapFileKey(vault.masterKey, fileKey, {
      vaultId: vault.vaultId,
      opaqueFileId: "opaque-blob",
      fileVersion: 1,
    });
    const plaintext = new Uint8Array(PLAINTEXT_CHUNK_SIZE + 17).fill(42);
    const source = new Blob([plaintext]);
    const encryptedParts = await collectEncrypted(
      encryptFile(fileKey, envelope, source),
    );
    expect(encryptedParts.map((part) => part.index)).toEqual([0, 1]);
    const ciphertextBlob = new Blob(encryptedParts.map((part) => part.ciphertext));
    const reopened = await collect(
      decryptFile(fileKey, envelope, ciphertextBlob, plaintext.byteLength),
    );
    expect(reopened.byteLength).toBe(plaintext.byteLength);
    expect(reopened.every((value, index) => value === plaintext[index])).toBe(true);
  });

  test("encrypts metadata and wraps DEKs for share links and anonymous requests", async () => {
    const vault = await createVault("vault-envelopes");
    const { dek, envelope } = await createFileVersion(vault.vaultKey, vault.vaultId, "opaque-3", 2);
    const metadata = {
      originalName: "report.pdf",
      mimeType: "application/pdf",
      logicalSize: 13,
      fields: { folder: "private/folder", label: "tax" },
    };
    const encryptedMetadata = await encryptMetadata(dek, envelope, metadata);
    await expect(decryptMetadata(dek, encryptedMetadata)).resolves.toEqual(metadata);
    await expect(decryptMetadata(dek, { ...encryptedMetadata, opaqueFileId: "tampered" })).rejects.toThrow();

    const share = await wrapFileKeyForShare(dek, envelope);
    await expect(unwrapShareFileKey(share.shareKey, share.envelope)).resolves.toEqual(dek);
    await expect(unwrapShareFileKey(new Uint8Array(32), share.envelope)).rejects.toThrow();

    const recipient = await generateRecipientKeyPair();
    const rawPublicKey = await exportRecipientPublicKey(recipient.publicKey);
    const imported = await importRecipientPublicKey(rawPublicKey);
    const fingerprint = await recipientPublicKeyFingerprint(imported);
    const requestEnvelope = await wrapFileKeyForRecipient(dek, imported, "anonymous-upload:request-1");
    expect(requestEnvelope.recipientFingerprint).toBe(fingerprint);
    await expect(
      unwrapRecipientFileKey(requestEnvelope, recipient.privateKey, "anonymous-upload:request-1"),
    ).resolves.toEqual(dek);
    await expect(
      unwrapRecipientFileKey(requestEnvelope, recipient.privateKey, "other-request"),
    ).rejects.toThrow(/context/);
    await expect(
      unwrapRecipientFileKey(
        requestEnvelope,
        recipient.privateKey,
        "anonymous-upload:request-1",
        `sha256:${"0".repeat(64)}`,
      ),
    ).rejects.toThrow(/fingerprint/);
  });

  test("blind indices are deterministic; byte encodings are strict and lossless", async () => {
    const vault = await createVault("vault-index");
    const plain = new TextEncoder().encode("same plaintext");
    const first = await createBlindIndex(vault.vaultKey, vault.vaultId, plain);
    const second = await createBlindIndex(vault.vaultKey, vault.vaultId, plain);
    expect(first).toEqual(second);

    const bytes = new Uint8Array([0, 1, 127, 128, 255]);
    expect(decodeBase64Url(encodeBase64Url(bytes))).toEqual(bytes);
    expect(decodeHex(encodeHex(bytes))).toEqual(bytes);
    expect(() => decodeBase64Url("not+base64")).toThrow();
  });
});

async function* fromBytesAsParts(parts: { index: number; ciphertext: Uint8Array }[]): AsyncGenerator<{ index: number; ciphertext: Uint8Array }> {
  yield* parts;
}

async function collectEncrypted(
  source: AsyncIterable<{ index: number; ciphertext: Uint8Array }>,
): Promise<{ index: number; ciphertext: Uint8Array }[]> {
  const parts = [];
  for await (const part of source) parts.push(part);
  return parts;
}
