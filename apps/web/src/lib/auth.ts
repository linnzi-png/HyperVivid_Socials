import "server-only";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export interface CurrentUser {
  id: string;
  email: string | null;
}

/** The signed-in user, verified with Supabase Auth, or null. */
export async function getUser(): Promise<CurrentUser | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? null };
}

/** The signed-in user; sends anyone else to sign in. */
export async function requireUser(): Promise<CurrentUser> {
  const user = await getUser();
  if (!user) redirect("/sign-in");
  return user;
}

export interface Workspace {
  id: string;
  name: string;
}

/**
 * The creator's own workspace (every sign-up gets one). Read through RLS, so
 * it can only ever return a workspace the user belongs to.
 */
export async function requireWorkspace(): Promise<{ user: CurrentUser; workspace: Workspace }> {
  const user = await requireUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("workspace_members")
    .select("role, workspaces (id, name)")
    .eq("user_id", user.id)
    .order("role", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not load your workspace: ${error.message}`);
  const ws = data?.workspaces as unknown as Workspace | null | undefined;
  if (!ws) throw new Error("Your account has no workspace. Contact support.");
  return { user, workspace: { id: ws.id, name: ws.name } };
}
