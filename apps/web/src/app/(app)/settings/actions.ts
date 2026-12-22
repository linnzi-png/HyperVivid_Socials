"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { revokeConnection } from "@/lib/connect/revoke";
import { removeFolder } from "@/lib/storage-cleanup";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export interface SettingsState {
  error?: string;
  message?: string;
}

const nameInput = z.string().trim().min(1, "Enter a name.").max(80, "Use 80 characters or fewer.");

export async function updateName(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const parsed = nameInput.safeParse(form.get("displayName"));
  if (!parsed.success) return { error: parsed.error.issues[0]?.message };
  const user = await requireUser();
  const supabase = await createClient();
  const { error } = await supabase.from("profiles").update({ display_name: parsed.data }).eq("id", user.id);
  if (error) return { error: "Couldn't save your name. Try again." };
  refresh();
  return { message: "Saved." };
}

/** What the person must type to confirm. */
const DELETE_WORD = "DELETE";

/**
 * Deletes the signed-in account and everything it owns, in an order that
 * never leaves data behind an account that no longer exists:
 * 1. uploaded files (stop on failure, nothing else has changed yet),
 * 2. each network's access, revoked at the network (best effort),
 * 3. the account itself; the database then removes its workspaces, posts,
 *    connections and encrypted tokens by cascade.
 */
export async function deleteAccount(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  if (String(form.get("confirm") ?? "").trim() !== DELETE_WORD) {
    return { error: `Type ${DELETE_WORD} to confirm.` };
  }
  const user = await requireUser();
  const supabase = await createClient();

  // Read through RLS: only workspaces this person is a member of come back, and only the ones they own are deleted.
  const { data: owned, error: ownedError } = await supabase
    .from("workspace_members")
    .select("workspace_id")
    .eq("user_id", user.id)
    .eq("role", "owner");
  if (ownedError) return { error: "Couldn't load your account. Try again." };
  const workspaceIds = (owned ?? []).map((m) => m.workspace_id as string);

  let admin;
  try {
    admin = createAdminClient();
    const bucket = admin.storage.from("post-media");
    for (const id of workspaceIds) await removeFolder(bucket, id);
  } catch (error) {
    console.error("Account deletion stopped before anything was deleted", error);
    return { error: "We couldn't delete your files, so your account was left as it is. Try again, or email us and we'll do it for you." };
  }

  if (workspaceIds.length) {
    const { data: connections } = await admin
      .from("social_connections")
      .select("id, network, scopes")
      .in("workspace_id", workspaceIds);
    await Promise.all((connections ?? []).map((c) => revokeConnection(admin, c)));
  }

  const { error: deleteError } = await admin.auth.admin.deleteUser(user.id);
  if (deleteError) {
    console.error("Deleting the auth user failed", deleteError);
    return { error: "Your files were deleted, but closing the account failed. Try again, or email us and we'll finish it." };
  }
  await supabase.auth.signOut();
  redirect("/account-deleted");
}

const clientIdInput = z.string().min(1).max(200);

/** Takes away an AI app's access to this account. The app has to ask again to get it back. */
export async function revokeAiApp(_prev: SettingsState, form: FormData): Promise<SettingsState> {
  const parsed = clientIdInput.safeParse(form.get("clientId"));
  if (!parsed.success) return { error: "That app was not found." };
  await requireUser();
  const supabase = await createClient();
  const { error } = await supabase.auth.oauth.revokeGrant({ clientId: parsed.data });
  if (error) return { error: "Couldn't remove that app. Try again." };
  refresh();
  return { message: "Removed." };
}
