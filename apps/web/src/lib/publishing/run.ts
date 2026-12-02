import "server-only";
import { tokenKey } from "@/lib/crypto";
import { getAdapter } from "@/lib/networks";
import { createAdminClient } from "@/lib/supabase/admin";
import { createSupabaseStore } from "./store";
import { runPublishCycle, type RunSummary } from "./worker";

/** One pass of the publish worker against the real database. */
export async function runWorker(): Promise<RunSummary> {
  const store = createSupabaseStore(createAdminClient(), await tokenKey());
  return runPublishCycle({ store, getAdapter });
}
