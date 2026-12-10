CREATE INDEX "PersonalTask_userId_dueAt_updatedAt_id_idx"
ON "PersonalTask" ("userId", "dueAt" ASC, "updatedAt" DESC, "id" ASC);

CREATE INDEX "WorkspaceTask_workspaceId_dueAt_updatedAt_id_idx"
ON "WorkspaceTask" ("workspaceId", "dueAt" ASC, "updatedAt" DESC, "id" ASC);

CREATE INDEX "PersonalMeeting_userId_startedAt_updatedAt_id_idx"
ON "PersonalMeeting" ("userId", "startedAt" DESC, "updatedAt" DESC, "id" ASC);

CREATE INDEX "WorkspaceMeeting_workspaceId_startedAt_updatedAt_id_idx"
ON "WorkspaceMeeting" ("workspaceId", "startedAt" DESC, "updatedAt" DESC, "id" ASC);

CREATE INDEX "StoredFile_workspaceId_status_deletedAt_createdAt_idx"
ON "StoredFile" ("workspaceId", "status", "deletedAt", "createdAt" DESC);
