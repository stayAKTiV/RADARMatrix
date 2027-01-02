import { SUPPORTED_PROTOCOL_VERSIONS } from "@modelcontextprotocol/sdk/types.js";

export const SUPPORTED_MCP_PROTOCOL_VERSIONS = [...SUPPORTED_PROTOCOL_VERSIONS];

export function protocolVersionError(body: unknown): string | null {
  if (!body || typeof body !== "object") return null;
  const message = body as { method?: unknown; params?: { protocolVersion?: unknown } };
  if (message.method !== "initialize") return null;
  const requested = message.params?.protocolVersion;
  if (requested === undefined) return null;
  if (typeof requested !== "string" || !SUPPORTED_MCP_PROTOCOL_VERSIONS.includes(requested)) {
    return `Unsupported MCP protocol version: ${String(requested)}. Supported versions: ${SUPPORTED_MCP_PROTOCOL_VERSIONS.join(", ")}`;
  }
  return null;
}
