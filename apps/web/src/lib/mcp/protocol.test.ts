import { describe, expect, it } from "vitest";
import { handleMessage, parseBody, pickVersion, PROTOCOL_VERSIONS, type ServerInfo, type Tool } from "./protocol";

const server: ServerInfo = { name: "test", title: "Test", version: "1.0.0", instructions: "Be careful." };

const calls: unknown[] = [];
const tools: Tool<{ who: string }>[] = [
  {
    name: "read_thing",
    title: "Read a thing",
    description: "Reads.",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
    run: async (args, context) => {
      calls.push(args);
      return { text: `hello ${context.who}`, data: { who: context.who } };
    },
  },
  {
    name: "write_thing",
    title: "Write a thing",
    description: "Writes.",
    inputSchema: { type: "object", properties: {} },
    readOnly: false,
    run: async () => ({ text: "No.", failed: true }),
  },
  {
    name: "broken",
    title: "Broken",
    description: "Throws.",
    inputSchema: { type: "object", properties: {} },
    readOnly: true,
    run: async () => {
      throw new Error("secret database detail");
    },
  },
];

const ask = (message: unknown) => handleMessage(message, server, tools, { who: "dana" });

describe("pickVersion", () => {
  it("keeps a version we speak and falls back to the newest otherwise", () => {
    expect(pickVersion("2025-03-26")).toBe("2025-03-26");
    expect(pickVersion("1999-01-01")).toBe(PROTOCOL_VERSIONS[0]);
    expect(pickVersion(undefined)).toBe(PROTOCOL_VERSIONS[0]);
  });
});

describe("handleMessage", () => {
  it("answers initialize with the server's details and guidance", async () => {
    const response = await ask({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } });
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "test", title: "Test", version: "1.0.0" },
        instructions: "Be careful.",
      },
    });
  });

  it("gives no answer to notifications and stray responses", async () => {
    expect(await ask({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeNull();
    expect(await ask({ jsonrpc: "2.0", id: 4, result: {} })).toBeNull();
  });

  it("lists tools and marks which ones only read", async () => {
    const response = await ask({ jsonrpc: "2.0", id: "a", method: "tools/list" });
    const listed = (response as { result: { tools: { name: string; annotations: Record<string, unknown> }[] } }).result.tools;
    expect(listed.map((t) => t.name)).toEqual(["read_thing", "write_thing", "broken"]);
    expect(listed[0]!.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false, openWorldHint: false });
    expect(listed[1]!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false, openWorldHint: true });
  });

  it("runs a tool with its arguments and the caller's context", async () => {
    const response = await ask({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "read_thing", arguments: { x: 1 } } });
    expect(calls.at(-1)).toEqual({ x: 1 });
    expect(response).toEqual({
      jsonrpc: "2.0",
      id: 2,
      result: { content: [{ type: "text", text: "hello dana" }], structuredContent: { who: "dana" }, isError: false },
    });
  });

  it("reports a tool that refuses as a tool error, not a protocol error", async () => {
    const response = await ask({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "write_thing" } });
    expect(response).toEqual({ jsonrpc: "2.0", id: 3, result: { content: [{ type: "text", text: "No." }], isError: true } });
  });

  it("hides the details when a tool throws", async () => {
    const response = await ask({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "broken" } });
    expect(JSON.stringify(response)).not.toContain("secret");
    expect(response).toMatchObject({ id: 5, error: { code: -32603 } });
  });

  it("refuses unknown tools, unknown methods, batches and malformed messages", async () => {
    expect(await ask({ jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "nope" } })).toMatchObject({ error: { code: -32602 } });
    expect(await ask({ jsonrpc: "2.0", id: 7, method: "resources/list" })).toMatchObject({ id: 7, error: { code: -32601 } });
    expect(await ask([{ jsonrpc: "2.0", id: 8, method: "ping" }])).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await ask({ id: 9, method: "ping" })).toMatchObject({ id: null, error: { code: -32600 } });
    expect(await ask("ping")).toMatchObject({ error: { code: -32600 } });
    expect(await ask({ jsonrpc: "2.0", id: 10, method: "ping" })).toEqual({ jsonrpc: "2.0", id: 10, result: {} });
  });
});

describe("parseBody", () => {
  it("reads JSON and reports anything else as a parse error", () => {
    expect(parseBody('{"a":1}')).toEqual({ ok: true, message: { a: 1 } });
    expect(parseBody("{nope")).toMatchObject({ ok: false, response: { id: null, error: { code: -32700 } } });
  });
});
