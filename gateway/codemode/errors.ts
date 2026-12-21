// Only fixed diagnostics may reach MCP clients. Never wrap a guest or upstream message.
export class MetaError extends Error {}
