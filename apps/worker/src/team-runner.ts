import { lstat, readFile } from "node:fs/promises";
import { hashUserDeviceToken } from "@saygoru/adapters";
import type { PrismaClient } from "@saygoru/db";

/** Only operator-provisioned workers consume this credential. A browser never gets DB credentials. */
export async function loadTeamRunner(prisma: PrismaClient, file: string) {
  if (process.platform !== "linux" && process.platform !== "darwin")
    throw new Error("Team workers require Linux or macOS.");
  const info = await lstat(file);
  if (!info.isFile() || info.size > 8192 || info.mode & 0o077 || info.uid !== process.getuid?.())
    throw new Error(
      "The team computer file must be private and owned by the worker user (chmod 600).",
    );
  let enrollment: { token?: unknown; deviceId?: unknown } | null;
  try {
    enrollment = JSON.parse(await readFile(file, "utf8"));
  } catch {
    throw new Error("Invalid team computer enrollment.");
  }
  if (
    !enrollment ||
    typeof enrollment.token !== "string" ||
    !/^[a-f0-9]{64}$/.test(enrollment.token) ||
    typeof enrollment.deviceId !== "string"
  )
    throw new Error("Invalid team computer enrollment.");
  const tokenHash = hashUserDeviceToken(enrollment.token);
  const device = await prisma.userDevice.findFirst({
    where: {
      id: enrollment.deviceId,
      tokenHash,
      revokedAt: null,
      platform: process.platform,
      runHost: true,
    },
    select: { id: true, userId: true },
  });
  if (!device) throw new Error("This computer is not paired to this workspace and platform.");
  return { deviceId: device.id, userId: device.userId, tokenHash };
}
