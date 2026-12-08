/**
 * dr-mcp — MCP remoto do ecossistema exemplo.com.
 * Superfícies: MCP (/mcp, Streamable HTTP, sem estado) e /health.
 * Sem Access/OAuth nesta etapa.
 */
import { createMcpHandler } from "agents/mcp/server"
import { buildMcpServer } from "./mcp"
import { ferramentasDoctor } from "./doctor"
import { agenda } from "./rpc"

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }

async function saude(env: Env) {
  const checar = async (nome: string, f: () => Promise<unknown>) => {
    try {
      await f()
      return [nome, "ok"] as const
    } catch (e) {
      return [nome, e instanceof Error ? e.message.slice(0, 200) : String(e)] as const
    }
  }
  const r = await Promise.all([
    checar("dr-agenda", () => agenda(env).health()),
    checar("dr-clientes", () => (env.CLIENTES as unknown as { search(q: string): Promise<unknown> }).search("zz")),
    checar("wtm", () => env.WTM_DB.prepare("SELECT 1").first()),
    checar("site", () => env.SITE_DB.prepare("SELECT 1").first()),
  ])
  return { ok: r.every(([, v]) => v === "ok"), servico: "dr-mcp", mcp: "/mcp", ligacoes: Object.fromEntries(r) }
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const p = new URL(request.url).pathname
    if (p === "/mcp" || p.startsWith("/mcp/")) {
      const doctorFerramentas = await ferramentasDoctor(env)
      return createMcpHandler(() => buildMcpServer(env, doctorFerramentas), { route: "/mcp" })(request, env, ctx)
    }
    if (p === "/health" || p === "/") {
      return new Response(JSON.stringify(await saude(env)), { headers: JSON_HEADERS })
    }
    return new Response(JSON.stringify({ error: "rota não encontrada" }), { status: 404, headers: JSON_HEADERS })
  },
} satisfies ExportedHandler<Env>
