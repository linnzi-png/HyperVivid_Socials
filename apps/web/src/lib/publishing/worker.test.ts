import { describe, expect, it, vi } from "vitest";
import {
  type AuthTokens,
  CAPABILITIES,
  type PublisherAdapter,
  PublisherError,
  type PublishResult,
} from "@hypervivid/publishers";
import type { SocialNetwork } from "@hypervivid/core";
import { type ClaimedTarget, type PublishJob, type PublishStore, runPublishCycle, type TargetUpdate } from "./worker";
import { formatForNetwork, inferFormat } from "./format";

const NOW = new Date("2026-12-02T20:00:00Z");

function target(overrides: Partial<ClaimedTarget> = {}): ClaimedTarget {
  return {
    id: "t1",
    postId: "p1",
    network: "linkedin",
    connectionId: "c1",
    attempts: 1,
    idempotencyKey: "key-1",
    remotePublishId: null,
    processingSince: null,
    ...overrides,
  };
}

function job(overrides: Partial<PublishJob> = {}): PublishJob {
  return {
    post: { caption: "Hello", title: null, format: "text", visibility: "public" },
    media: [],
    account: { connectionId: "c1", network: "linkedin", kind: "personal", remoteId: "u1", displayName: "Me" },
    tokens: { accessToken: "a", refreshToken: "r", scopes: [], expiresAt: new Date(NOW.getTime() + 3_600_000) },
    ...overrides,
  };
}

function fakeStore(due: ClaimedTarget[], loaded: PublishJob, processing: ClaimedTarget[] = []) {
  const updates: [string, TargetUpdate][] = [];
  const store: PublishStore & { updates: typeof updates; saved: AuthTokens[]; reconnect: string[] } = {
    updates,
    saved: [],
    reconnect: [],
    failStale: async () => 0,
    claimDue: async () => due,
    claimProcessing: async () => processing,
    loadJob: async () => loaded,
    saveTokens: async (_id, t) => void store.saved.push(t),
    markNeedsReconnect: async (id) => void store.reconnect.push(id),
    updateTarget: async (id, u) => void updates.push([id, u]),
  };
  return store;
}

function fakeAdapter(network: SocialNetwork, publish: () => Promise<PublishResult>, extra: Partial<PublisherAdapter> = {}) {
  return {
    network,
    capabilities: CAPABILITIES[network],
    scopes: [],
    getAuthorizationUrl: () => new URL("https://example.test"),
    exchangeCode: vi.fn(),
    refreshTokens: vi.fn(async (t: AuthTokens) => ({ ...t, accessToken: "fresh", expiresAt: new Date(NOW.getTime() + 3_600_000) })),
    listAccounts: vi.fn(),
    publish: vi.fn(publish),
    getPublishStatus: vi.fn(),
    fetchPostMetrics: vi.fn(),
    fetchAccountMetrics: vi.fn(),
    ...extra,
  } as unknown as PublisherAdapter;
}

const run = (store: PublishStore, adapter: PublisherAdapter | null) =>
  runPublishCycle({ store, getAdapter: () => adapter, now: () => NOW });

describe("publish worker", () => {
  it("publishes a due target and records where it went", async () => {
    const store = fakeStore([target()], job());
    const adapter = fakeAdapter("linkedin", async () => ({
      status: "published",
      remotePostId: "urn:li:share:1",
      url: "https://linkedin.com/x",
      publishedAt: NOW,
    }));
    const summary = await run(store, adapter);
    expect(summary.published).toBe(1);
    expect(store.updates).toEqual([
      ["t1", { status: "published", remotePostId: "urn:li:share:1", remoteUrl: "https://linkedin.com/x", publishedAt: NOW }],
    ]);
    expect(vi.mocked(adapter.publish).mock.calls[0]![1].idempotencyKey).toBe("key-1");
  });

  it("tells TikTok, and only TikTok, which sound was picked for the post", async () => {
    const published = async (): Promise<PublishResult> => ({ status: "published", remotePostId: "1", publishedAt: NOW });
    const video = { id: "m1", kind: "video" as const, mimeType: "video/mp4", sizeBytes: 1000, url: "https://media.test/v.mp4" };
    const withSound = job({
      post: { caption: "Hello", title: "Hello", format: "video", visibility: "public", tiktokSoundId: "7584037896080918529" },
      media: [video],
    });

    const tiktok = fakeAdapter("tiktok", published);
    await run(fakeStore([target({ network: "tiktok" })], withSound), tiktok);
    expect(vi.mocked(tiktok.publish).mock.calls[0]![1].options).toEqual({ musicSoundId: "7584037896080918529" });

    const linkedin = fakeAdapter("linkedin", published);
    const words = job({ post: { caption: "Hello", title: null, format: "text", visibility: "public", tiktokSoundId: "7584037896080918529" } });
    await run(fakeStore([target()], words), linkedin);
    expect(vi.mocked(linkedin.publish).mock.calls[0]![1].options).toBeUndefined();
  });

  it("fails clearly when the network is not set up, without calling anything", async () => {
    const store = fakeStore([target()], job());
    await run(store, null);
    expect(store.updates[0]![1]).toMatchObject({ status: "failed", errorCode: "network_not_configured" });
  });

  it("fails when the account was disconnected", async () => {
    const store = fakeStore([target({ connectionId: null })], job({ account: null, tokens: null }));
    const adapter = fakeAdapter("linkedin", async () => {
      throw new Error("should not publish");
    });
    await run(store, adapter);
    expect(store.updates[0]![1]).toMatchObject({ status: "failed", errorCode: "account_disconnected" });
    expect(adapter.publish).not.toHaveBeenCalled();
  });

  it("refreshes tokens about to expire and saves them before publishing", async () => {
    const soon = job({ tokens: { accessToken: "old", refreshToken: "r", scopes: [], expiresAt: new Date(NOW.getTime() + 30_000) } });
    const store = fakeStore([target()], soon);
    const adapter = fakeAdapter("linkedin", async () => ({ status: "published", remotePostId: "1", publishedAt: NOW }));
    await run(store, adapter);
    expect(store.saved[0]?.accessToken).toBe("fresh");
    expect(vi.mocked(adapter.publish).mock.calls[0]![0].tokens.accessToken).toBe("fresh");
  });

  it("refreshes days ahead for a network that asks for it, and still posts if that early refresh fails", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    const tenDaysOld = job({ tokens: { accessToken: "old", refreshToken: "old", scopes: [], expiresAt: new Date(NOW.getTime() + 40 * DAY) } });
    const published = async (): Promise<PublishResult> => ({ status: "published", remotePostId: "1", publishedAt: NOW });

    const store = fakeStore([target()], tenDaysOld);
    const adapter = fakeAdapter("linkedin", published, { refreshMarginMs: 50 * DAY });
    await run(store, adapter);
    expect(store.saved[0]?.accessToken).toBe("fresh");
    expect(vi.mocked(adapter.publish).mock.calls[0]![0].tokens.accessToken).toBe("fresh");

    const failing = fakeStore([target()], tenDaysOld);
    const refusing = fakeAdapter("linkedin", published, {
      refreshMarginMs: 50 * DAY,
      refreshTokens: vi.fn(async () => {
        throw new PublisherError({ network: "linkedin", code: "auth_expired", message: "Too young to refresh." });
      }),
    });
    await run(failing, refusing);
    expect(failing.reconnect).toEqual([]);
    expect(vi.mocked(refusing.publish).mock.calls[0]![0].tokens.accessToken).toBe("old");
    expect(failing.updates[0]![1]).toMatchObject({ status: "published" });
  });

  it("asks for a reconnect when the network rejects the tokens", async () => {
    const store = fakeStore([target()], job());
    const adapter = fakeAdapter("linkedin", async () => {
      throw new PublisherError({ network: "linkedin", code: "auth_expired", message: "Token revoked." });
    });
    await run(store, adapter);
    expect(store.reconnect).toEqual(["c1"]);
    expect(store.updates[0]![1]).toMatchObject({ status: "failed", errorCode: "auth_expired" });
  });

  it("retries rate limits after the network's wait, then gives up after 3 attempts", async () => {
    const limited = async () => {
      throw new PublisherError({ network: "linkedin", code: "rate_limited", message: "Slow down.", retryAfterMs: 90_000 });
    };
    const first = fakeStore([target({ attempts: 1 })], job());
    await run(first, fakeAdapter("linkedin", limited));
    expect(first.updates[0]![1]).toEqual({
      status: "scheduled",
      nextCheckAt: new Date(NOW.getTime() + 90_000),
      errorCode: "rate_limited",
      lastError: "Slow down.",
    });
    const last = fakeStore([target({ attempts: 3 })], job());
    await run(last, fakeAdapter("linkedin", limited));
    expect(last.updates[0]![1]).toMatchObject({ status: "failed", errorCode: "rate_limited" });
  });

  it("never retries an unexpected error, because the post may already be live", async () => {
    const store = fakeStore([target()], job());
    await run(store, fakeAdapter("linkedin", async () => { throw new TypeError("socket hang up"); }));
    expect(store.updates[0]![1]).toEqual({ status: "failed", errorCode: "unknown", lastError: "socket hang up" });
  });

  it("rejects a post the network cannot take, before calling it", async () => {
    const store = fakeStore([target({ network: "youtube" })], job());
    const adapter = fakeAdapter("youtube", async () => ({ status: "published", remotePostId: "x", publishedAt: NOW }));
    await run(store, adapter);
    expect(store.updates[0]![1]).toMatchObject({ status: "failed", errorCode: "validation_failed" });
    expect(adapter.publish).not.toHaveBeenCalled();
  });

  it("tracks posts the network is still processing, then marks them published", async () => {
    const video = job({
      post: { caption: "clip", title: null, format: "video", visibility: "private" },
      media: [{ id: "m", kind: "video", mimeType: "video/mp4", sizeBytes: 10, url: "https://x/v.mp4" }],
      account: { connectionId: "c1", network: "tiktok", kind: "personal", remoteId: "u", displayName: "Me" },
    });
    const store = fakeStore([target({ network: "tiktok" })], video);
    const adapter = fakeAdapter("tiktok", async () => ({ status: "processing", remotePublishId: "pub_1", checkAfterMs: 10_000 }));
    await run(store, adapter);
    expect(store.updates[0]![1]).toEqual({
      status: "processing",
      remotePublishId: "pub_1",
      nextCheckAt: new Date(NOW.getTime() + 10_000),
      processingSince: NOW,
    });
    expect(vi.mocked(adapter.publish).mock.calls[0]![1].format).toBe("short_video");

    const poll = fakeStore([], video, [target({ network: "tiktok", remotePublishId: "pub_1", processingSince: NOW })]);
    vi.mocked(adapter.getPublishStatus).mockResolvedValue({ status: "published", remotePostId: "v1", publishedAt: NOW });
    await run(poll, adapter);
    expect(poll.updates[0]![1]).toMatchObject({ status: "published", remotePostId: "v1" });
  });

  it("keeps a processing post processing when a token refresh fails briefly, so it is not published twice", async () => {
    const expiring = job({ tokens: { accessToken: "old", refreshToken: "r", scopes: [], expiresAt: new Date(NOW.getTime() + 30_000) } });
    const store = fakeStore([], expiring, [target({ network: "tiktok", remotePublishId: "pub_1", processingSince: NOW })]);
    const adapter = fakeAdapter("tiktok", async () => ({ status: "published", remotePostId: "x", publishedAt: NOW }), {
      refreshTokens: vi.fn(async () => {
        throw new PublisherError({ network: "tiktok", code: "network_unavailable", message: "502" });
      }),
    });
    await run(store, adapter);
    expect(store.updates).toEqual([]);
    expect(adapter.publish).not.toHaveBeenCalled();
  });

  it("records a target that can't be prepared and still sends the rest of the batch", async () => {
    const store = fakeStore([target({ id: "broken" }), target({ id: "fine" })], job());
    const loadJob = store.loadJob;
    store.loadJob = async (t) => {
      if (t.id === "broken") throw new Error("Couldn't sign the media URL.");
      return loadJob(t);
    };
    const adapter = fakeAdapter("linkedin", async () => ({ status: "published", remotePostId: "1", publishedAt: NOW }));
    const summary = await run(store, adapter);
    expect(store.updates[0]).toEqual([
      "broken",
      {
        status: "scheduled",
        nextCheckAt: new Date(NOW.getTime() + 60_000),
        errorCode: "prepare_failed",
        lastError: "Couldn't get this post ready to send: Couldn't sign the media URL.",
      },
    ]);
    expect(store.updates[1]).toEqual(["fine", expect.objectContaining({ status: "published" })]);
    expect(summary).toMatchObject({ published: 1, retrying: 1 });
  });

  it("keeps going when one result can't be saved", async () => {
    const store = fakeStore([target({ id: "a" }), target({ id: "b" })], job());
    const updateTarget = store.updateTarget;
    store.updateTarget = async (id, u) => {
      if (id === "a") throw new Error("connection lost");
      return updateTarget(id, u);
    };
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const adapter = fakeAdapter("linkedin", async () => ({ status: "published", remotePostId: "1", publishedAt: NOW }));
    await run(store, adapter);
    expect(store.updates.map(([id]) => id)).toEqual(["b"]);
    errors.mockRestore();
  });

  it("keeps polling through a transient status-check error", async () => {
    const store = fakeStore([], job(), [target({ remotePublishId: "pub", processingSince: NOW })]);
    const adapter = fakeAdapter("linkedin", async () => ({ status: "published", remotePostId: "1", publishedAt: NOW }));
    vi.mocked(adapter.getPublishStatus).mockRejectedValue(
      new PublisherError({ network: "linkedin", code: "network_unavailable", message: "502" }),
    );
    await run(store, adapter);
    expect(store.updates).toEqual([]);
  });
});

describe("post formats", () => {
  it("infers the format from attachments", () => {
    expect(inferFormat([])).toBe("text");
    expect(inferFormat([{ kind: "image" }])).toBe("image");
    expect(inferFormat([{ kind: "image" }, { kind: "image" }])).toBe("carousel");
    expect(inferFormat([{ kind: "video" }])).toBe("video");
  });

  it("maps a video to each network's name for it", () => {
    expect(formatForNetwork("video", CAPABILITIES.tiktok)).toBe("short_video");
    expect(formatForNetwork("video", CAPABILITIES.youtube)).toBe("video");
    expect(formatForNetwork("image", CAPABILITIES.tiktok)).toBe("carousel");
  });
});
