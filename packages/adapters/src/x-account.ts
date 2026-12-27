import { createHash, randomUUID } from "node:crypto";
import type { SecretStore } from "@saygoru/adapter-kit";
import {
  LegacyXCredentials,
  XAppKeys,
  XConnection,
  type XCredentials,
  XProfile,
  XTimelinePost,
} from "@saygoru/contracts";
import type { Prisma, PrismaClient } from "@saygoru/db";
import { TwitterApi } from "twitter-api-v2";
import * as z from "zod";

export class XAccountError extends Error {}
type Keys = z.infer<typeof XCredentials>;
const oauthClient = z.object({
  clientId: z.string(),
  clientSecret: z.string().optional(),
});
const appVault = XAppKeys.extend({
  pending: oauthClient
    .extend({
      state: z.string(),
      codeVerifier: z.string(),
      redirectUri: z.string(),
      expires: z.number(),
    })
    .optional(),
  grant: oauthClient
    .extend({
      accessToken: z.string(),
      refreshToken: z.string().optional(),
      expires: z.number(),
    })
    .optional(),
});
const storedKeys = z.union([appVault, LegacyXCredentials]);
type Vault = z.infer<typeof storedKeys>;
type Profile = z.infer<typeof XConnection>;
type Change = { keys: Vault; profile: Profile };
const publicProfile = { mode: "public" } as const;
type Owner = { userId: string; spaceId: string };
const timeout = { timeout: 15000 };
const tweet = z.object({
  id: z.string().regex(/^\d+$/),
  text: z.string(),
  author_id: z.string().optional(),
  created_at: z.string().optional(),
});
const postFields = {
  "tweet.fields": "author_id,created_at,public_metrics,referenced_tweets,attachments,note_tweet",
  expansions:
    "author_id,attachments.media_keys,referenced_tweets.id,referenced_tweets.id.author_id",
  "user.fields": "name,username,profile_image_url",
  "media.fields": "type,url,preview_image_url",
};
const expandedTweet = tweet.extend({
  note_tweet: z.object({ text: z.string() }).optional(),
  public_metrics: XTimelinePost.shape.public_metrics,
  referenced_tweets: z.array(z.object({ type: z.string(), id: z.string() })).optional(),
  attachments: z.object({ media_keys: z.array(z.string()).optional() }).optional(),
});
const inclusions = z.object({
  users: z.array(XProfile.extend({ profile_image_url: z.string().optional() })).default([]),
  tweets: z.array(expandedTweet).default([]),
  media: z
    .array(
      z.object({
        media_key: z.string(),
        type: z.string(),
        url: z.string().optional(),
      }),
    )
    .default([]),
});
function timelinePosts(data: unknown, includes: unknown) {
  const { users, tweets, media } = inclusions.parse(includes ?? {});
  const authors = new Map(users.map((user) => [user.id, user]));
  const originals = new Map(tweets.map((post) => [post.id, post]));
  const photos = new Map(
    media.filter((item) => item.type === "photo").map((item) => [item.media_key, item.url]),
  );
  return expandedTweet
    .array()
    .parse(data)
    .map((entry) => {
      const ref = entry.referenced_tweets?.find((ref) => ref.type === "retweeted");
      const original = ref && originals.get(ref.id);
      const post = original || entry;
      const author = post.author_id ? authors.get(post.author_id) : undefined;
      return {
        ...linked(post),
        text: post.note_tweet?.text ?? post.text,
        author,
        repostedBy:
          original && entry.author_id ? authors.get(entry.author_id)?.username : undefined,
        photos: post.attachments?.media_keys?.flatMap((key) => photos.get(key) ?? []).slice(0, 4),
      };
    });
}
const linked = (post: z.infer<typeof tweet>) => ({
  ...post,
  url: `https://x.com/i/web/status/${post.id}`,
});
function xStatus(error: unknown) {
  return error && typeof error === "object" && "code" in error ? Number(error.code) : 0;
}
async function request<T>(
  fn: () => Promise<T>,
  unauthorized = "X rejected the access token for this request.",
) {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof XAccountError) throw error;
    const code = xStatus(error);
    const reason = (
      {
        401: unauthorized,
        402: "Check the X developer project's API credits.",
        403: "Check the app permissions, access token permissions, and X API access.",
        404: "The post or account is unavailable.",
        429: "X rate-limited this request. Try again later.",
      } as Record<number, string>
    )[code];
    throw new XAccountError(
      reason ?? "X did not confirm the request. Check the account before retrying a post.",
    );
  }
}
async function verifyApp(keys: z.infer<typeof XAppKeys>) {
  const probe = async (token: string) => {
    const result = await new TwitterApi(token).v2.get("users/by/username/X", {}, timeout);
    XProfile.parse(result.data);
  };
  let bearerToken = keys.bearerToken
    .trim()
    .replace(/^(?:Authorization:\s*)?Bearer\s+/i, "")
    .trim();
  try {
    await probe(bearerToken);
  } catch (error) {
    if (xStatus(error) !== 401) throw error;
    const client = new TwitterApi({
      username: keys.consumerKey,
      password: keys.consumerKeySecret,
    });
    try {
      const response = await client.post(
        "https://api.x.com/oauth2/token",
        {
          grant_type: "client_credentials",
        },
        { ...timeout, forceBodyMode: "url" },
      );
      bearerToken = z
        .object({
          token_type: z.string().regex(/^bearer$/i),
          access_token: z.string().min(1),
        })
        .parse(response).access_token;
    } catch (exchangeError) {
      if ([401, 403].includes(xStatus(exchangeError)))
        throw new XAccountError(
          "X declined to issue an app token. Check that the Consumer Key and Consumer Key Secret belong to the same active X app.",
        );
      throw exchangeError;
    }
    await request(
      () => probe(bearerToken),
      "X issued an app token but rejected it for public profile lookup. Check the app’s X API access.",
    );
  }
  return { ...keys, bearerToken };
}
export function xAccount(deps: { prisma: PrismaClient; secretStore: SecretStore }, actor: Owner) {
  const owner = { spaceId: actor.spaceId, userId: actor.userId };
  const id = `x-${createHash("sha256").update(JSON.stringify(owner)).digest("hex")}`;
  const where = { id, ...owner, connectorId: "x" };
  const row = () => deps.prisma.connection.findFirst({ where });
  async function load(tx: Pick<PrismaClient, "connection" | "secret"> | Prisma.TransactionClient) {
    const current = await tx.connection.findFirst({ where });
    const secret = current?.secretId
      ? await tx.secret.findFirst({
          where: {
            id: current.secretId,
            ...owner,
            kind: { in: ["x-oauth1", "x-app"] },
          },
        })
      : null;
    return { current, secret };
  }
  type Loaded = Awaited<ReturnType<typeof load>>;
  async function unpack({ current, secret }: Loaded): Promise<Change> {
    if (!secret || current?.status !== "connected")
      throw new XAccountError("Connect X in Saygoru Apps first.");
    return {
      keys: storedKeys.parse(
        JSON.parse(
          await deps.secretStore.load(secret.ciphertext, {
            recordId: secret.id,
          }),
        ),
      ),
      profile: XConnection.parse(current.metadata),
    };
  }
  async function change(fn: (old: Loaded) => Promise<Change | null>) {
    const result = await deps.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${id}, 0))`;
        const old = await load(tx);
        const { secret } = old;
        const next = await fn(old);
        const { keys, profile } = next ?? {};
        if (keys && profile) {
          const secretId = randomUUID();
          const stored = await deps.secretStore.put(
            JSON.stringify(keys),
            {
              ...owner,
              operationId: secretId,
              traceId: secretId,
              signal: AbortSignal.timeout(15000),
            },
            { recordId: secretId },
          );
          await tx.secret.create({
            data: {
              id: secretId,
              ...owner,
              kind: "bearerToken" in keys ? "x-app" : "x-oauth1",
              ciphertext: stored.ciphertext,
            },
          });
          const data = {
            secretId,
            metadata: profile,
            providerRef: "id" in profile ? profile.id : null,
            displayName: "username" in profile ? `X (@${profile.username})` : "X (public reads)",
            status: "connected",
          };
          await tx.connection.upsert({
            where: { id },
            create: { ...where, provider: "twitter", ...data },
            update: data,
          });
        } else await tx.connection.deleteMany({ where });
        if (secret) await tx.secret.delete({ where: { id: secret.id } });
        return { retired: secret, next };
      },
      { timeout: 45000, maxWait: 10000 },
    );
    if (result.retired)
      await deps.secretStore
        .delete(result.retired.ciphertext, { recordId: result.retired.id })
        .catch(() => {});
    return result.next;
  }
  async function refresh(value: Change): Promise<Change> {
    const { keys } = value;
    if (!("bearerToken" in keys) || !keys.grant || keys.grant.expires > Date.now() + 60000)
      return value;
    if (!keys.grant.refreshToken)
      throw new XAccountError("Sign in with X again to renew account access.");
    const token = await request(() =>
      new TwitterApi({
        clientId: keys.grant!.clientId,
        clientSecret: keys.grant!.clientSecret,
      }).refreshOAuth2Token(keys.grant!.refreshToken!),
    );
    return {
      ...value,
      keys: {
        ...keys,
        grant: {
          ...keys.grant,
          accessToken: token.accessToken,
          refreshToken: token.refreshToken ?? keys.grant.refreshToken,
          expires: Date.now() + token.expiresIn * 1000,
        },
      },
    };
  }
  async function account() {
    let value = await unpack(await load(deps.prisma));
    if (
      "bearerToken" in value.keys &&
      value.keys.grant &&
      value.keys.grant.expires <= Date.now() + 60000
    ) {
      const renewed = await change(async (old) => refresh(await unpack(old)));
      if (!renewed) throw new XAccountError("Reconnect X.");
      value = renewed;
    }
    const { keys, profile } = value;
    return {
      client:
        "bearerToken" in keys
          ? new TwitterApi(keys.grant?.accessToken ?? keys.bearerToken).v2
          : new TwitterApi(keys).v2,
      profile,
    };
  }
  return {
    async status() {
      const current = await row();
      return current?.status === "connected" ? XConnection.parse(current.metadata) : null;
    },
    async connect(keys: Keys) {
      const verified =
        "bearerToken" in keys
          ? {
              keys: await request(() => verifyApp(keys)),
              profile: publicProfile,
            }
          : {
              keys,
              profile: await request(
                async () =>
                  XProfile.parse((await new TwitterApi(keys).v2.get("users/me", {}, timeout)).data),
                "X rejected the OAuth 1.0a sign-in. Check the four keys for this account.",
              ),
            };
      await change(async () => verified);
      return verified.profile;
    },
    async authorize(input: { clientId: string; clientSecret?: string; redirectUri: string }) {
      const uri = new URL(input.redirectUri);
      if (
        uri.username ||
        uri.password ||
        uri.search ||
        uri.hash ||
        uri.pathname !== "/app/twitter" ||
        !(uri.protocol === "https:" || (uri.protocol === "http:" && uri.hostname === "127.0.0.1"))
      )
        throw new XAccountError("Open Saygoru over HTTPS or local 127.0.0.1 to sign in.");
      const link = new TwitterApi({
        clientId: input.clientId,
        clientSecret: input.clientSecret,
      }).generateOAuth2AuthLink(input.redirectUri, {
        scope: ["tweet.read", "users.read", "tweet.write", "offline.access"],
      });
      await change(async (old) => {
        const { keys, profile } = await unpack(old);
        if (!("bearerToken" in keys)) throw new XAccountError("Save your app credentials first.");
        return {
          profile,
          keys: {
            ...keys,
            pending: {
              ...input,
              state: link.state,
              codeVerifier: link.codeVerifier,
              expires: Date.now() + 600000,
            },
          },
        };
      });
      return { url: link.url, state: link.state };
    },
    async finish(code: string, state: string) {
      const next = await change(async (old) => {
        const { keys } = await unpack(old);
        if (
          !("bearerToken" in keys) ||
          !keys.pending ||
          keys.pending.state !== state ||
          keys.pending.expires < Date.now()
        )
          throw new XAccountError("This sign-in expired or changed. Start Sign in with X again.");
        const { pending, ...rest } = keys;
        const credentials = {
          clientId: pending.clientId,
          clientSecret: pending.clientSecret,
        };
        const token = await request(() =>
          new TwitterApi(credentials).loginWithOAuth2({
            code,
            codeVerifier: pending.codeVerifier,
            redirectUri: pending.redirectUri,
          }),
        );
        if (
          !["tweet.read", "users.read", "tweet.write"].every((scope) =>
            token.scope.some((s) => s === scope),
          )
        )
          throw new XAccountError("Authorize post and profile access to finish signing in.");
        const profile = await request(async () =>
          XProfile.parse((await token.client.v2.get("users/me", {}, timeout)).data),
        );
        return {
          profile: { ...profile, authMode: "oauth2" },
          keys: {
            ...rest,
            grant: {
              ...credentials,
              accessToken: token.accessToken,
              refreshToken: token.refreshToken,
              expires: Date.now() + 1000 * token.expiresIn,
            },
          },
        };
      });
      return XProfile.parse(next?.profile);
    },
    async disconnect() {
      await change(async () => null);
      return true;
    },
    async perform(tool: string, args: Record<string, unknown>) {
      const { client, profile } = await account();
      return request(async () => {
        if (tool === "x_read_post") {
          const id = z
            .string()
            .regex(/^\d{1,22}$/)
            .parse(args.id);
          const result = await client.get(`tweets/${id}`, postFields, timeout);
          return timelinePosts([result.data], result.includes)[0]!;
        }
        if (tool === "x_publish_post") {
          if (!("id" in profile)) throw new XAccountError("Sign in with X before publishing.");
          if (args.account_id !== profile.id)
            throw new XAccountError(
              "The connected X account differs from the requested account. Check the account before posting.",
            );
          const text = z.string().trim().min(1).max(25000).parse(args.text);
          const parentId = z
            .string()
            .regex(/^\d{1,22}$/)
            .optional()
            .parse(args.reply_to_id);
          const response = await client.post(
            "tweets",
            {
              text,
              ...(parentId ? { reply: { in_reply_to_tweet_id: parentId } } : {}),
            },
            { ...timeout, forceBodyMode: "json" },
          );
          return {
            ...linked(tweet.parse(response.data)),
            author_id: profile.id,
            author: { username: profile.username, name: profile.name },
          };
        }
        if (tool !== "x_read_feed") throw new XAccountError("Unknown X tool.");
        const input = z
          .object({
            username: z
              .string()
              .regex(/^@?\w{1,15}$/)
              .optional(),
            limit: z.number().int().min(5).max(100).default(10),
            cursor: z.string().min(1).max(2048).optional(),
          })
          .parse(args);
        let endpoint: string;
        if (input.username) {
          const handle = input.username.replace(/^@/, "");
          const user =
            "username" in profile && handle.toLowerCase() === profile.username.toLowerCase()
              ? profile
              : XProfile.parse((await client.get(`users/by/username/${handle}`, {}, timeout)).data);
          endpoint = `users/${user.id}/tweets`;
        } else if ("id" in profile) {
          endpoint = `users/${profile.id}/timelines/reverse_chronological`;
        } else
          throw new XAccountError(
            "Specify a public username, or sign in with X to read your following feed.",
          );
        const result = await client.get(
          endpoint,
          {
            ...postFields,
            max_results: input.limit,
            ...(input.cursor ? { pagination_token: input.cursor } : {}),
          },
          timeout,
        );
        if (!result.data && result.meta?.result_count !== 0)
          throw new XAccountError("X returned an incomplete feed.");
        return {
          posts: timelinePosts(result.data ?? [], result.includes),
          nextCursor: result.meta?.next_token ?? null,
        };
      });
    },
  };
}
