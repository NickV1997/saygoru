import { oc } from "@orpc/contract";
import * as z from "zod";

const key = z.string().trim().min(1).max(2048);
export const LegacyXCredentials = z.object({
  appKey: key,
  appSecret: key,
  accessToken: key,
  accessSecret: key,
});
export const XProfile = z.object({
  authMode: z.literal("oauth2").optional(),
  id: z.string().regex(/^\d+$/),
  username: z.string().regex(/^\w{1,15}$/),
  name: z.string(),
});
export const XAppKeys = z.object({ consumerKey: key, consumerKeySecret: key, bearerToken: key });
export const XCredentials = z.union([XAppKeys, LegacyXCredentials]);
export const XConnection = z.union([XProfile, z.object({ mode: z.literal("public") })]);
export const xAccountContract = {
  status: oc.output(XConnection.nullable()),
  connect: oc.input(XCredentials).output(XConnection),
  authorize: oc
    .input(
      z.object({
        clientId: key,
        clientSecret: key.optional(),
        redirectUri: z.string().url().max(2048),
      }),
    )
    .output(z.object({ url: z.string().url(), state: z.string() })),
  finish: oc.input(z.object({ code: key, state: key })).output(XProfile),
  disconnect: oc.output(z.boolean()),
};
