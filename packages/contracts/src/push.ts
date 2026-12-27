import { oc } from "@orpc/contract";
import * as z from "zod";

/** A browser's PushSubscription, as `subscription.toJSON()` gives it. */
const subscription = z.object({
  endpoint: z.string().url().max(2048),
  keys: z.object({
    p256dh: z.string().min(1).max(256),
    auth: z.string().min(1).max(64),
  }),
});
export type PushSubscriptionInput = z.infer<typeof subscription>;

export const pushStatus = z.object({
  /** The server's VAPID public key; null when push is not set up on this server. */
  publicKey: z.string().nullable(),
  /** Devices of this user that currently receive push. */
  devices: z.number().int().nonnegative(),
});
export type PushStatus = z.infer<typeof pushStatus>;

export const pushContract = {
  status: oc.output(pushStatus),
  subscribe: oc
    .input(subscription.extend({ userAgent: z.string().max(400).optional() }))
    .output(z.object({ ok: z.literal(true) })),
  unsubscribe: oc
    .input(z.object({ endpoint: z.string().url().max(2048) }))
    .output(z.object({ ok: z.literal(true) })),
  /** Sends a test notification to every device of the user. */
  test: oc.output(z.object({ sent: z.number().int().nonnegative() })),
  /**
   * What the user is looking at right now. Replies in the chat that is open and visible
   * are not pushed, so a phone doesn't buzz for a message already on screen.
   */
  presence: oc
    .input(z.object({ threadKey: z.string().max(200).nullable(), visible: z.boolean() }))
    .output(z.object({ ok: z.literal(true) })),
};
