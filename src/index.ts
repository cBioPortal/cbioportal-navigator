#!/usr/bin/env node

/**
 * Application entry point for cBioPortal Navigator MCP server.
 *
 * Supports two transport modes:
 * - stdio mode for local Claude Desktop integration
 * - HTTP mode for remote MCP clients (Streamable HTTP transport)
 *
 * Environment variables:
 * - `MCP_TRANSPORT`: Transport mode ('stdio' or 'http'), defaults to 'stdio'
 * - `CBIOPORTAL_BASE_URL`: Base URL for cBioPortal instance, defaults to https://www.cbioportal.org
 * - `CBIOPORTAL_API_URL`: Address for the navigator's own cBioPortal calls (API and
 *   sessions), e.g. an internal hostname; defaults to `CBIOPORTAL_BASE_URL`
 * - `PORT`: HTTP server port, defaults to 8002 (HTTP mode only)
 * - `MCP_AUTH_MODE`: HTTP mode only. `none` (default) forwards no credentials;
 *   `dat` requires each request to carry the caller's cBioPortal data access
 *   token in `x-auth-token`, checks it with cBioPortal and forwards it;
 *   `oauth` requires an OAuth access token issued by this server after an
 *   upstream OIDC login
 *   (see oauth/config.ts for its settings) and forwards the upstream refresh
 *   token when `OAUTH_FORWARD_REFRESH_TOKEN=true`. See tools/shared/portalAuth.ts.
 * - `CBIOPORTAL_TOKEN`: stdio mode only. cBioPortal data access token forwarded
 *   on every cBioPortal request. Ignored in HTTP mode.
 * - Datadog/OpenTelemetry settings (`DD_AGENT_HOST`, etc.): see telemetry.ts
 *
 * HTTP mode endpoints:
 * - `GET /health`: Health check endpoint returning service status
 * - `POST /mcp`: MCP protocol endpoint for tool invocations
 * - `MCP_AUTH_MODE=oauth` only: OAuth metadata, `/register`, `/authorize`,
 *   `/token`, `/revoke`, `/oauth/consent`, `/oauth/callback` (see oauth/index.ts)
 *
 * @packageDocumentation
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import express from 'express';

import { setConfig } from './tools/shared/config.js';
import {
    TOKEN_HEADER,
    checkPortalToken,
    getAuthMode,
    normalizeToken,
    setProcessPortalToken,
} from './tools/shared/portalAuth.js';
import { initPrompts } from './tools/shared/promptLoader.js';
import { registerTools } from './toolRegistry.js';
import { setupOAuth } from './oauth/index.js';
import { configureTelemetry, shutdownTelemetry } from './telemetry.js';
import { GIT_VERSION } from './version.js';

function createMcpServer(): McpServer {
    const server = new McpServer({
        name: 'cbioportal-navigator',
        version: '1.0.0',
    });
    registerTools(server);
    return server;
}

async function startStdio() {
    if (process.env.CBIOPORTAL_BASE_URL) {
        setConfig({ baseUrl: process.env.CBIOPORTAL_BASE_URL });
    }

    // Single-user mode: one token for the whole process is safe here.
    setProcessPortalToken(process.env.CBIOPORTAL_TOKEN);

    const server = createMcpServer();
    const transport = new StdioServerTransport();
    await server.connect(transport);

    console.error('cBioPortal Navigator running on stdio');
    console.error(`Version: ${GIT_VERSION}`);
    console.error(
        `Base URL: ${process.env.CBIOPORTAL_BASE_URL || 'https://www.cbioportal.org'}`
    );
    console.error(
        `cBioPortal token: ${process.env.CBIOPORTAL_TOKEN ? 'set' : 'not set'}`
    );

    process.on('SIGINT', async () => {
        await server.close();
        await shutdownTelemetry();
        process.exit(0);
    });
}

async function startHttp() {
    if (process.env.CBIOPORTAL_BASE_URL) {
        setConfig({ baseUrl: process.env.CBIOPORTAL_BASE_URL });
    }

    const authMode = getAuthMode();
    if (process.env.CBIOPORTAL_TOKEN) {
        console.warn(
            'CBIOPORTAL_TOKEN is ignored in HTTP mode; callers must send their own token'
        );
    }

    const app = express();
    app.use(express.json());

    app.get('/health', (req, res) => {
        res.json({
            status: 'ok',
            service: 'cbioportal-navigator',
            version: '1.0.0',
            baseUrl:
                process.env.CBIOPORTAL_BASE_URL || 'https://www.cbioportal.org',
            authMode,
        });
    });

    // dat mode: reject a missing token, or one cBioPortal does not accept,
    // before any MCP handling, so the connection fails at connect time.
    const tokenRefusals = {
        missing: [
            401,
            `Missing ${TOKEN_HEADER} header. This server requires the caller's cBioPortal data access token in the ${TOKEN_HEADER} request header.`,
        ],
        rejected: [
            401,
            `cBioPortal did not accept the token in the ${TOKEN_HEADER} header: it is invalid, expired, or was replaced by a newer token. Download a new data access token from the cBioPortal web page.`,
        ],
        unavailable: [
            503,
            'Could not reach cBioPortal to check the data access token. Try again later.',
        ],
    } as const;
    const requireValidToken = async (
        req: express.Request,
        res: express.Response,
        next: express.NextFunction
    ) => {
        const token = normalizeToken(req.headers[TOKEN_HEADER]);
        const check = token ? await checkPortalToken(token) : 'missing';
        if (check === 'valid') return next();
        const [status, message] = tokenRefusals[check];
        res.status(status).json({
            jsonrpc: '2.0',
            error: { code: -32001, message },
            id: null,
        });
    };
    if (authMode === 'dat') {
        app.post('/mcp', requireValidToken);
    }
    if (authMode === 'oauth') {
        // Behind the ingress, so per-IP rate limits on /authorize see the
        // real client address (one trusted hop).
        app.set('trust proxy', 1);
        app.post('/mcp', setupOAuth(app));
    }

    app.post('/mcp', async (req, res) => {
        try {
            const server = createMcpServer();
            const transport = new StreamableHTTPServerTransport({
                sessionIdGenerator: undefined,
                enableJsonResponse: true,
            });

            res.on('close', () => {
                transport.close();
            });

            await server.connect(transport);
            await transport.handleRequest(req, res, req.body);
        } catch (error) {
            console.error('Error handling MCP request:', error);
            if (!res.headersSent) {
                res.status(500).json({
                    jsonrpc: '2.0',
                    error: { code: -32603, message: 'Internal server error' },
                    id: null,
                });
            }
        }
    });

    // This stateless server only implements request/response over POST. It sends
    // no server-initiated messages, so it does not offer the optional standalone
    // SSE stream (GET) or session teardown (DELETE). Responding 405 tells MCP
    // clients to skip the standalone stream; otherwise they treat the dropped
    // stream as a failure and reconnect indefinitely.
    const methodNotAllowed = (_req: express.Request, res: express.Response) => {
        res.status(405)
            .set('Allow', 'POST')
            .json({
                jsonrpc: '2.0',
                error: { code: -32000, message: 'Method not allowed.' },
                id: null,
            });
    };
    app.get('/mcp', methodNotAllowed);
    app.delete('/mcp', methodNotAllowed);

    const port = parseInt(process.env.PORT || '8002');
    const server = app.listen(port, () => {
        console.log(`cBioPortal Navigator HTTP server running`);
        console.log(`Version: ${GIT_VERSION}`);
        console.log(`MCP endpoint: http://localhost:${port}/mcp`);
        console.log(`Health check: http://localhost:${port}/health`);
        console.log(`Auth mode: ${authMode}`);
        console.log(
            `Base URL: ${process.env.CBIOPORTAL_BASE_URL || 'https://www.cbioportal.org'}`
        );
    });

    process.on('SIGTERM', async () => {
        server.close(async () => {
            await shutdownTelemetry();
            process.exit(0);
        });
    });

    process.on('SIGINT', async () => {
        server.close(async () => {
            await shutdownTelemetry();
            process.exit(0);
        });
    });
}

async function main() {
    initPrompts();
    configureTelemetry();

    const mode = process.env.MCP_TRANSPORT || 'stdio';
    if (mode === 'http') {
        console.log('Starting in HTTP mode (Streamable HTTP transport)');
        await startHttp();
    } else {
        console.error('Starting in stdio mode (for Claude Desktop)');
        await startStdio();
    }
}

main().catch((error) => {
    console.error('Fatal error:', error);
    process.exit(1);
});
