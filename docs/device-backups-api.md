# Mobile device-backup API

The mobile camera-roll/document backup API is separate from `/files/backup` (the legacy chunked upload flow) and `/files/backups` (cloud-file backup snapshots). It authenticates through the normal session cookie/token guards and scopes every lookup to the authenticated account.

Uploads become ordinary personal `StoredFile` records and are written through `StorageService.upload`, so plan file-size limits, account quota reservations, and the configured file object store remain authoritative. There is no separate device-backup object store. The existing encrypted-vault plaintext guard also applies.

## Upload one asset

`POST /api/v1/files/device-backups/assets` (`multipart/form-data`, one `file` part; max 500 MiB subject to the account plan). Required text fields:

| Field | Meaning |
|---|---|
| `deviceId` | Stable, client-generated device identifier (1–128 safe characters). |
| `platform` | `ANDROID` or `IOS`. |
| `sourceAssetId` | Stable platform asset identifier (up to 255 characters). |
| `originalName` | Original filename, not a local path. |
| `mimeType` | Declared media type. |
| `sizeBytes` | Exact decimal byte size; must match the received file. |
| `sha256` | SHA-256 hex digest of the complete file; verified by the API. |
| `category` | Device asset kind (`PHOTO`, `VIDEO`, `DOCUMENT`, `AUDIO`, `OTHER`). |
| `metadata` | Optional JSON object string (maximum 16 KiB). |

Returns the standard safe upload result (`id`, `name`, `originalName`, `mimeType`, `sizeBytes`, `folderId`, `createdAt`, `initialContentDraft`) plus `deduplicated` boolean. Repeating an already completed `(account, deviceId, platform, sourceAssetId)` upload with identical checksum, size, filename, MIME type, and category returns the same StoredFile; changed identity metadata/content for that source id is `409 Conflict`. While another request is registering it, retries receive `409`; retry after an interrupted request is allowed once its upload claim becomes stale (one hour). Matching account checksums attach the source asset to an existing ready personal StoredFile without consuming quota again. This is checksum-based account-level reuse, not guaranteed cross-device deduplication under simultaneous uploads.

`POST /api/v1/files/device-backups/progress` accepts JSON with the same descriptor fields plus `progressPercent` (integer 0–99). Progress is client-reported and informational; it does not attest server-side byte progress. `POST /api/v1/files/device-backups/failures` accepts `{ "deviceId": "...", "platform": "IOS", "sourceAssetId": "..." }` to mark a pending/active upload as failed.

`POST /api/v1/files/device-backups/reconcile` accepts `{ "deviceId": "...", "platform": "IOS", "assets": [{ "sourceAssetId": "...", "sha256": "64 hex chars", "originalName": "photo.jpg", "mimeType": "image/jpeg", "sizeBytes": "12345", "category": "PHOTO", "metadata": "{}" }] }` (up to 200). It returns source status/file ids and registers any previously unknown asset whose checksum and byte size match a ready personal StoredFile in the same account. That supports zero-byte reconciliation for already-stored content. Otherwise the client uploads one asset with `POST assets`. Checksum mismatch is reported as `uploaded: false`.

## Dashboard, history, and pause

* `GET /api/v1/files/device-backups/dashboard` reports paused state, total/uploaded/in-progress assets, bytes currently represented by ready backup StoredFiles, and last completed registration time.
* `GET /api/v1/files/device-backups/history?limit=25&cursor=<uuid>` returns at most 100 records and a `nextCursor`; history is account-scoped and avoids downloading asset contents. Metadata returned by history redacts keys that look like credentials.
* `GET /api/v1/files/device-backups/settings` returns `{ "paused": boolean, "updatedAt": timestamp|null }`.
* `PATCH /api/v1/files/device-backups/settings` accepts `{ "paused": boolean }`. Pausing blocks new asset registrations; it does not cancel an in-flight upload.

The upload endpoint is limited to 20 requests per minute; reconciliation, progress and failure reporting are limited to 120 requests per minute. A `429` response means the client should retain the asset in its queue and retry later.

Device identifiers and source asset identifiers are client-provided identifiers, not credentials. The mobile app persists a stable device id and derives a versioned source id from the platform asset id, modification time and file checksum, so edited media can be backed up as a new version. The original platform id is kept in non-secret metadata. The API does not crawl or enumerate a device library; clients send bounded reconciliation batches and upload one selected asset at a time.
