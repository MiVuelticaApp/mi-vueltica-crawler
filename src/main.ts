import type { ParseAction } from './interfaces/IAIParser.js';
import type SourceAdapter from './interfaces/ISource.js';
import ApiMcpClient from './mcp/ApiMcpClient.js';
import DeepSeekParser from './parsers/DeepSeekParser.js';
import mcjSource from './sources/mcj.js';

// Load .env if present; real environment variables (e.g. in Docker) take precedence.
try {
    process.loadEnvFile();
} catch {
    // No .env file — rely on the process environment.
}

const env = (name: string) => process.env[name]?.trim() || undefined;

const missing = ['DEEPSEEK_API_KEY', 'MCP_SERVER_URL'].filter((name) => !env(name));
if (missing.length) {
    console.error(`Missing required env vars: ${missing.join(', ')}. See .env.example.`);
    process.exit(1);
}

const dryRun = env('AI_DRY_RUN') === 'true';
const maxItems = env('MAX_ITEMS') ? Number(env('MAX_ITEMS')) : Infinity;

const mcp = new ApiMcpClient({
    url: env('MCP_SERVER_URL')!,
    token: env('MCP_SERVER_TOKEN'),
    allowedTools: env('MCP_ALLOWED_TOOLS')?.split(',').map((s) => s.trim()).filter(Boolean),
    readOnly: dryRun,
});
await mcp.connect();

const tools = await mcp.listTools();
console.log(`MCP connected${dryRun ? ' (dry run)' : ''} — tools: ${tools.map((t) => t.name).join(', ') || '(none)'}`);

const parser = new DeepSeekParser(mcp, {
    apiKey: env('DEEPSEEK_API_KEY')!,
    model: env('DEEPSEEK_MODEL'),
    maxSteps: env('AI_MAX_STEPS') ? Number(env('AI_MAX_STEPS')) : undefined,
    dryRun,
});

const sources: SourceAdapter[] = [mcjSource];

try {
    for (const source of sources) {
        const counts: Record<ParseAction | 'rejected', number> = { created: 0, updated: 0, skipped: 0, failed: 0, rejected: 0 };
        let processed = 0;

        // Items are processed sequentially so duplicate checks see what the previous item created.
        for await (const { url, externalId } of source.discover()) {
            if (processed >= maxItems) break;
            processed++;

            try {
                const raw = await source.extract(url);
                const reason = source.prefilter?.(raw) ?? null;
                if (reason) {
                    counts.rejected++;
                    console.warn(`[${source.id}] rejected (${reason}) ${externalId}`);
                    continue;
                }

                const result = await parser.parse({ source: source.id, externalId, url, raw });
                counts[result.action]++;
                const ids = [result.eventId && `event=${result.eventId}`, result.placeId && `place=${result.placeId}`].filter(Boolean).join(' ');
                const tools = result.toolCalls.map((c) => (c.ok ? c.name : `${c.name}!`)).join(' → ');
                console.log(`[${source.id}] ${result.action} ${externalId}${ids ? ` (${ids})` : ''} — ${result.reason}`);
                if (tools) console.log(`    tools: ${tools}`);
            } catch (err) {
                counts.failed++;
                console.error(`[${source.id}] failed ${url}:`, err instanceof Error ? err.message : err);
            }
        }

        console.log(`[${source.id}] done —`, Object.entries(counts).map(([k, v]) => `${k}: ${v}`).join(', '));
    }
} finally {
    await mcp.close();
}
