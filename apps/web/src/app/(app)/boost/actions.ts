"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { requireWorkspace } from "@/lib/auth";
import { ruleError, ruleInput, type RuleInput } from "@/lib/boost";
import { boostSupport, decideBoost, runBoosts } from "@/lib/boost-data";
import { syncStats } from "@/lib/stats-data";
import { createClient } from "@/lib/supabase/server";

export type BoostResult = { ok: true; note?: string } | { ok: false; error: string };

export async function addRule(raw: RuleInput): Promise<BoostResult> {
  const parsed = ruleInput.safeParse(raw);
  if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "That rule isn't valid." };
  const input = parsed.data;
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();

  // Read through RLS: only an account in the caller's own workspace comes back.
  const { data: conn, error: connError } = await supabase
    .from("social_connections")
    .select("id, network, scopes")
    .eq("workspace_id", workspace.id)
    .eq("id", input.connectionId)
    .maybeSingle();
  if (connError) return { ok: false, error: ruleError(connError) };
  if (!conn) return { ok: false, error: "That account is no longer connected." };
  const support = boostSupport(conn.network, (conn.scopes as string[] | null) ?? []);
  if (!support.stats) return { ok: false, error: "Amplivid can't read post numbers for this account yet, so a rule would never run." };
  if (input.action === "reply_link" && support.comment !== "yes") {
    return {
      ok: false,
      error:
        support.comment === "reconnect"
          ? "Connect this account again on the Accounts page first, so Amplivid is allowed to comment."
          : "This network doesn't let apps like Amplivid comment. Choose \"Post it again\" instead.",
    };
  }

  const { error } = await supabase.from("boost_rules").insert({
    connection_id: input.connectionId,
    metric: input.metric,
    threshold: input.threshold,
    action: input.action,
    message: input.action === "reply_link" ? input.message : "",
    link: input.action === "reply_link" ? input.link : null,
    automatic: input.automatic,
  });
  if (error) return { ok: false, error: ruleError(error) };
  refresh();
  return { ok: true };
}

const idInput = z.uuid();

export async function setRuleEnabled(ruleId: string, enabled: boolean): Promise<BoostResult> {
  if (!idInput.safeParse(ruleId).success) return { ok: false, error: "That rule was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("boost_rules").update({ enabled }).eq("workspace_id", workspace.id).eq("id", ruleId);
  if (error) return { ok: false, error: ruleError(error) };
  refresh();
  return { ok: true };
}

export async function removeRule(ruleId: string): Promise<BoostResult> {
  if (!idInput.safeParse(ruleId).success) return { ok: false, error: "That rule was not found." };
  const { workspace } = await requireWorkspace();
  const supabase = await createClient();
  const { error } = await supabase.from("boost_rules").delete().eq("workspace_id", workspace.id).eq("id", ruleId);
  if (error) return { ok: false, error: ruleError(error) };
  refresh();
  return { ok: true };
}

/** Approve, skip or retry one caught post. An approved one is done right away. */
export async function answerBoost(actionId: string, decision: "approve" | "skip" | "retry"): Promise<BoostResult> {
  if (!idInput.safeParse(actionId).success) return { ok: false, error: "That was not found." };
  // The workspace comes from the signed-in user's membership, never from the request.
  const { workspace } = await requireWorkspace();
  try {
    const changed = await decideBoost(workspace.id, actionId, decision);
    if (!changed) {
      refresh();
      return { ok: false, error: "This was already answered. The page now shows where it stands." };
    }
    if (decision !== "skip") await runBoosts(workspace.id);
    refresh();
    return { ok: true };
  } catch (error) {
    console.error("Answering a boost failed", error);
    return { ok: false, error: "Couldn't save that. Try again." };
  }
}

/** Reads fresh numbers (as often as the networks allow) and runs the rules now. */
export async function checkNow(): Promise<BoostResult> {
  const { workspace } = await requireWorkspace();
  try {
    await syncStats(workspace.id);
    const run = await runBoosts(workspace.id);
    refresh();
    const caught = run.caught === 0 ? "No new posts reached their number." : `${run.caught} ${run.caught === 1 ? "post" : "posts"} reached ${run.caught === 1 ? "its" : "their"} number.`;
    return { ok: true, note: caught };
  } catch (error) {
    console.error("Checking boosts failed", error);
    return { ok: false, error: "Couldn't check right now. Try again in a few minutes." };
  }
}
