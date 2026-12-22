"use server";

import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

export interface ConsentState {
  error?: string;
}

const input = z.object({
  authorizationId: z.string().min(1).max(200),
  decision: z.enum(["approve", "deny"]),
});

/**
 * Records the person's answer to an AI app asking for access. Supabase Auth
 * answers with the address that sends them back to the app: with a one-time
 * code when approved, with "access denied" otherwise.
 */
export async function decide(_prev: ConsentState, form: FormData): Promise<ConsentState> {
  const parsed = input.safeParse({ authorizationId: form.get("authorization_id"), decision: form.get("decision") });
  if (!parsed.success) return { error: "This request is no longer valid. Start again from your AI app." };
  await requireUser();
  const supabase = await createClient();
  const { authorizationId, decision } = parsed.data;
  const { data, error } =
    decision === "approve"
      ? await supabase.auth.oauth.approveAuthorization(authorizationId, { skipBrowserRedirect: true })
      : await supabase.auth.oauth.denyAuthorization(authorizationId, { skipBrowserRedirect: true });
  if (error || !data?.redirect_url) {
    return { error: "This request has expired or was already answered. Start again from your AI app." };
  }
  redirect(data.redirect_url);
}
