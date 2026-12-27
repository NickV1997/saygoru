import type { UserDeviceSummary } from "@saygoru/contracts";
import { z } from "zod";
import type { HostComputerRequest } from "./host-computer-protocol.js";
import { hostComputerRequest } from "./host-computer-protocol.js";

export const userDeviceServerMessage = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("request"),
    id: z.string().min(1).max(64),
    request: hostComputerRequest,
  }),
  z.object({ type: z.literal("cancel"), id: z.string().min(1).max(64) }),
  z.object({ type: z.literal("revoked") }),
]);
export type UserDeviceServerMessage = z.infer<typeof userDeviceServerMessage>;

/** One HostComputerFrame per message, tagged with the request id. */
export const userDeviceClientMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("frame"), id: z.string().min(1).max(64), frame: z.unknown() }),
]);
export type UserDeviceClientMessage = z.infer<typeof userDeviceClientMessage>;

export interface UserDevice {
  deviceId: string;
  name: string;
  platform: string;
}

/**
 * How runs reach one of the requesting user's paired devices, from any API or worker process.
 * Every call names the device: nothing picks a computer for the caller.
 */
export interface UserDeviceGateway {
  /** That device, when it is paired to the user and connected now. */
  connected(userId: string, deviceId: string): Promise<UserDevice | null>;
  /** The user's paired devices that are not revoked, newest first, connected or not. */
  list(userId: string): Promise<UserDeviceSummary[]>;
  /**
   * Streams HostComputerFrame values for one request to that device. Throws when it is offline,
   * revoked, or disconnects mid-request; a command is never retried after a lost response.
   */
  request<T>(
    userId: string,
    request: HostComputerRequest,
    signal: AbortSignal,
    deviceId: string,
  ): AsyncIterable<T>;
}
