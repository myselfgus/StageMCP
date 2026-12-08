/**
 * DoctorAlias: as ferramentas do DoctorAgent (dr-doctor, src/ferramentas.ts) expostas no dr-mcp como `doctor_<nome>`,
 * para o Claude fazer o que o DoctorAgent faz (pasta do paciente, memórias, transcrição, WSM, WLS, bucket...).
 * A lista vem do próprio dr-doctor (DoctorRPC.ferramentas) e cada chamada roda lá (DoctorRPC.ferramenta):
 * nenhuma ferramenta é copiada para cá.
 *
 * briefing_enviar: guarda o briefing do dia no dr-doctor (medico/briefings/AAAA-MM-DD.md) e manda por e-mail ao
 * médico pelo dr-agenda (AgendaRPC.emailAoMedico, destinatário fixo).
 */
import type { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { agenda, doctor, type FerramentaDoctor } from "./rpc"

const LEITURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const ESCRITA = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const

/** Ferramentas do DoctorAgent que gravam, criam ou mudam algo (as outras só leem). */
const QUE_ESCREVEM = new Set([
  "patient_agent",
  "transcricao",
  "documentacao",
  "painel_linguistico",
  "memoria_central",
  "gerar_imagem",
  "wmm",
  "minha_memoria",
  "agenda_alterar",
  "pagamento",
  "arquivos_paciente",
  "worker_rpc",
])

function out(value: unknown) {
  const structured =
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : { value }
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], structuredContent: structured }
}

/** JSON Schema simples (o das ferramentas do DoctorAgent) → zod. */
export function zDe(s: unknown): z.ZodTypeAny {
  if (!s || typeof s !== "object") return z.any()
  const o = s as Record<string, any>
  const desc = (t: z.ZodTypeAny) => (o.description ? t.describe(String(o.description)) : t)
  if (Array.isArray(o.enum) && o.enum.length && o.enum.every((v: unknown) => typeof v === "string")) {
    return desc(z.enum(o.enum as [string, ...string[]]))
  }
  switch (String(o.type ?? "").toLowerCase()) {
    case "string":
      return desc(z.string())
    case "integer":
      return desc(z.number().int())
    case "number":
      return desc(z.number())
    case "boolean":
      return desc(z.boolean())
    case "array":
      return desc(z.array(zDe(o.items)))
    case "object": {
      const req = new Set<string>(Array.isArray(o.required) ? o.required : [])
      const shape: Record<string, z.ZodTypeAny> = {}
      for (const [k, v] of Object.entries((o.properties ?? {}) as Record<string, unknown>)) {
        shape[k] = req.has(k) ? zDe(v) : zDe(v).optional()
      }
      return desc(z.object(shape).passthrough())
    }
    default:
      return desc(z.any())
  }
}

let cache: { em: number; lista: FerramentaDoctor[] } | null = null
const CACHE_MS = 5 * 60_000

/** Lista das ferramentas do DoctorAgent (5 min em memória; se o dr-doctor não responder, a última lista ou vazia). */
export async function ferramentasDoctor(env: Env): Promise<FerramentaDoctor[]> {
  if (cache && Date.now() - cache.em < CACHE_MS) return cache.lista
  try {
    const lista = await doctor(env).ferramentas()
    cache = { em: Date.now(), lista }
    return lista
  } catch (e) {
    console.error("doctor_ferramentas", e instanceof Error ? e.message : String(e))
    return cache?.lista ?? []
  }
}

export function registrarDoctor(server: McpServer, env: Env, lista: FerramentaDoctor[]) {
  for (const f of lista) {
    const schema = zDe(f.parametros)
    const inputSchema = schema instanceof z.ZodObject ? schema : z.object({}).passthrough()
    server.registerTool(
      `doctor_${f.nome}`,
      {
        title: `DoctorAlias · ${f.nome}`,
        description: `Ferramenta "${f.nome}" do DoctorAgent (dr-doctor), executada lá. ${f.descricao}`,
        inputSchema,
        annotations: QUE_ESCREVEM.has(f.nome) ? ESCRITA : LEITURA,
      },
      async (args: Record<string, unknown>) => out(await doctor(env).ferramenta(f.nome, args ?? {})),
    )
  }

  server.registerTool(
    "briefing_enviar",
    {
      title: "Enviar o briefing ou o encerramento do dia",
      description:
        "Entrega o briefing diário dos pacientes do dia: guarda no dr-doctor (wai-bucket medico/briefings/AAAA-MM-DD.md, " +
        "o mesmo dia sobrescreve) e manda por e-mail ao Dr. Gustavo pelo dr-agenda (de agenda@exemplo.com, " +
        "remetente \"DR Doctor\"; o destinatário é fixo). `texto` em Markdown (vai no arquivo e como texto do e-mail); " +
        "`html` opcional (corpo do e-mail). Com enviar_email=false só guarda. " +
        "tipo=encerramento (resumo da noite) guarda em medico/encerramentos/AAAA-MM-DD.md; o padrão (briefing) em medico/briefings/.",
      inputSchema: z.object({
        dia: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("Dia do briefing (AAAA-MM-DD, São Paulo)."),
        assunto: z.string().trim().min(3).max(200),
        texto: z.string().min(1).max(400_000),
        html: z.string().max(800_000).optional(),
        enviar_email: z.boolean().optional(),
        tipo: z.enum(["briefing", "encerramento"]).optional().describe("briefing (manhã, padrão) ou encerramento (noite)."),
      }),
      annotations: ESCRITA,
    },
    async ({ dia, assunto, texto, html, enviar_email, tipo }) => {
      const r: Record<string, unknown> = {}
      try {
        r.guardado = await doctor(env).guardarBriefing(dia, texto, assunto, tipo === "encerramento" ? "encerramentos" : "briefings")
      } catch (e) {
        r.guardado = { erro: e instanceof Error ? e.message : String(e) }
      }
      if (enviar_email !== false) {
        try {
          r.email = await agenda(env).emailAoMedico({ assunto, texto, html })
        } catch (e) {
          r.email = { erro: e instanceof Error ? e.message : String(e) }
        }
      }
      return out(r)
    },
  )
}
