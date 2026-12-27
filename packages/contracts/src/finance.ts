import { oc } from "@orpc/contract";
import * as z from "zod";

export const financeRole = z.enum(["none", "summary", "details"]);
export const financeEnv = z.enum(["sandbox", "production"]);
const status = z.object({
  environment: financeEnv.nullable(),
  pending: z.boolean(),
  /** Institution id whose sign-in is being repaired by the pending Plaid link, if any. */
  reconnecting: z.string().nullable(),
  institutions: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      /** "required": the bank needs the owner to sign in again; "expiring": consent ends within 7 days. */
      login: z.enum(["required", "expiring"]).nullable(),
    }),
  ),
  agents: z.array(z.object({ id: z.string(), name: z.string(), role: financeRole })),
});
export type FinanceStatus = z.infer<typeof status>;
export const financeContract = {
  status: oc.output(status),
  configure: oc
    .input(
      z.object({
        environment: financeEnv,
        clientId: z.string().trim().min(1).max(256),
        secret: z.string().trim().min(1).max(512),
      }),
    )
    .output(z.boolean()),
  start: oc.output(z.object({ url: z.string().url() })),
  finish: oc.output(z.boolean()),
  reconnect: oc.input(z.object({ id: z.string() })).output(z.object({ url: z.string().url() })),
  check: oc.output(status),
  unlink: oc.input(z.object({ id: z.string() })).output(z.boolean()),
  forget: oc.output(z.boolean()),
  authorize: oc.input(z.object({ botId: z.string(), role: financeRole })).output(z.boolean()),
  accounts: oc.input(z.object({ id: z.string() })).output(
    z.array(
      z.object({
        name: z.string(),
        mask: z.string().nullable(),
        type: z.string(),
        balance: z.number().nullable(),
        currency: z.string().nullable(),
      }),
    ),
  ),
};
