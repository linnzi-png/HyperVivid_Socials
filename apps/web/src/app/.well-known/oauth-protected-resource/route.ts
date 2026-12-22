import { type NextRequest, NextResponse } from "next/server";
import { CORS, resourceMetadata } from "@/lib/mcp/resource";

/** How to sign in to the connector at /api/mcp. Public: it holds only addresses. */
export function GET(request: NextRequest) {
  return NextResponse.json(resourceMetadata(request.nextUrl.origin), {
    headers: { ...CORS, "Cache-Control": "public, max-age=300" },
  });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
