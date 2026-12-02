# `@imara/e2ee`

Versioned, client-side encryption primitives for personal-library data. This package uses WebCrypto for all cryptographic operations and `@scure/bip39` for English BIP-39 recovery phrases. It has no server, storage, OCR, or UI integration; it does not implement or claim any API endpoint contract.

## Protocol v1

- A vault has a random 32-byte key. A recovery phrase encodes independent random 256-bit BIP-39 entropy; HKDF-SHA-256 (salt: UTF-8 vault ID, domain-separated info) derives an AES-256-GCM key that wraps the vault key.
- Each file version gets an independently random 32-byte DEK, wrapped with the vault key. The envelope also carries a random 8-byte nonce prefix.
- Name, MIME type, logical size, and caller-supplied encrypted fields are JSON metadata encrypted with the DEK. Do not put plaintext metadata in server-visible fields.
- Content is a stream of AES-256-GCM parts. Maximum ciphertext part size is 8 MiB; thus maximum plaintext part size is 8 MiB minus the 16-byte GCM tag. Each 96-bit nonce is the 8-byte prefix followed by the big-endian uint32 part index. AAD binds protocol version, vault ID, opaque file ID, file version, and part index. Part indices must be consecutive from zero. Empty files have zero content parts.
- Share envelopes wrap a file-version DEK under a fresh random 32-byte share key. Put the key in a URL fragment (never a query or server request); fragments are not sent in HTTP requests. Anyone who obtains the fragment can decrypt that shared file version.
- Anonymous-request envelopes use an ephemeral P-256 ECDH key, HKDF-SHA-256, and AES-256-GCM to encrypt up to 1 MiB (normally a DEK, not file contents) to the recipient's public key. Upload file bytes encrypted independently with a DEK.
- Blind indices are HMAC-SHA-256 over a plaintext SHA-256 digest, keyed with a separately HKDF-derived vault key. They intentionally reveal equality of indexed plaintexts within a vault; avoid indexing low-entropy values unless that leakage is acceptable.

Use the streaming `encryptFileContent` and `decryptFileContent` generators with `Blob.stream()` or native chunk iterables so a large file is processed one part at a time. The caller must persist ciphertext parts and metadata envelopes unchanged for cross-device decryption. Keep vault keys, DEKs, recovery phrases, and share keys out of logs and analytics; this package never logs secrets.

## Stable client API

```ts
generateVaultMaterial(vaultId?: string): Promise<VaultMaterial>
unlockVaultKey(phrase: string, envelope: RecoveryEnvelope): Promise<MasterKey>
exportRawVaultKey(masterKey: MasterKey): Uint8Array
importRawVaultKey(rawMasterKey: Uint8Array): MasterKey
wrapFileKey(masterKey: MasterKey, fileKey: FileKey, context: FileKeyContext): Promise<FileKeyEnvelope>
unwrapFileKey(masterKey: MasterKey, envelope: FileKeyEnvelope): Promise<FileKey>
encryptMetadata(fileKey: FileKey, context: FileKeyContext, metadata: FileMetadata): Promise<EncryptedMetadata>
decryptMetadata(fileKey: FileKey, envelope: EncryptedMetadata): Promise<FileMetadata>
encryptFile(fileKey: FileKey, context: FileContentContext, source: FileSource, logicalSize?: number): AsyncGenerator<EncryptedChunk>
decryptFile(fileKey: FileKey, context: FileContentContext, source: EncryptedFileSource, logicalSize: number): AsyncGenerator<Uint8Array>
createBlindIndex(masterKey: MasterKey, vaultId: string, plaintext: Uint8Array): Promise<Uint8Array>
wrapFileKeyForShare(fileKey: FileKey, context: FileKeyContext): Promise<ShareKeyWrap>
unwrapShareFileKey(shareKey: Uint8Array, envelope: ShareKeyEnvelope): Promise<FileKey>
generateRecipientKeyPair(): Promise<CryptoKeyPair>
wrapFileKeyForRecipient(fileKey: FileKey, recipientPublicKey: CryptoKey, context: string): Promise<RecipientEnvelope>
unwrapRecipientFileKey(envelope: RecipientEnvelope, recipientPrivateKey: CryptoKey, expectedContext: string, expectedRecipientFingerprint?: string): Promise<FileKey>
```

`encryptFile` accepts a `Blob`, synchronous chunk iterable, or async chunk iterable. Blob ciphertext can be persisted as concatenated encrypted parts; `decryptFile` accepts that Blob or indexed chunk iterables. For chunk iterables, `logicalSize` is mandatory on encryption and decryption. The raw-key export/import helpers return independent copies for native secure-store adapters; callers remain responsible for secure storage and must never log those bytes.

The protocol is scoped to personal-library content, filenames, folders, MIME types, active/trash/version migration, and client-only OCR/search/organization. Workspace and event files are excluded. Application-level migration, API endpoints, server enforcement, and native secure-key storage are outside this package.
