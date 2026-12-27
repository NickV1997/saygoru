import { z } from "zod";

/** Owner-session revoke: DELETE `${USER_DEVICE_PATH}/:deviceId`. Device-token self revoke: DELETE `${USER_DEVICE_PATH}/self`. */
export const USER_DEVICE_PATH = "/api/devices";
export const USER_DEVICE_PAIR_PATH = `${USER_DEVICE_PATH}/pair`;
export const USER_DEVICE_CONNECT_PATH = `${USER_DEVICE_PATH}/connect`;

export const userDevicePairRequest = z.object({
  runHost: z.literal(true).optional(),
  name: z.string().min(1).max(128),
  platform: z.enum(["darwin", "win32", "linux"]),
});
export type UserDevicePairRequest = z.infer<typeof userDevicePairRequest>;

export interface UserDevicePairResponse {
  deviceId: string;
  /** Shown once. The server keeps only its hash. */
  token: string;
}

export const userDeviceListSchema = z.object({
  next: z.string().optional(),
  /**
   * The computer this Saygoru server runs on: an agent's default computer. `native` means its
   * Team computer is this machine's own desktop for the signed-in user, not a container.
   */
  server: z
    .object({
      name: z.string(),
      native: z.boolean(),
    })
    .optional(),
  devices: z.array(
    z.object({
      deviceId: z.string(),
      name: z.string(),
      connected: z.boolean(),
      runHost: z.boolean().optional(),
      runnerOnline: z.boolean().optional(),
    }),
  ),
});
export type UserDeviceList = z.infer<typeof userDeviceListSchema>;
export type UserDeviceSummary = UserDeviceList["devices"][number];
