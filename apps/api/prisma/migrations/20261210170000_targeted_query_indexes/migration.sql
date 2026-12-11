DROP INDEX IF EXISTS "Folder_workspaceId_parentFolderId_idx";
CREATE INDEX "Folder_workspaceId_parentFolderId_name_createdAt_idx"
ON "Folder" ("workspaceId", "parentFolderId", "name", "createdAt");

DROP INDEX IF EXISTS "PersonalBackupSession_userId_createdAt_idx";
CREATE INDEX "PersonalBackupSession_userId_createdAt_id_idx"
ON "PersonalBackupSession" ("userId", "createdAt" DESC, "id" DESC);

DROP INDEX IF EXISTS "PersonalDocumentResponse_documentId_submittedAt_idx";
CREATE INDEX "PersonalDocumentResponse_documentId_signedAt_submittedAt_idx"
ON "PersonalDocumentResponse" ("documentId", "signedAt", "submittedAt" DESC);

CREATE INDEX "OnlyOfficeEditorSession_expiresAt_idx"
ON "OnlyOfficeEditorSession" ("expiresAt");

CREATE INDEX "SignatureRequest_workspaceId_status_updatedAt_idx"
ON "SignatureRequest" ("workspaceId", "status", "updatedAt");

DROP INDEX IF EXISTS "CalendarEvent_reminderStatus_reminderAt_idx";
CREATE INDEX "CalendarEvent_reminderStatus_reminderAt_id_idx"
ON "CalendarEvent" ("reminderStatus", "reminderAt", "id");

CREATE INDEX "CalendarReminderDispatch_status_updatedAt_idx"
ON "CalendarReminderDispatch" ("status", "updatedAt");

CREATE INDEX "CalendarReminderRecipient_inAppStatus_createdAt_id_idx"
ON "CalendarReminderRecipient" ("inAppStatus", "createdAt", "id");
CREATE INDEX "CalendarReminderRecipient_emailStatus_createdAt_id_idx"
ON "CalendarReminderRecipient" ("emailStatus", "createdAt", "id");
CREATE INDEX "CalendarReminderRecipient_inAppStatus_inAppAttemptAt_idx"
ON "CalendarReminderRecipient" ("inAppStatus", "inAppAttemptAt");
CREATE INDEX "CalendarReminderRecipient_emailStatus_emailAttemptAt_idx"
ON "CalendarReminderRecipient" ("emailStatus", "emailAttemptAt");

DROP INDEX IF EXISTS "FileDelivery_workspaceId_senderId_createdAt_idx";
DROP INDEX IF EXISTS "FileDelivery_workspaceId_recipientId_createdAt_idx";
CREATE INDEX "FileDelivery_workspaceId_senderId_createdAt_id_idx"
ON "FileDelivery" ("workspaceId", "senderId", "createdAt" DESC, "id" DESC);
CREATE INDEX "FileDelivery_workspaceId_recipientId_createdAt_id_idx"
ON "FileDelivery" ("workspaceId", "recipientId", "createdAt" DESC, "id" DESC);

CREATE INDEX "AuditLog_workspaceId_targetType_targetId_createdAt_idx"
ON "AuditLog" ("workspaceId", "targetType", "targetId", "createdAt");

CREATE INDEX "PlatformAnnouncementDelivery_emailStatus_createdAt_id_idx"
ON "PlatformAnnouncementDelivery" ("emailStatus", "createdAt", "id");

CREATE INDEX "AdminEmailCampaignDelivery_status_createdAt_id_idx"
ON "AdminEmailCampaignDelivery" ("status", "createdAt", "id");

CREATE INDEX "SupportTicket_userId_updatedAt_id_idx"
ON "SupportTicket" ("userId", "updatedAt", "id");

CREATE INDEX "Reminder_workspaceId_completedAt_nextDueAt_createdAt_idx"
ON "Reminder" ("workspaceId", "completedAt", "nextDueAt", "createdAt" DESC);
CREATE INDEX "Reminder_completedAt_cancelledAt_nextDueAt_id_idx"
ON "Reminder" ("completedAt", "cancelledAt", "nextDueAt", "id");

CREATE INDEX "ReminderDelivery_status_createdAt_id_idx"
ON "ReminderDelivery" ("status", "createdAt", "id");
CREATE INDEX "ReminderDelivery_status_emailStatus_createdAt_id_idx"
ON "ReminderDelivery" ("status", "emailStatus", "createdAt", "id");
CREATE INDEX "ReminderDelivery_emailStatus_updatedAt_idx"
ON "ReminderDelivery" ("emailStatus", "updatedAt");

CREATE INDEX "ApprovalRequest_workspaceId_requesterId_createdAt_idx"
ON "ApprovalRequest" ("workspaceId", "requesterId", "createdAt");

CREATE INDEX "PaymentAttempt_status_id_idx"
ON "PaymentAttempt" ("status", "id");
