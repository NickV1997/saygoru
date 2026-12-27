import { describe, expect, it, vi } from "vitest";
import { BUILTIN_AGENT_SKILLS } from "./builtin-skills.js";
import { builtinAgentTools } from "./builtin-tools.js";
import { xAccount } from "./x-account.js";

const { get, post, exchange, renew, appToken, authenticate } = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  exchange: vi.fn(),
  renew: vi.fn(),
  appToken: vi.fn(),
  authenticate: vi.fn(),
}));
vi.mock("twitter-api-v2", () => ({
  TwitterApi: class {
    constructor(credentials: unknown) {
      authenticate(credentials);
    }
    post = appToken;
    v2 = { get, post };
    generateOAuth2AuthLink() {
      return {
        url: "https://x.com/i/oauth2/authorize",
        state: "state",
        codeVerifier: "verifier",
      };
    }
    loginWithOAuth2 = exchange;
    refreshOAuth2Token = renew;
  },
}));
const owner = { spaceId: "space", userId: "owner" };
const keys = {
  appKey: "test",
  appSecret: "test-secret",
  accessToken: "test-token",
  accessSecret: "test-token-secret",
};
const profile = { id: "123", username: "example", name: "Example" };
function fixture() {
  let row: Record<string, unknown> | null = null;
  const secrets = new Map<string, { id: string; ciphertext: string }>();
  const connection = {
    findFirst: vi.fn(async () => row),
    upsert: vi.fn(async ({ create, update }) => {
      row = row ? { ...row, ...update } : create;
    }),
    deleteMany: vi.fn(async () => {
      row = null;
    }),
  };
  const secret = {
    findFirst: vi.fn(async ({ where }) => secrets.get(where.id)),
    create: vi.fn(async ({ data }) => secrets.set(data.id, data)),
    delete: vi.fn(async ({ where }) => secrets.delete(where.id)),
  };
  const tx = { connection, secret, $executeRaw: vi.fn() };
  let plaintext = "";
  const secretStore = {
    put: vi.fn(async (value: string) => {
      plaintext = value;
      return { ciphertext: "encrypted-ref" };
    }),
    load: vi.fn(async () => plaintext),
    delete: vi.fn(async () => undefined),
  };
  const prisma = { ...tx, $transaction: vi.fn(async (fn) => fn(tx)) };
  return {
    client: xAccount({ prisma, secretStore } as never, owner),
    connection,
    secrets,
    secretStore,
  };
}
describe("native X account", () => {
  it("verifies before saving and preserves a working account when replacement fails", async () => {
    const { client, connection } = fixture();
    get.mockResolvedValueOnce({ data: profile });
    expect(await client.connect(keys)).toEqual(profile);
    get.mockRejectedValueOnce({ code: 401 });
    await expect(client.connect(keys)).rejects.toThrow("OAuth 1.0a");
    expect(await client.status()).toEqual(profile);
    expect(connection.upsert).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(connection.upsert.mock.calls)).not.toContain("test-token");
  });
  it("recovers a rejected bearer using the app keys and stores the verified replacement", async () => {
    const { client, secretStore } = fixture();
    get.mockRejectedValueOnce({ code: 401 }).mockResolvedValueOnce({ data: profile });
    appToken.mockResolvedValueOnce({
      token_type: "bearer",
      access_token: "replacement",
    });
    await client.connect({
      consumerKey: "key",
      consumerKeySecret: "secret",
      bearerToken: "Authorization: Bearer old%2Btoken",
    });
    expect(authenticate).toHaveBeenCalledWith("old%2Btoken");
    expect(authenticate).toHaveBeenCalledWith({
      username: "key",
      password: "secret",
    });
    expect(appToken).toHaveBeenCalledWith(
      "https://api.x.com/oauth2/token",
      { grant_type: "client_credentials" },
      expect.anything(),
    );
    expect(authenticate).toHaveBeenLastCalledWith("replacement");
    expect(JSON.parse(secretStore.put.mock.calls[0]![0]).bearerToken).toBe("replacement");
  });
  it("reports exhausted credits without exchanging or saving keys", async () => {
    const { client, secretStore } = fixture();
    appToken.mockClear();
    get.mockRejectedValueOnce({ code: 402 });
    await expect(
      client.connect({
        consumerKey: "key",
        consumerKeySecret: "secret",
        bearerToken: "bearer",
      }),
    ).rejects.toThrow("credits");
    expect(appToken).not.toHaveBeenCalled();
    expect(secretStore.put).not.toHaveBeenCalled();
  });
  it("reads posts and paginated feeds, publishes to the verified identity, and disconnects", async () => {
    const { client, secrets } = fixture();
    get.mockResolvedValueOnce({ data: profile });
    await client.connect(keys);
    const item = { id: "456", text: "Example post" };
    get.mockResolvedValueOnce({ data: item });
    expect(await client.perform("x_read_post", { id: "456" })).toMatchObject({
      url: "https://x.com/i/web/status/456",
    });
    for (const [username, endpoint] of [
      [undefined, "users/123/timelines/reverse_chronological"],
      ["example", "users/123/tweets"],
    ]) {
      get.mockResolvedValueOnce({ data: [item], meta: { next_token: "next" } });
      expect(await client.perform("x_read_feed", { username, cursor: "page2" })).toMatchObject({
        nextCursor: "next",
      });
      expect(get).toHaveBeenLastCalledWith(
        endpoint,
        expect.objectContaining({ pagination_token: "page2" }),
        expect.anything(),
      );
    }
    await expect(
      client.perform("x_publish_post", {
        text: "Example post",
        account_id: "999",
      }),
    ).rejects.toThrow("differs");
    expect(post).not.toHaveBeenCalled();
    post.mockResolvedValueOnce({ data: item });
    expect(
      await client.perform("x_publish_post", {
        account_id: "123",
        text: "Example post",
      }),
    ).toMatchObject({
      id: "456",
      text: item.text,
      author: { username: profile.username, name: profile.name },
      url: "https://x.com/i/web/status/456",
    });
    expect(post).toHaveBeenCalledWith("tweets", { text: "Example post" }, expect.anything());
    await client.disconnect();
    expect(secrets.size).toBe(0);
    expect(await client.status()).toBeNull();
    await expect(client.perform("x_read_feed", {})).rejects.toThrow("Connect X");
  });
  it("reads other public profiles with app credentials and publishes replies only after sign-in", async () => {
    const { client } = fixture();
    const app = {
      consumerKey: "key",
      consumerKeySecret: "secret",
      bearerToken: "bearer",
    };
    get.mockResolvedValueOnce({ data: profile });
    expect(await client.connect(app)).toEqual({ mode: "public" });
    await expect(client.perform("x_read_feed", {})).rejects.toThrow("public username");
    await expect(
      client.perform("x_publish_post", { account_id: "123", text: "hello" }),
    ).rejects.toThrow("Sign in");
    get
      .mockResolvedValueOnce({
        data: { id: "999", name: "Other", username: "other" },
      })
      .mockResolvedValueOnce({ meta: { result_count: 0 } });
    await client.perform("x_read_feed", { username: "@other" });
    expect(get).toHaveBeenLastCalledWith("users/999/tweets", expect.anything(), expect.anything());
    await client.authorize({
      clientId: "client",
      redirectUri: "https://app.example/app/twitter",
    });
    await expect(client.finish("code", "wrong")).rejects.toThrow("expired");
    expect(exchange).not.toHaveBeenCalled();
    exchange.mockResolvedValueOnce({
      client: { v2: { get } },
      scope: ["tweet.read", "tweet.write", "users.read"],
      accessToken: "user",
      refreshToken: "refresh",
      expiresIn: 5,
    });
    get.mockResolvedValueOnce({ data: profile });
    expect(await client.finish("code", "state")).toMatchObject(profile);
    await expect(client.finish("code", "state")).rejects.toThrow("expired");
    renew.mockResolvedValueOnce({
      accessToken: "renewed",
      refreshToken: "rotated",
      expiresIn: 7200,
    });
    post.mockResolvedValueOnce({ data: { id: "124", text: "hello" } });
    expect(
      await client.perform("x_publish_post", {
        account_id: "123",
        text: "hello",
        reply_to_id: "999",
      }),
    ).toMatchObject({ id: "124" });
    expect(renew).toHaveBeenCalledWith("refresh");
    expect(post).toHaveBeenLastCalledWith(
      "tweets",
      { text: "hello", reply: { in_reply_to_tweet_id: "999" } },
      expect.anything(),
    );
  });
  it("loads original authors, repost attribution, photos and full text in the timeline request", async () => {
    const { client } = fixture();
    get.mockResolvedValueOnce({ data: profile });
    await client.connect(keys);
    get.mockResolvedValueOnce({
      data: [
        {
          id: "22",
          author_id: "123",
          text: "RT …",
          referenced_tweets: [{ type: "retweeted", id: "11" }],
        },
      ],
      includes: {
        users: [profile, { id: "9", name: "Author", username: "author" }],
        tweets: [
          {
            id: "11",
            author_id: "9",
            text: "Short…",
            note_tweet: { text: "Full post" },
            attachments: { media_keys: ["m"] },
          },
        ],
        media: [
          {
            media_key: "m",
            type: "photo",
            url: "https://pbs.twimg.com/media/example",
          },
        ],
      },
    });
    expect(await client.perform("x_read_feed", {})).toMatchObject({
      posts: [
        {
          id: "11",
          author: { username: "author" },
          repostedBy: "example",
          text: "Full post",
          photos: ["https://pbs.twimg.com/media/example"],
        },
      ],
    });
    expect(get).toHaveBeenLastCalledWith(
      "users/123/timelines/reverse_chronological",
      expect.objectContaining({
        expansions: expect.stringContaining("author_id"),
      }),
      expect.anything(),
    );
  });
  it("registers both skills and the three tool schemas", () => {
    expect(BUILTIN_AGENT_SKILLS.map((s) => s.name)).toEqual(
      expect.arrayContaining(["Read X", "Publish to X"]),
    );
    expect(
      builtinAgentTools.filter((t) => t.name.startsWith("x_")).map((t) => t.name),
    ).toHaveLength(3);
  });
});
