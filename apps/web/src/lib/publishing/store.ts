import "server-only";
import type { AuthTokens, MediaAsset, PostFormat, Visibility } from "@hypervivid/publishers";
import type { SocialNetwork } from "@hypervivid/core";
import type { AdminClient } from "@/lib/supabase/admin";
import { decrypt, encrypt } from "@/lib/crypto";
import type { ClaimedTarget, PublishJob, PublishStore, TargetUpdate } from "./worker";

const MEDIA_URL_TTL_SECONDS = 60 * 60;

interface TargetRow {
  id: string;
  post_id: string;
  network: SocialNetwork;
  connection_id: string | null;
  attempts: number;
  idempotency_key: string;
  remote_publish_id: string | null;
  processing_since: string | null;
}

function toTarget(row: TargetRow): ClaimedTarget {
  return {
    id: row.id,
    postId: row.post_id,
    network: row.network,
    connectionId: row.connection_id,
    attempts: row.attempts,
    idempotencyKey: row.idempotency_key,
    remotePublishId: row.remote_publish_id,
    processingSince: row.processing_since ? new Date(row.processing_since) : null,
  };
}

function check<T>(result: { data: T; error: { message: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what}: ${result.error.message}`);
  return result.data;
}

const date = (value: string | null) => (value ? new Date(value) : undefined);

/** Encrypts and stores tokens for a connection (insert or replace). */
export async function storeTokens(admin: AdminClient, key: CryptoKey, connectionId: string, tokens: AuthTokens) {
  check(
    await admin.from("social_connection_tokens").upsert({
      connection_id: connectionId,
      access_token: await encrypt(key, tokens.accessToken),
      refresh_token: tokens.refreshToken ? await encrypt(key, tokens.refreshToken) : null,
      expires_at: tokens.expiresAt?.toISOString() ?? null,
      refresh_expires_at: tokens.refreshExpiresAt?.toISOString() ?? null,
    }),
    "Saving tokens",
  );
}

/** Reads and decrypts a connection's tokens, or null if it has none. */
export async function loadTokens(
  admin: AdminClient,
  key: CryptoKey,
  connectionId: string,
  scopes: readonly string[],
): Promise<AuthTokens | null> {
  const row = check(
    await admin
      .from("social_connection_tokens")
      .select("access_token, refresh_token, expires_at, refresh_expires_at")
      .eq("connection_id", connectionId)
      .maybeSingle(),
    "Loading tokens",
  );
  if (!row) return null;
  return {
    accessToken: await decrypt(key, row.access_token),
    refreshToken: row.refresh_token ? await decrypt(key, row.refresh_token) : undefined,
    expiresAt: date(row.expires_at),
    refreshExpiresAt: date(row.refresh_expires_at),
    scopes,
  };
}

export function createSupabaseStore(admin: AdminClient, key: CryptoKey): PublishStore {
  return {
    async failStale() {
      return check(await admin.rpc("fail_stale_targets"), "Failing stale targets") as number;
    },

    async claimDue(limit) {
      return (check(await admin.rpc("claim_due_targets", { batch_size: limit }), "Claiming due targets") as TargetRow[]).map(toTarget);
    },

    async claimProcessing(limit) {
      return (
        check(await admin.rpc("claim_processing_targets", { batch_size: limit }), "Claiming processing targets") as TargetRow[]
      ).map(toTarget);
    },

    async loadJob(target): Promise<PublishJob> {
      const row = check(
        await admin.from("posts").select("caption, title, format, visibility, tiktok_sound").eq("id", target.postId).single(),
        "Loading post",
      ) as { caption: string; title: string | null; format: PostFormat; visibility: Visibility; tiktok_sound: { id?: unknown } | null };
      const { tiktok_sound: sound, ...rest } = row;
      const post = { ...rest, tiktokSoundId: typeof sound?.id === "string" ? sound.id : null };

      const mediaRows = check(
        await admin
          .from("post_media")
          .select("id, storage_path, kind, mime_type, size_bytes, width, height, duration_seconds, alt_text")
          .eq("post_id", target.postId)
          .order("position"),
        "Loading media",
      );
      const media: MediaAsset[] = [];
      for (const m of mediaRows ?? []) {
        const signed = check(
          await admin.storage.from("post-media").createSignedUrl(m.storage_path, MEDIA_URL_TTL_SECONDS),
          "Signing media URL",
        );
        media.push({
          id: m.id,
          kind: m.kind,
          mimeType: m.mime_type,
          sizeBytes: Number(m.size_bytes),
          url: signed!.signedUrl,
          width: m.width ?? undefined,
          height: m.height ?? undefined,
          durationSeconds: m.duration_seconds === null ? undefined : Number(m.duration_seconds),
          altText: m.alt_text ?? undefined,
        });
      }

      if (!target.connectionId) return { post, media, account: null, tokens: null };
      const conn = check(
        await admin
          .from("social_connections")
          .select("id, network, account_kind, remote_id, display_name, handle, avatar_url, scopes")
          .eq("id", target.connectionId)
          .maybeSingle(),
        "Loading connection",
      );
      if (!conn) return { post, media, account: null, tokens: null };
      return {
        post,
        media,
        account: {
          connectionId: conn.id,
          network: conn.network,
          kind: conn.account_kind,
          remoteId: conn.remote_id,
          displayName: conn.display_name,
          handle: conn.handle ?? undefined,
          avatarUrl: conn.avatar_url ?? undefined,
        },
        tokens: await loadTokens(admin, key, conn.id, conn.scopes ?? []),
      };
    },

    async saveTokens(connectionId, tokens) {
      await storeTokens(admin, key, connectionId, tokens);
    },

    async markNeedsReconnect(connectionId) {
      check(await admin.from("social_connections").update({ status: "needs_reconnect" }).eq("id", connectionId), "Flagging connection");
    },

    async updateTarget(targetId, update: TargetUpdate) {
      const patch: Record<string, unknown> = { status: update.status };
      switch (update.status) {
        case "published":
          Object.assign(patch, {
            remote_post_id: update.remotePostId,
            remote_url: update.remoteUrl,
            published_at: update.publishedAt.toISOString(),
            error_code: null,
            last_error: null,
            next_check_at: null,
          });
          break;
        case "processing":
          Object.assign(patch, {
            remote_publish_id: update.remotePublishId,
            next_check_at: update.nextCheckAt.toISOString(),
            ...(update.processingSince ? { processing_since: update.processingSince.toISOString() } : {}),
          });
          break;
        case "scheduled":
          Object.assign(patch, {
            next_check_at: update.nextCheckAt.toISOString(),
            error_code: update.errorCode,
            last_error: update.lastError,
          });
          break;
        case "failed":
          Object.assign(patch, { error_code: update.errorCode, last_error: update.lastError, next_check_at: null });
          break;
      }
      check(await admin.from("post_targets").update(patch).eq("id", targetId), "Updating target");
    },
  };
}
