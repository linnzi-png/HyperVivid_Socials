import { timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { runWorker } from "@/lib/publishing/run";

export const maxDuration = 300;

function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Runs one pass of the publish worker. Called every minute by Supabase Cron
 * (pg_cron + pg_net, see docs/publishing.md) with the CRON_SECRET bearer token.
 */
async function handle(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const summary = await runWorker();
  return NextResponse.json(summary);
}

export const GET = handle;
export const POST = handle;
