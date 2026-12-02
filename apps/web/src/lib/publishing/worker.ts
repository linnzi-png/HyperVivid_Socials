import {
  type AuthTokens,
  type ConnectedAccount,
  type MediaAsset,
  type PostFormat,
  type PublisherAdapter,
  type PublishResult,
  type Visibility,
  isPublisherError,
  validatePost,
} from "@hypervivid/publishers";
import type { SocialNetwork } from "@hypervivid/core";
import { formatForNetwork } from "./format";

/**
 * The publish worker. Each run:
 * 1. fails targets stuck mid-publish (never retried, so nothing posts twice),
 * 2. claims due targets and publishes them,
 * 3. polls targets the network is still processing.
 * The database claim functions guarantee one worker per target; this file
 * only decides what happens to a claimed target.
 */

export const MAX_ATTEMPTS = 3;
const REFRESH_MARGIN_MS = 2 * 60_000;
const PROCESSING_GIVE_UP_MS = 24 * 60 * 60_000;

export interface ClaimedTarget {
  id: string;
  postId: string;
  network: SocialNetwork;
  connectionId: string | null;
  attempts: number;
  idempotencyKey: string;
  remotePublishId: string | null;
  /** When the network first said it was processing this post. */
  processingSince: Date | null;
}

export interface PublishJob {
  post: { caption: string; title: string | null; format: PostFormat; visibility: Visibility };
  media: MediaAsset[];
  account: (ConnectedAccount & { connectionId: string }) | null;
  tokens: AuthTokens | null;
}

export type TargetUpdate =
  | { status: "published"; remotePostId: string; remoteUrl: string | null; publishedAt: Date }
  | { status: "processing"; remotePublishId: string; nextCheckAt: Date; processingSince?: Date }
  | { status: "scheduled"; nextCheckAt: Date; errorCode: string; lastError: string }
  | { status: "failed"; errorCode: string; lastError: string };

/** Everything the worker needs from storage. Supabase in production, memory in tests. */
export interface PublishStore {
  failStale(): Promise<number>;
  claimDue(limit: number): Promise<ClaimedTarget[]>;
  claimProcessing(limit: number): Promise<ClaimedTarget[]>;
  loadJob(target: ClaimedTarget): Promise<PublishJob>;
  saveTokens(connectionId: string, tokens: AuthTokens): Promise<void>;
  markNeedsReconnect(connectionId: string): Promise<void>;
  updateTarget(targetId: string, update: TargetUpdate): Promise<void>;
}

export interface WorkerDeps {
  store: PublishStore;
  /** The adapter for a network, or null when its developer app is not set up. */
  getAdapter(network: SocialNetwork): PublisherAdapter | null;
  now?: () => Date;
  batchSize?: number;
}

export interface RunSummary {
  stale: number;
  published: number;
  processing: number;
  retrying: number;
  failed: number;
}

export async function runPublishCycle(deps: WorkerDeps): Promise<RunSummary> {
  const now = deps.now ?? (() => new Date());
  const summary: RunSummary = { stale: 0, published: 0, processing: 0, retrying: 0, failed: 0 };
  const count = (u: TargetUpdate) => {
    if (u.status === "published") summary.published++;
    else if (u.status === "processing") summary.processing++;
    else if (u.status === "scheduled") summary.retrying++;
    else summary.failed++;
  };

  summary.stale = await deps.store.failStale();

  for (const target of await deps.store.claimDue(deps.batchSize ?? 10)) {
    const update = await publishTarget(deps, target, now);
    await deps.store.updateTarget(target.id, update);
    count(update);
  }

  for (const target of await deps.store.claimProcessing(deps.batchSize ?? 20)) {
    const update = await checkTarget(deps, target, now);
    if (update) {
      await deps.store.updateTarget(target.id, update);
      count(update);
    }
  }
  return summary;
}

function failed(errorCode: string, lastError: string): TargetUpdate {
  return { status: "failed", errorCode, lastError };
}

/** Resolves adapter, account and fresh tokens, or the failure that stops the target. */
async function prepare(
  deps: WorkerDeps,
  target: ClaimedTarget,
  now: () => Date,
): Promise<{ adapter: PublisherAdapter; job: PublishJob; tokens: AuthTokens } | TargetUpdate> {
  const adapter = deps.getAdapter(target.network);
  if (!adapter) {
    return failed("network_not_configured", "Publishing to this network is not switched on yet.");
  }
  const job = await deps.store.loadJob(target);
  if (!job.account || !job.tokens) {
    return failed("account_disconnected", "This account was disconnected. Reconnect it and reschedule the post.");
  }

  let tokens = job.tokens;
  const expiresAt = tokens.expiresAt?.getTime();
  if (expiresAt !== undefined && expiresAt - REFRESH_MARGIN_MS <= now().getTime()) {
    if (!tokens.refreshToken) {
      await deps.store.markNeedsReconnect(job.account.connectionId);
      return failed("auth_expired", "The connection to this account expired. Reconnect it and reschedule the post.");
    }
    try {
      tokens = await adapter.refreshTokens(tokens);
      await deps.store.saveTokens(job.account.connectionId, tokens);
    } catch (error) {
      return fromError(deps, job, target, error, now);
    }
  }
  return { adapter, job, tokens };
}

async function publishTarget(deps: WorkerDeps, target: ClaimedTarget, now: () => Date): Promise<TargetUpdate> {
  const ready = await prepare(deps, target, now);
  if ("status" in ready) return ready;
  const { adapter, job, tokens } = ready;

  const request = {
    account: job.account!,
    format: formatForNetwork(job.post.format, adapter.capabilities),
    caption: job.post.caption,
    title: job.post.title ?? undefined,
    media: job.media,
    visibility: job.post.visibility,
    idempotencyKey: target.idempotencyKey,
  };
  const issues = [...validatePost(adapter.capabilities, request), ...(adapter.validate?.(request) ?? [])];
  if (issues.length > 0) {
    return failed("validation_failed", issues.map((i) => i.message).join(" "));
  }

  try {
    const update = fromResult(await adapter.publish({ tokens }, request), now);
    return update.status === "processing" ? { ...update, processingSince: now() } : update;
  } catch (error) {
    return fromError(deps, job, target, error, now);
  }
}

async function checkTarget(deps: WorkerDeps, target: ClaimedTarget, now: () => Date): Promise<TargetUpdate | null> {
  if (!target.remotePublishId) return failed("unknown", "Lost track of this post at the network.");
  const since = target.processingSince?.getTime() ?? now().getTime();
  if (now().getTime() - since > PROCESSING_GIVE_UP_MS) {
    return failed("processing_timeout", "The network did not finish processing this post within a day. Check it there.");
  }
  const ready = await prepare(deps, target, now);
  if ("status" in ready) return ready;
  try {
    return fromResult(await ready.adapter.getPublishStatus({ tokens: ready.tokens }, target.remotePublishId), now);
  } catch (error) {
    const update = await fromError(deps, ready.job, target, error, now);
    // A failed status check is not a failed post: keep polling on transient errors.
    if (update.status === "scheduled") return null;
    return update;
  }
}

function fromResult(result: PublishResult, now: () => Date): TargetUpdate {
  if (result.status === "published") {
    return { status: "published", remotePostId: result.remotePostId, remoteUrl: result.url ?? null, publishedAt: result.publishedAt };
  }
  return {
    status: "processing",
    remotePublishId: result.remotePublishId,
    nextCheckAt: new Date(now().getTime() + Math.max(result.checkAfterMs, 5_000)),
  };
}

async function fromError(
  deps: WorkerDeps,
  job: PublishJob,
  target: ClaimedTarget,
  error: unknown,
  now: () => Date,
): Promise<TargetUpdate> {
  if (!isPublisherError(error)) {
    // Unknown outcome: the network may have accepted the post, so never retry.
    return failed("unknown", error instanceof Error ? error.message : "Publishing failed for an unknown reason.");
  }
  if (error.code === "auth_expired" && job.account) {
    await deps.store.markNeedsReconnect(job.account.connectionId);
  }
  if (error.retryable && target.attempts < MAX_ATTEMPTS) {
    const backoffMs = error.retryAfterMs ?? 60_000 * 2 ** (target.attempts - 1);
    return {
      status: "scheduled",
      nextCheckAt: new Date(now().getTime() + backoffMs),
      errorCode: error.code,
      lastError: error.message,
    };
  }
  return failed(error.code, error.message);
}
