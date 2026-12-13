-- Links that stopped working: a resume link set by hand on a manga, and the
-- hosts a site moved away from. Both local to this machine (never synced).
-- ADD COLUMN does not rebuild "Manga", so its projection triggers stay.

-- AlterTable
ALTER TABLE "Manga" ADD COLUMN "resumeUrl" TEXT;
ALTER TABLE "Manga" ADD COLUMN "resumeUrlAt" DATETIME;

-- CreateTable
CREATE TABLE "SiteMove" (
    "fromHost" TEXT NOT NULL PRIMARY KEY,
    "toHost" TEXT,
    "decidedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
