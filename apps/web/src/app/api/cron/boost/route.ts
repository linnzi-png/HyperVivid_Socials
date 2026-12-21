import { timingSafeEqual } from "node:crypto";
import { type NextRequest, NextResponse } from "next/server";
import { runAllBoosts } from "@/lib/boost-data";

export const maxDuration = 300;

function authorized(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const given = Buffer.from(request.headers.get("authorization") ?? "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/**
 * Reads fresh post numbers and runs the boost rules for every workspace that
 * has one switched on. Called every 30 minutes by Supabase Cron (see
 * docs/publishing.md) with the CRON_SECRET bearer token.
 */
async function handle(request: NextRequest) {
  if (!authorized(request)) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  return NextResponse.json(await runAllBoosts());
}

export const GET = handle;
export const POST = handle;
