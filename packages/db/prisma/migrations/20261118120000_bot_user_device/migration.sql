ALTER TABLE "bots" ADD COLUMN "userDeviceId" TEXT;

CREATE INDEX "bots_userDeviceId_idx" ON "bots"("userDeviceId");

ALTER TABLE "bots" ADD CONSTRAINT "bots_userDeviceId_fkey" FOREIGN KEY ("userDeviceId") REFERENCES "user_devices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
