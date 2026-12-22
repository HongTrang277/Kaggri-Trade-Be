CREATE TABLE "assistant_conversations" (
"id" UUID PRIMARY KEY, "userId" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"role" "UserRole" NOT NULL, "title" TEXT NOT NULL, "archivedAt" TIMESTAMPTZ(3),
"createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP, "updatedAt" TIMESTAMPTZ(3) NOT NULL);
CREATE INDEX "assistant_conversations_userId_updatedAt_idx" ON "assistant_conversations"("userId","updatedAt");
CREATE TABLE "assistant_messages" (
"id" UUID PRIMARY KEY, "conversationId" UUID NOT NULL REFERENCES "assistant_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"role" TEXT NOT NULL, "content" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'COMPLETED', "clientMessageId" TEXT,
"structuredContent" JSONB, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
UNIQUE ("conversationId","clientMessageId"));
CREATE INDEX "assistant_messages_conversationId_createdAt_idx" ON "assistant_messages"("conversationId","createdAt");
CREATE TABLE "assistant_tool_executions" (
"id" UUID PRIMARY KEY, "messageId" UUID NOT NULL REFERENCES "assistant_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"toolName" TEXT NOT NULL, "status" TEXT NOT NULL, "durationMs" INTEGER NOT NULL, "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE "assistant_usage_logs" (
"id" UUID PRIMARY KEY, "userId" UUID NOT NULL REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
"requestId" TEXT NOT NULL, "modelName" TEXT NOT NULL, "promptVersion" TEXT NOT NULL,
"inputTokens" INTEGER NOT NULL, "outputTokens" INTEGER NOT NULL, "latencyMs" INTEGER NOT NULL, "status" TEXT NOT NULL,
"createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP);
CREATE INDEX "assistant_usage_logs_createdAt_idx" ON "assistant_usage_logs"("createdAt");
CREATE INDEX "assistant_usage_logs_userId_createdAt_idx" ON "assistant_usage_logs"("userId","createdAt");
