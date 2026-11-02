import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export interface McpTool {
    name: string;
    description?: string;
    inputSchema: Record<string, unknown>;
}

export interface McpToolResult {
    isError: boolean;
    /** Text content of the result (structured content serialized as JSON when present). */
    text: string;
}

export interface ApiMcpClientOptions {
    url: string;
    token?: string;
    /** If set, only these tool names are exposed. */
    allowedTools?: string[];
    /** If true, only tools annotated with `readOnlyHint: true` are exposed. */
    readOnly?: boolean;
}

/** Thin MCP client for the Mi Vueltica API server (Streamable HTTP transport). */
export default class ApiMcpClient {
    private readonly client = new Client({ name: 'mi-vueltica-crawler', version: '0.0.1' });
    private tools: McpTool[] | null = null;

    constructor(private readonly options: ApiMcpClientOptions) {}

    async connect(): Promise<void> {
        const headers: Record<string, string> = {};
        if (this.options.token) headers.Authorization = `Bearer ${this.options.token}`;
        const transport = new StreamableHTTPClientTransport(new URL(this.options.url), { requestInit: { headers } });
        await this.client.connect(transport);
    }

    async listTools(): Promise<McpTool[]> {
        if (this.tools) return this.tools;

        const all = [];
        let cursor: string | undefined;
        do {
            const page = await this.client.listTools(cursor ? { cursor } : undefined);
            all.push(...page.tools);
            cursor = page.nextCursor;
        } while (cursor);

        const allowed = this.options.allowedTools?.length ? new Set(this.options.allowedTools) : null;
        this.tools = all
            .filter((t) => !allowed || allowed.has(t.name))
            .filter((t) => !this.options.readOnly || t.annotations?.readOnlyHint === true)
            .map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema as Record<string, unknown> }));
        return this.tools;
    }

    async callTool(name: string, args: Record<string, unknown>): Promise<McpToolResult> {
        const tools = await this.listTools();
        if (!tools.some((t) => t.name === name)) {
            return { isError: true, text: `Tool "${name}" is not available.` };
        }

        try {
            const result = await this.client.callTool({ name, arguments: args });
            const text = result.structuredContent
                ? JSON.stringify(result.structuredContent)
                : (Array.isArray(result.content) ? result.content : [])
                      .map((c: any) => (c.type === 'text' ? c.text : JSON.stringify(c)))
                      .join('\n');
            return { isError: result.isError === true, text };
        } catch (err) {
            return { isError: true, text: err instanceof Error ? err.message : String(err) };
        }
    }

    async close(): Promise<void> {
        await this.client.close();
    }
}
