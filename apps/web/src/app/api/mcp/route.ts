import { type NextRequest, NextResponse } from "next/server";
import { authenticate } from "@/lib/mcp/auth";
import { handleMessage, parseBody } from "@/lib/mcp/protocol";
import { CORS, resourceMetadataUrl } from "@/lib/mcp/resource";
import { SERVER, TOOLS } from "@/lib/mcp/tools";

export const maxDuration = 60;

/** The largest request body the connector reads. A caption is at most 70,000 characters. */
const MAX_BODY_BYTES = 400_000;

function unauthorized(request: NextRequest) {
  // The 401 and this header are what start the sign-in in Claude and ChatGPT.
  return NextResponse.json(
    { error: "unauthorized", error_description: "Sign in to Amplivid to use this connector." },
    {
      status: 401,
      headers: { ...CORS, "WWW-Authenticate": `Bearer resource_metadata="${resourceMetadataUrl(request.nextUrl.origin)}"` },
    },
  );
}

/**
 * Amplivid's connector for AI assistants (Model Context Protocol). An app such
 * as Claude or ChatGPT sends one JSON-RPC message per request with the token
 * the person approved, and gets one JSON answer back.
 */
export async function POST(request: NextRequest) {
  const session = await authenticate(request.headers.get("authorization"));
  if (!session) return unauthorized(request);

  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) {
    return NextResponse.json({ error: "That request is too large." }, { status: 413, headers: CORS });
  }
  const body = parseBody(text);
  if (!body.ok) return NextResponse.json(body.response, { status: 400, headers: CORS });

  const response = await handleMessage(body.message, SERVER, TOOLS, session);
  // Notifications get no answer, only an acknowledgement.
  if (!response) return new NextResponse(null, { status: 202, headers: CORS });
  return NextResponse.json(response, { headers: { ...CORS, "Cache-Control": "no-store" } });
}

/** The connector never pushes messages on its own, so there is no stream to open. */
export async function GET(request: NextRequest) {
  const session = await authenticate(request.headers.get("authorization"));
  if (!session) return unauthorized(request);
  return new NextResponse(null, { status: 405, headers: { ...CORS, Allow: "POST" } });
}

export function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS });
}
