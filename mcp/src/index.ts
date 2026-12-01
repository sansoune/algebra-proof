/**
 * Welcome to Cloudflare Workers! This is your first worker.
 *
 * - Run `npm run dev` in your terminal to start a development server
 * - Open a browser tab at http://localhost:8787/ to see your worker in action
 * - Run `npm run deploy` to publish your worker
 *
 * Bind resources to your worker in `wrangler.jsonc`. After adding bindings, a type definition for the
 * `Env` object can be regenerated with `npm run cf-typegen`.
 *
 * Learn more at https://developers.cloudflare.com/workers/
 * 
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { runNerdamerOp, verifyAlgebraicIdentity } from "./nerdamerEngine.js";

export interface Env {
  MCP_API_KEY?: string;
  LEAN_RUNNER_URL?: string;
  LEAN_RUNNER_SECRET?: string;
}

interface LeanRunnerResponse {
  verified: boolean;
  usedSorry?: boolean;
  usedAxiom?: boolean;
  stdout?: string;
  stderr?: string;
}

function createMcpServer(env: Env): McpServer {
  const server = new McpServer({
    name: "algebra-proof-responder",
    version: "1.0.0",
  });

  // Tool 1: Fast symbolic algebra via Nerdamer (executes inside Cloudflare Worker)
  server.tool(
    "algebra_compute",
    "Simplify, expand, factor, or solve an algebraic expression using Nerdamer CAS.",
    {
      expression: z.string().min(1).max(2000),
      operation: z
        .enum(["simplify", "expand", "factor", "solve"])
        .default("simplify"),
      variable: z.string().min(1).max(16).default("x"),
    },
    async ({ expression, operation, variable }) => {
      try {
        const result = runNerdamerOp(expression, operation, variable);
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(
                { operation, input: expression, result },
                null,
                2
              ),
            },
          ],
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error:
                  err instanceof Error
                    ? err.message
                    : "Nerdamer evaluation failed",
              }),
            },
          ],
          isError: true,
        };
      }
    }
  );

  server.tool(
    "verify_algebra_identity",
    "Verify whether LHS = RHS holds identically and return a counterexample if false.",
    {
      lhs: z.string().min(1).max(1500),
      rhs: z.string().min(1).max(1500),
      variables: z.array(z.string()).default(["x", "y", "z"]),
    },
    async ({ lhs, rhs, variables }) => {
      try {
        const report = verifyAlgebraicIdentity(lhs, rhs, variables);
        return {
          content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
          isError: !report.equivalent,
        };
      } catch (err) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                error:
                  err instanceof Error ? err.message : "Verification error",
              }),
            },
          ],
          isError: true,
        };
      }
    }
  );

  // Tool 3: Formal Lean 4 theorem verification (forwards to Render Free Lean 4 runner)
  server.tool(
    "verify_lean4_proof",
    "Type-check a core Lean 4 theorem and proof snippet to formally certify a claim without Mathlib.",
    {
      leanCode: z.string().min(1).max(15000),
    },
    async ({ leanCode }) => {
      if (/\bsorry\b/.test(leanCode)) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                verified: false,
                usedSorry: true,
                error: "Proof contains 'sorry' and is incomplete.",
              }),
            },
          ],
          isError: true,
        };
      }

      if (/\baxiom\b/.test(leanCode)) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                verified: false,
                usedAxiom: true,
                error: "Custom 'axiom' declarations are disallowed.",
              }),
            },
          ],
          isError: true,
        };
      }

      if (!env.LEAN_RUNNER_URL) {
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                verified: false,
                error: "LEAN_RUNNER_URL is not configured on this Worker.",
              }),
            },
          ],
          isError: true,
        };
      }

      // 55-second timeout handles Render Free tier cold starts (~40-50s wake-up)
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 55_000);

      try {
        const res = await fetch(
          `${env.LEAN_RUNNER_URL.replace(/\/$/, "")}/verify`,
          {
            method: "POST",
            signal: controller.signal,
            headers: {
              "Content-Type": "application/json",
              ...(env.LEAN_RUNNER_SECRET
                ? { Authorization: `Bearer ${env.LEAN_RUNNER_SECRET}` }
                : {}),
            },
            body: JSON.stringify({ leanCode }),
          }
        );

        const data = (await res.json()) as LeanRunnerResponse;
        return {
          content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
          isError: !data.verified,
        };
      } catch (err) {
        const isAbort = err instanceof Error && err.name === "AbortError";
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                verified: false,
                status: isAbort ? "lean_runner_cold_start" : "lean_runner_error",
                message: isAbort
                  ? "Render Lean 4 container is waking up from sleep. Retry verify_lean4_proof in 15 seconds, or use verify_algebra_identity."
                  : err instanceof Error
                    ? err.message
                    : "Failed to reach Lean 4 runner",
              }),
            },
          ],
          isError: true,
        };
      } finally {
        clearTimeout(timeout);
      }
    }
  );

  return server;
}

export default {
	async fetch(request, env, ctx): Promise<Response> {
		const url = new URL(request.url);

    // Public health check
    if (url.pathname === "/" || url.pathname === "/health") {
      return Response.json({
        status: "ok",
        service: "algebra-proof-mcp",
        leanConfigured: Boolean(env.LEAN_RUNNER_URL),
      });
    }

    if (url.pathname !== "/mcp") {
      return new Response("Not Found", { status: 404 });
    }

    // Bearer auth check
    if (env.MCP_API_KEY) {
      const auth = request.headers.get("Authorization");
      if (auth !== `Bearer ${env.MCP_API_KEY}`) {
        return Response.json({ error: "Unauthorized" }, { status: 401 });
      }
    }

    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    const server = createMcpServer(env);
    await server.connect(transport);
    return transport.handleRequest(request);
	},
} satisfies ExportedHandler<Env>;
