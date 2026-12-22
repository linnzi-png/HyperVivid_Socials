/**
 * The Model Context Protocol, as far as Amplivid's connector needs it: JSON-RPC
 * over one HTTP endpoint ("Streamable HTTP" without streaming). Every request
 * gets a JSON answer; nothing is kept between requests. Kept free of server
 * imports so it can be tested on its own.
 */

/** Protocol versions this server can speak, newest first. */
export const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26"] as const;

export interface ToolResult {
  /** What the assistant reads. */
  text: string;
  /** The same facts as data, for apps that read structured results. */
  data?: Record<string, unknown>;
  /** True when the tool could not do what was asked; the text says why. */
  failed?: boolean;
}

export interface Tool<Context> {
  name: string;
  title: string;
  description: string;
  /** JSON Schema of the arguments. */
  inputSchema: Record<string, unknown>;
  /** True when the tool only reads. Apps ask the person before running the others. */
  readOnly: boolean;
  run(args: unknown, context: Context): Promise<ToolResult>;
}

export interface ServerInfo {
  name: string;
  title: string;
  version: string;
  /** Guidance the assistant gets when it connects. Apps may only read the first 512 characters. */
  instructions: string;
}

type Id = string | number;
interface RpcRequest {
  jsonrpc: "2.0";
  id?: Id;
  method: string;
  params?: unknown;
}
export type RpcResponse =
  | { jsonrpc: "2.0"; id: Id; result: unknown }
  | { jsonrpc: "2.0"; id: Id | null; error: { code: number; message: string } };

const PARSE_ERROR = -32700;
const INVALID_REQUEST = -32600;
const METHOD_NOT_FOUND = -32601;
const INVALID_PARAMS = -32602;
const INTERNAL_ERROR = -32603;

function fail(id: Id | null, code: number, message: string): RpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRequest(value: unknown): value is RpcRequest {
  if (!isObject(value) || value.jsonrpc !== "2.0" || typeof value.method !== "string") return false;
  return value.id === undefined || typeof value.id === "string" || typeof value.id === "number";
}

/** The version to answer `initialize` with: the client's own when we speak it, otherwise our newest. */
export function pickVersion(requested: unknown): string {
  return (PROTOCOL_VERSIONS as readonly string[]).includes(requested as string) ? (requested as string) : PROTOCOL_VERSIONS[0];
}

function describe<Context>(tool: Tool<Context>) {
  return {
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema,
    annotations: {
      title: tool.title,
      readOnlyHint: tool.readOnly,
      // No tool deletes or overwrites anything; the ones that write add a post.
      destructiveHint: false,
      idempotentHint: tool.readOnly,
      // A post that goes out reaches people outside Amplivid.
      openWorldHint: !tool.readOnly,
    },
  };
}

/**
 * Answers one message. Returns null when the message needs no answer (a
 * notification, or a response to something we never asked).
 */
export async function handleMessage<Context>(
  message: unknown,
  server: ServerInfo,
  tools: readonly Tool<Context>[],
  context: Context,
): Promise<RpcResponse | null> {
  if (Array.isArray(message)) return fail(null, INVALID_REQUEST, "Send one message at a time.");
  if (!isRequest(message)) {
    // A response or something unreadable. Responses are dropped; the rest is an error.
    if (isObject(message) && message.jsonrpc === "2.0" && ("result" in message || "error" in message)) return null;
    return fail(null, INVALID_REQUEST, "That is not a JSON-RPC 2.0 request.");
  }
  const { id, method } = message;
  if (id === undefined) return null; // A notification, such as notifications/initialized.

  switch (method) {
    case "initialize": {
      const params = isObject(message.params) ? message.params : {};
      return {
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: pickVersion(params.protocolVersion),
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: server.name, title: server.title, version: server.version },
          instructions: server.instructions,
        },
      };
    }
    case "ping":
      return { jsonrpc: "2.0", id, result: {} };
    case "tools/list":
      return { jsonrpc: "2.0", id, result: { tools: tools.map(describe) } };
    case "tools/call": {
      const params = isObject(message.params) ? message.params : {};
      const tool = tools.find((t) => t.name === params.name);
      if (!tool) return fail(id, INVALID_PARAMS, `There is no tool called ${JSON.stringify(params.name ?? null)}.`);
      let result: ToolResult;
      try {
        result = await tool.run(params.arguments ?? {}, context);
      } catch (error) {
        console.error(`MCP tool ${tool.name} failed`, error);
        return fail(id, INTERNAL_ERROR, "Amplivid could not finish that. Try again.");
      }
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [{ type: "text", text: result.text }],
          ...(result.data ? { structuredContent: result.data } : {}),
          isError: result.failed === true,
        },
      };
    }
    default:
      return fail(id, METHOD_NOT_FOUND, `Amplivid does not support ${method}.`);
  }
}

/** Reads a request body as one JSON-RPC message. */
export function parseBody(text: string): { ok: true; message: unknown } | { ok: false; response: RpcResponse } {
  try {
    return { ok: true, message: JSON.parse(text) };
  } catch {
    return { ok: false, response: fail(null, PARSE_ERROR, "The request body is not valid JSON.") };
  }
}
