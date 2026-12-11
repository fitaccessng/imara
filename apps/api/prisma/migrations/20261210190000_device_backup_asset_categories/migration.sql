CREATE TYPE "DeviceBackupAssetCategory" AS ENUM ('PHOTO', 'VIDEO', 'DOCUMENT', 'AUDIO', 'OTHER');

ALTER TABLE "DeviceBackupAsset"
    ALTER COLUMN "category" DROP DEFAULT;

ALTER TABLE "DeviceBackupAsset"
    ALTER COLUMN "category" TYPE "DeviceBackupAssetCategory"
    USING (
        CASE
            WHEN "mimeType" LIKE 'image/%' THEN 'PHOTO'
            WHEN "mimeType" LIKE 'video/%' THEN 'VIDEO'
            WHEN "mimeType" LIKE 'audio/%' THEN 'AUDIO'
            WHEN "mimeType" LIKE 'text/%'
              OR "mimeType" IN ('application/pdf', 'application/msword', 'application/rtf')
              OR "mimeType" LIKE 'application/vnd.ms-%'
              OR "mimeType" LIKE 'application/vnd.openxmlformats-officedocument.%'
              OR "category"::text <> 'OTHER' THEN 'DOCUMENT'
            ELSE 'OTHER'
        END
    )::"DeviceBackupAssetCategory";

ALTER TABLE "DeviceBackupAsset"
    ALTER COLUMN "category" SET DEFAULT 'OTHER';
