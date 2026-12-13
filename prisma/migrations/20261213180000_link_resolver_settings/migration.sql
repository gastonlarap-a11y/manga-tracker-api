-- Which AI agent looks a broken link up, and with which model and effort. No
-- row is inserted: an absent row means each agent's own configuration.

-- CreateTable
CREATE TABLE "LinkResolverSettings" (
    "id" INTEGER NOT NULL PRIMARY KEY,
    "agent" TEXT,
    "claudeModel" TEXT,
    "claudeEffort" TEXT,
    "codexModel" TEXT,
    "codexEffort" TEXT,
    "updatedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
