import { appUrl } from "@/lib/networks";
import { supabaseEnv } from "@/lib/supabase/env";

/** Where the connector lives. AI apps compare this, character for character, with the address the person typed. */
export function mcpUrl(origin: string): string {
  return `${appUrl(origin)}/api/mcp`;
}

/** Where AI apps read how to sign in to the connector (RFC 9728). */
export function resourceMetadataUrl(origin: string): string {
  return `${appUrl(origin)}/.well-known/oauth-protected-resource/api/mcp`;
}

/**
 * OAuth protected resource metadata: tells an AI app that Supabase Auth is
 * the sign-in server for the connector. The app then finds Supabase's own
 * endpoints, registers itself, and sends the person to /oauth/consent.
 */
export function resourceMetadata(origin: string) {
  return {
    resource: mcpUrl(origin),
    authorization_servers: [`${supabaseEnv().url.replace(/\/$/, "")}/auth/v1`],
    bearer_methods_supported: ["header"],
    resource_name: "Amplivid",
  };
}

/** Headers that let browser-based AI apps call the connector. It takes a token, never cookies, so any origin is fine. */
export const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, MCP-Protocol-Version, Mcp-Session-Id",
  "Access-Control-Expose-Headers": "WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
} as const;
