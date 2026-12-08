/**
 * Servidor MCP do dr-mcp em https://mcp.exemplo.com/mcp (Streamable HTTP, sem estado).
 * Cada ferramenta chama o worker dono do dado; o dr-mcp não guarda nada.
 */
import { McpServer } from "@modelcontextprotocol/server"
import { z } from "zod"
import { sincronizar } from "./avaliacoes"
import { interpretarPedido } from "./ia"
import { agenda, clientes, wtm, type Horario } from "./rpc"
import { hojeSP, inicioDoDia, localSP, paraIso, rotulo, somarDias } from "./tempo"
import { registrarDoctor } from "./doctor"
import type { FerramentaDoctor } from "./rpc"

const LEITURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const
const ESCRITA = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const
const APAGA = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false } as const
const EXTERNA = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const

const ID = z.string().trim().min(1).max(100)
// Aceita true/false também como texto ("true"/"false"): clientes com o schema antigo mandam string.
const SIM_NAO = z.preprocess((v) => (v === "true" ? true : v === "false" ? false : v), z.boolean())
const TIPO = z.enum(["initial", "return", "therapy", "test"])
const PROVEDOR = z.enum(["mercadopago", "infinitepay"])

function out(value: unknown) {
  const structured =
    value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : { value }
  return { content: [{ type: "text" as const, text: JSON.stringify(value, null, 2) }], structuredContent: structured }
}

const brl = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" })

const TIPOS: Record<string, string> = { initial: "primeira consulta", return: "retorno", therapy: "terapia", test: "teste" }

/** Linha curta de um horário, com os links que o médico usa. */
function resumo(h: Horario) {
  return {
    id: h.id,
    quando: rotulo(h.starts_at),
    inicio: localSP(h.starts_at),
    fim: localSP(h.ends_at),
    paciente: h.person_name || null,
    titulo: h.title,
    tipo: TIPOS[h.visit_kind] ?? h.visit_kind,
    status: h.status,
    pacote: h.series_weeks > 1 ? `${h.series_index + 1}/${h.series_weeks}` : null,
    cobranca: h.require_payment
      ? {
          situacao: h.payment_status,
          valor: h.amount_label ?? (h.amount_cents / 100).toFixed(2),
          ...(h.discount_cents && h.discount_cents > 0
            ? {
                desconto: brl(h.discount_cents),
                desconto_em: h.discount_pix_only ? "só Pix" : "Pix e cartão",
                valor_com_desconto: brl(h.discounted_cents ?? h.amount_cents - h.discount_cents),
              }
            : {}),
          por: h.pay_provider_label ?? h.pay_provider ?? null,
          prazo: h.payment_deadline_label ?? null,
        }
      : "sem cobrança",
    ficha_preenchida: h.intake_done ?? null,
    links: {
      sala_medico: h.host_url ?? null,
      sala_paciente: h.patient_url ?? null,
      confirmacao: h.confirm_url ?? null,
      pagamento: h.pay_url ?? null,
      whatsapp: h.whatsapp_url ?? null,
      comprovante: h.ip_receipt_url ?? null,
    },
  }
}

function horarioDe(r: Record<string, any> | null, id: string) {
  if (!r) throw new Error(`Horário não encontrado: ${id}`)
  return r.appointment ? { ...r, appointment: resumo(r.appointment as Horario) } : r
}

/** Janela [de, ate) em dias de São Paulo. */
function janela(de?: string, ate?: string, dias?: number) {
  const inicio = de ?? hojeSP()
  const fim = ate ?? somarDias(inicio, Math.max(1, dias ?? 7))
  return { from: inicioDoDia(inicio), to: inicioDoDia(fim), de: inicio, ate: fim }
}

export function buildMcpServer(env: Env, doctorFerramentas: FerramentaDoctor[] = []): McpServer {
  const server = new McpServer(
    { name: "dr-mcp", version: "0.1.0", title: "dr-mcp — ecossistema exemplo.com" },
    {
      instructions:
        "Ferramentas do consultório do Dr. Gustavo Mendes e Silva. Datas sem fuso são de São Paulo (AAAA-MM-DDTHH:MM). " +
        "agenda_* mexe nos horários (dr-agenda); pagamento_* nos links e confirmações (Mercado Pago ou InfinitePay); " +
        "pacientes_* no cadastro (dr-clientes); teleconsulta_salas e transcricoes mostram as salas e o que foi transcrito (wtm); " +
        "site_* lê e altera o conteúdo do exemplo.com no D1. interpretar_pedido transforma um pedido em texto livre " +
        "nos argumentos de agenda_criar (Clef e Clairic, Workers AI) sem criar nada. Confirme com o médico antes de criar, apagar ou cobrar. " +
        "doctor_* são as ferramentas do DoctorAgent (dr-doctor), executadas lá: pasta do paciente, memórias, transcrição, WSM, WLS, bucket. " +
        "briefing_enviar guarda o briefing do dia no dr-doctor e manda por e-mail ao médico. " +
        "mensagem_paciente monta a mensagem ao paciente no modelo do consultório: manda o e-mail (cópia oculta ao médico, com anexos da pasta arquivos/ do paciente) e devolve o texto de WhatsApp com link wa.me; enviar=false só mostra a prévia. " +
        "Arquivos do paciente: patients/<slug>/arquivos/<tipo>/ (receitas, exames, atestados, recibos, outros, enviados), dono PatientAgent (wsk).",
    },
  )

  // ── Agenda ──────────────────────────────────────────────────────────────

  server.registerTool(
    "agenda_listar",
    {
      title: "Ver a agenda",
      description:
        "Horários entre `de` e `ate` (AAAA-MM-DD, São Paulo; `ate` não incluso). Sem datas: hoje e os próximos `dias` (padrão 7). " +
        "Cada horário traz paciente, tipo, situação, cobrança e links (sala do médico, sala do paciente, confirmação, pagamento, WhatsApp).",
      inputSchema: z.object({
        de: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        ate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
        dias: z.number().int().min(1).max(90).optional(),
        incluir_cancelados: z.boolean().optional(),
      }),
      annotations: LEITURA,
    },
    async ({ de, ate, dias, incluir_cancelados }) => {
      const j = janela(de, ate, dias)
      const rows = await agenda(env).listAppointments({ from: j.from, to: j.to })
      const lista = rows.filter((h) => incluir_cancelados || h.status !== "cancelled").map(resumo)
      return out({ de: j.de, ate: j.ate, total: lista.length, horarios: lista })
    },
  )

  server.registerTool(
    "agenda_horario",
    { title: "Um horário", description: "Todos os dados de um horário pelo `id`.", inputSchema: z.object({ id: ID }), annotations: LEITURA },
    async ({ id }) => {
      const h = await agenda(env).getAppointment(id)
      if (!h) throw new Error(`Horário não encontrado: ${id}`)
      return out({ ...resumo(h), email: h.person_email, whatsapp: h.person_whatsapp, notas: h.notes, user_id: h.user_id ?? null, lead: h.lead_status })
    },
  )

  server.registerTool(
    "agenda_criar",
    {
      title: "Agendar",
      description:
        "Cria um horário. `inicio` em São Paulo (AAAA-MM-DDTHH:MM). `tipo`: initial (primeira consulta), return, therapy, test. " +
        "`semanas` > 1 em therapy cria o pacote semanal (um link paga todas). `pagamento_por`: mercadopago (padrão) ou infinitepay; " +
        "`valor_reais` muda o valor (sem ele vale a tabela do meio de pagamento; em therapy é por sessão). " +
        "`desconto_reais`: desconto em reais sobre o total (no pacote, sobre o pacote inteiro); na InfinitePay vira desconto percentual no checkout, em Pix e cartão; com `desconto_so_pix: true`, só no Pix. " +
        "`user_id` (de pacientes_buscar) usa o cadastro e a sala fixa do paciente. `criar_sala` cria a sala de teleconsulta; " +
        "O convite vai por e-mail ao paciente automaticamente; `enviar_email: false` cria sem mandar. `cobrar: false` cria sem cobrança. `modalidade`: online (padrão) ou presencial.",
      inputSchema: z.object({
        inicio: z.string().min(10),
        tipo: TIPO.optional(),
        duracao_min: z.number().int().min(10).max(480).optional(),
        semanas: z.number().int().min(1).max(24).optional(),
        pagamento_por: PROVEDOR.optional(),
        valor_reais: z.number().min(0).max(5000).optional(),
        desconto_reais: z.number().min(0).max(5000).optional(),
        desconto_so_pix: SIM_NAO.optional(),
        cobrar: z.boolean().optional(),
        paciente_nome: z.string().max(120).optional(),
        paciente_email: z.string().max(200).optional(),
        paciente_whatsapp: z.string().max(30).optional(),
        user_id: z.string().uuid().optional(),
        titulo: z.string().max(200).optional(),
        notas: z.string().max(2000).optional(),
        criar_sala: z.boolean().optional(),
        enviar_email: z.boolean().optional(),
        modalidade: z.enum(["online", "presencial"]).optional(),
      }),
      annotations: ESCRITA,
    },
    async (a) => {
      const tipo = a.tipo ?? "initial"
      const semanas = tipo === "therapy" ? (a.semanas ?? 1) : 1
      const valorCents =
        a.valor_reais === undefined ? undefined : Math.round(a.valor_reais * 100) * (tipo === "therapy" ? semanas : 1)
      // Convite por e-mail ao paciente: automático quando há e-mail (informado ou no cadastro); enviar_email: false desliga.
      let enviarEmail = a.enviar_email
      if (enviarEmail === undefined) {
        let email = a.paciente_email?.trim() || ""
        if (!email && a.user_id) {
          const cad = (await clientes(env).get(a.user_id).catch(() => null)) as { email?: string | null } | null
          email = cad?.email?.trim() || ""
        }
        enviarEmail = Boolean(email)
      }
      const r = await agenda(env).createAppointment({
        title: a.titulo?.trim() || (tipo === "therapy" ? "Sessão de terapia" : tipo === "return" ? "Retorno" : "Consulta"),
        starts_at: paraIso(a.inicio),
        duration_min: a.duracao_min,
        visit_kind: tipo,
        weeks: tipo === "therapy" ? semanas : undefined,
        pay_provider: a.pagamento_por,
        amount_cents: a.cobrar === false ? undefined : valorCents,
        discount_cents:
          a.cobrar === false || a.desconto_reais === undefined ? undefined : Math.round(a.desconto_reais * 100),
        discount_pix_only: a.cobrar === false || a.desconto_reais === undefined ? undefined : Boolean(a.desconto_so_pix),
        require_payment: a.cobrar === false ? false : undefined,
        person_name: a.paciente_nome ?? "",
        person_email: a.paciente_email ?? "",
        person_whatsapp: a.paciente_whatsapp ?? "",
        user_id: a.user_id,
        notes: a.notas ?? "",
        create_meeting: a.criar_sala ?? true,
        modality: a.modalidade,
        send_email: enviarEmail,
      })
      return out({ ...horarioDe(r, "novo"), sessoes_criadas: r?.series_count ?? 1 })
    },
  )

  server.registerTool(
    "agenda_alterar",
    {
      title: "Alterar horário",
      description:
        "Remarca (`inicio`, `duracao_min`), muda situação (`status`: scheduled, confirmed, done, cancelled, no_show), notas, tipo, modalidade (online ou presencial), " +
        "meio de pagamento, valor ou desconto de um horário. `valor_reais` e `desconto_reais` são do total (no pacote, do pacote inteiro); " +
        "`desconto_reais: 0` tira o desconto. `desconto_so_pix`: true = desconto só no Pix; false = Pix e cartão. Mudar meio de pagamento, valor ou desconto gera link novo; horário já pago não troca de meio.",
      inputSchema: z.object({
        id: ID,
        inicio: z.string().min(10).optional(),
        duracao_min: z.number().int().min(10).max(480).optional(),
        status: z.enum(["scheduled", "confirmed", "done", "cancelled", "no_show"]).optional(),
        notas: z.string().max(2000).optional(),
        titulo: z.string().min(1).max(200).optional(),
        tipo: TIPO.optional(),
        pagamento_por: PROVEDOR.optional(),
        modalidade: z.enum(["online", "presencial"]).optional(),
        valor_reais: z.number().min(0).max(5000).optional(),
        desconto_reais: z.number().min(0).max(5000).optional(),
        desconto_so_pix: SIM_NAO.optional(),
        paciente_nome: z.string().max(120).optional(),
        paciente_email: z.string().max(200).optional(),
        paciente_whatsapp: z.string().max(30).optional(),
        lead_status: z.enum(["new", "contacted", "waiting_pay", "converted", "lost", "done"]).optional(),
        lead_notas: z.string().max(4000).optional(),
      }),
      annotations: ESCRITA,
    },
    async (a) => {
      const patch: Record<string, unknown> = {}
      if (a.inicio) {
        patch.starts_at = paraIso(a.inicio)
        const atual = await agenda(env).getAppointment(a.id)
        if (!atual) throw new Error(`Horário não encontrado: ${a.id}`)
        const dur = a.duracao_min ?? Math.round((Date.parse(atual.ends_at) - Date.parse(atual.starts_at)) / 60000)
        patch.ends_at = new Date(Date.parse(patch.starts_at as string) + dur * 60000).toISOString()
      } else if (a.duracao_min) {
        const atual = await agenda(env).getAppointment(a.id)
        if (!atual) throw new Error(`Horário não encontrado: ${a.id}`)
        patch.ends_at = new Date(Date.parse(atual.starts_at) + a.duracao_min * 60000).toISOString()
      }
      if (a.status) patch.status = a.status
      if (a.notas !== undefined) patch.notes = a.notas
      if (a.titulo) patch.title = a.titulo
      if (a.tipo) patch.visit_kind = a.tipo
      if (a.pagamento_por) patch.pay_provider = a.pagamento_por
      if (a.modalidade) patch.modality = a.modalidade
      if (a.valor_reais !== undefined) patch.amount_cents = Math.round(a.valor_reais * 100)
      if (a.desconto_reais !== undefined) patch.discount_cents = Math.round(a.desconto_reais * 100)
      if (a.desconto_so_pix !== undefined) patch.discount_pix_only = a.desconto_so_pix
      if (a.paciente_nome !== undefined) patch.person_name = a.paciente_nome
      if (a.paciente_email !== undefined) patch.person_email = a.paciente_email
      if (a.paciente_whatsapp !== undefined) patch.person_whatsapp = a.paciente_whatsapp
      if (a.lead_status) patch.lead_status = a.lead_status
      if (a.lead_notas !== undefined) patch.lead_notes = a.lead_notas
      const h = await agenda(env).updateAppointment(a.id, patch)
      if (!h) throw new Error(`Horário não encontrado: ${a.id}`)
      return out(resumo(h))
    },
  )

  server.registerTool(
    "agenda_apagar",
    {
      title: "Apagar horário",
      description: "Apaga um horário (só esse, não o pacote inteiro). Para manter o registro, prefira agenda_alterar com status cancelled.",
      inputSchema: z.object({ id: ID }),
      annotations: APAGA,
    },
    async ({ id }) => {
      const r = await agenda(env).deleteAppointment(id)
      if (!r) throw new Error(`Horário não encontrado: ${id}`)
      return out({ apagado: id })
    },
  )

  server.registerTool(
    "agenda_enviar_convite",
    {
      title: "Enviar convite por e-mail",
      description: "Manda ao paciente o e-mail com data, sala e link de pagamento (com o arquivo de calendário), e cópia ao médico. `email` troca o endereço antes.",
      inputSchema: z.object({ id: ID, email: z.string().email().optional() }),
      annotations: EXTERNA,
    },
    async ({ id, email }) => out(horarioDe(await agenda(env).sendEmail(id, email), id)),
  )

  server.registerTool(
    "agenda_criar_sala",
    { title: "Criar sala de teleconsulta", description: "Cria a sala de teleconsulta do horário (ou de todas as semanas do pacote).", inputSchema: z.object({ id: ID }), annotations: ESCRITA },
    async ({ id }) => out(horarioDe(await agenda(env).createMeeting(id), id)),
  )

  server.registerTool(
    "agenda_leads",
    { title: "Leads", description: "Pessoas que preencheram a ficha de confirmação, com a etapa (novo, contatado, aguardando pagamento, convertido, perdido, concluído).", inputSchema: z.object({}), annotations: LEITURA },
    async () => {
      const r = await agenda(env).listLeads()
      const leads = (r.leads ?? []).map((h: Horario & { lead_status_label?: string; referral_source?: string }) => ({
        ...resumo(h),
        etapa: h.lead_status_label ?? h.lead_status,
        como_conheceu: h.referral_source ?? null,
      }))
      return out({ contagem: r.counts, leads })
    },
  )

  server.registerTool(
    "agenda_calendario",
    { title: "Link do calendário", description: "Endereço do calendário da agenda para assinar no iPhone, Mac ou Google.", inputSchema: z.object({}), annotations: LEITURA },
    async () => out(await agenda(env).icsUrl()),
  )

  // ── Pagamentos ──────────────────────────────────────────────────────────

  server.registerTool(
    "pagamento_pendentes",
    {
      title: "Pagamentos pendentes",
      description: "Horários com cobrança ainda não paga entre hoje e os próximos `dias` (padrão 30), com prazo e link.",
      inputSchema: z.object({ dias: z.number().int().min(1).max(120).optional(), desde_dias_atras: z.number().int().min(0).max(60).optional() }),
      annotations: LEITURA,
    },
    async ({ dias, desde_dias_atras }) => {
      const de = somarDias(hojeSP(), -(desde_dias_atras ?? 0))
      const j = janela(de, undefined, (dias ?? 30) + (desde_dias_atras ?? 0))
      const rows = await agenda(env).listAppointments({ from: j.from, to: j.to })
      const pend = rows.filter(
        (h) => h.require_payment && h.status !== "cancelled" && !["paid", "exempt"].includes(h.payment_status) && (h.series_index ?? 0) === 0,
      )
      return out({ de: j.de, ate: j.ate, total: pend.length, pendentes: pend.map(resumo) })
    },
  )

  server.registerTool(
    "pagamento_link",
    { title: "Gerar link de pagamento", description: "Gera (ou reaproveita) o link de pagamento do horário no meio de pagamento dele.", inputSchema: z.object({ id: ID }), annotations: EXTERNA },
    async ({ id }) => out(horarioDe(await agenda(env).checkout(id), id)),
  )

  server.registerTool(
    "pagamento_conferir",
    {
      title: "Conferir pagamento",
      description: "Confere no Mercado Pago ou na InfinitePay se o horário foi pago e atualiza a agenda (libera a sala quando pago). `payment_id` só para o Mercado Pago.",
      inputSchema: z.object({ id: ID, payment_id: z.string().max(60).optional() }),
      annotations: EXTERNA,
    },
    async ({ id, payment_id }) => out(horarioDe(await agenda(env).syncPayment(id, payment_id), id)),
  )

  server.registerTool(
    "pagamento_liberar",
    { title: "Liberar sem cobrança", description: "Marca o horário (e o pacote) como liberado sem pagamento e abre a sala.", inputSchema: z.object({ id: ID, motivo: z.string().max(200).optional() }), annotations: ESCRITA },
    async ({ id, motivo }) => out(horarioDe(await agenda(env).unlock(id, motivo), id)),
  )

  server.registerTool(
    "pagamento_bloquear",
    { title: "Desfazer liberação", description: "Desfaz a liberação manual (volta a exigir pagamento). Não mexe em pagamento já confirmado pelo provedor.", inputSchema: z.object({ id: ID }), annotations: ESCRITA },
    async ({ id }) => out(horarioDe(await agenda(env).lock(id), id)),
  )

  server.registerTool(
    "pagamento_configuracao",
    { title: "Preços e meios de pagamento", description: "Tabela de preços de cada meio de pagamento e quais estão configurados na agenda.", inputSchema: z.object({}), annotations: LEITURA },
    async () => {
      const h = await agenda(env).health()
      return out({
        mercado_pago: { ativo: h.mercadoPago, precos_centavos: h.prices },
        infinitepay: { ativo: h.infinitePay, precos_centavos: h.prices_infinitepay, opcoes_na_tela: { initial: [40000, 45000], return: [30000, 35000], therapy: [20000, 25000] } },
      })
    },
  )

  // ── Pacientes ───────────────────────────────────────────────────────────

  server.registerTool(
    "pacientes_buscar",
    {
      title: "Buscar paciente",
      description: "Busca no cadastro (dr-clientes) por nome, CPF, e-mail ou WhatsApp. Devolve `user_id` para agenda_criar.",
      inputSchema: z.object({ busca: z.string().min(2).max(80) }),
      annotations: LEITURA,
    },
    async ({ busca }) => out({ pacientes: await clientes(env).search(busca) }),
  )

  server.registerTool(
    "paciente",
    {
      title: "Cadastro do paciente",
      description: "Cadastro completo de um paciente pelo `user_id`, com os horários dele na agenda (últimos 180 dias e próximos 180).",
      inputSchema: z.object({ user_id: z.string().uuid() }),
      annotations: LEITURA,
    },
    async ({ user_id }) => {
      const cad = await clientes(env).get(user_id)
      if (!cad) throw new Error(`Paciente não encontrado: ${user_id}`)
      const j = janela(somarDias(hojeSP(), -180), somarDias(hojeSP(), 180))
      const rows = await agenda(env).listAppointments({ from: j.from, to: j.to })
      return out({ cadastro: cad, horarios: rows.filter((h) => h.user_id === user_id).map(resumo) })
    },
  )

  server.registerTool(
    "paciente_conversa",
    {
      title: "Conversa do paciente",
      description:
        "Conversa do paciente na página dele (paciente.exemplo.com) com o agente do consultório, da mais antiga para a mais nova, " +
        "com os arquivos enviados (chave no wai-bucket, em patients/{slug}/uploads/). Informe `user_id` (de pacientes_buscar) ou `slug`.",
      inputSchema: z.object({
        user_id: z.string().uuid().optional(),
        slug: z.string().min(2).max(140).optional(),
        limite: z.number().int().min(1).max(2000).optional(),
      }),
      annotations: LEITURA,
    },
    async ({ user_id, slug, limite }) => {
      let s = slug
      let nome: unknown = undefined
      if (user_id) {
        const cad = await clientes(env).get(user_id)
        if (!cad) throw new Error(`Paciente não encontrado: ${user_id}`)
        s = String(cad.slug)
        nome = cad.nome
      }
      if (!s) throw new Error("Informe user_id ou slug")
      const mensagens = await clientes(env).conversa(s, limite ?? 500)
      return out({ paciente: nome ?? s, slug: s, total: mensagens.length, mensagens })
    },
  )

  server.registerTool(
    "mensagem_paciente",
    {
      title: "Mensagem ao paciente",
      description:
        "Mensagem ao paciente no modelo do consultório: e-mail com cópia oculta ao médico; WhatsApp devolvido como texto formatado e link wa.me para o médico enviar. " +
        "Informe o paciente por `user_id`, `slug` ou `nome`; se houver mais de um, devolve a lista para escolher e não envia. `enviar: false` só devolve a prévia. " +
        "`anexos`: até 5 chaves de arquivos do próprio paciente em patients/<slug>/arquivos/<tipo>/ (receitas, exames, atestados, recibos, outros, enviados), que vão anexados no e-mail.",
      inputSchema: z.object({
        user_id: z.string().uuid().optional(),
        slug: z.string().min(2).max(140).optional(),
        nome: z.string().min(2).max(80).optional(),
        assunto: z.string().min(1).max(200),
        titulo: z.string().min(1).max(200),
        paragrafos: z.array(z.string().min(1).max(3000)).min(1).max(20),
        detalhes: z.array(z.object({ rotulo: z.string().max(80), valor: z.string().max(500) })).max(20).optional(),
        botoes: z.array(z.object({ texto: z.string().max(80), url: z.string().url().max(1000) })).max(5).optional(),
        assinatura: z.string().max(300).optional(),
        // Aceita lista ou texto (JSON ou separado por vírgula): clientes com esquema antigo mandam texto.
        anexos: z
          .preprocess(
            (v) => {
              if (typeof v !== "string") return v
              const t = v.trim()
              if (!t) return undefined
              if (t.startsWith("[")) {
                try { return JSON.parse(t) } catch { return v }
              }
              return t.split(",").map((x) => x.trim()).filter(Boolean)
            },
            z.array(z.string().regex(/^patients\/[a-z0-9][a-z0-9-]*\/arquivos\//).max(600)).max(5),
          )
          .optional(),
        canal: z.enum(["email", "whatsapp", "ambos"]).optional(),
        enviar: SIM_NAO.optional(),
      }),
      annotations: EXTERNA,
    },
    async (a) => {
      let userId = a.user_id
      let nome: string | undefined
      let email: string | undefined
      if (!userId) {
        const termo = a.slug ?? a.nome
        if (!termo) throw new Error("Informe o paciente: user_id, slug ou nome")
        let achados = await clientes(env).search(termo)
        if (a.slug) achados = achados.filter((p) => p.slug === a.slug)
        if (achados.length === 0) throw new Error(`Paciente não encontrado: ${termo}`)
        if (achados.length > 1) {
          return out({ enviado: false, motivo: "Mais de um paciente: escolha um e repita com `user_id`.", pacientes: achados })
        }
        const p = achados[0]
        if (!p.userId) throw new Error(`Paciente sem user_id no cadastro: ${p.nome}`)
        userId = p.userId
        nome = p.nome
        email = p.email || undefined
      }
      const canal = a.canal ?? "ambos"
      const r = await agenda(env).mensagemPaciente({
        userId,
        ...(email ? { email } : {}),
        ...(nome ? { nome } : {}),
        assunto: a.assunto,
        titulo: a.titulo,
        paragrafos: a.paragrafos,
        ...(a.detalhes ? { detalhes: a.detalhes } : {}),
        ...(a.botoes ? { botoes: a.botoes } : {}),
        ...(a.assinatura ? { assinatura: a.assinatura } : {}),
        ...(a.anexos?.length ? { anexos: a.anexos } : {}),
        canal,
        enviar: a.enviar ?? true,
      })
      return out({ paciente: nome ?? null, user_id: userId, ...r })
    },
  )

  // ── Teleconsulta e transcrição ──────────────────────────────────────────

  server.registerTool(
    "teleconsulta_salas",
    { title: "Salas de teleconsulta", description: "Salas dos horários de agora até 14 dias (e das últimas 3 horas), com link do médico e se o paciente já pode entrar.", inputSchema: z.object({}), annotations: LEITURA },
    async () => {
      const r = await agenda(env).activeMeetings()
      return out({ gerado_em: r.generatedAt, salas: (r.meetings ?? []).map(resumo) })
    },
  )

  server.registerTool(
    "transcricoes",
    {
      title: "Transcrições",
      description:
        "Transcrições feitas pelo wtm (inclusive das gravações de teleconsulta): paciente, consulta, situação, erro, notas e WSM. " +
        "Filtra por `paciente` (slug ou parte do nome), `situacao` (completed, failed, transcribing, queued…) e `dias` (padrão 14). Não traz o texto.",
      inputSchema: z.object({
        paciente: z.string().max(100).optional(),
        situacao: z.string().max(30).optional(),
        dias: z.number().int().min(1).max(365).optional(),
        limite: z.number().int().min(1).max(200).optional(),
      }),
      annotations: LEITURA,
    },
    async ({ paciente, situacao, dias, limite }) => {
      const desde = new Date(Date.now() - (dias ?? 14) * 86400_000).toISOString()
      const where = ["created_at >= ?1"]
      const binds: unknown[] = [desde]
      if (paciente) {
        binds.push(`%${paciente.toLowerCase()}%`)
        where.push(`(lower(patient_slug) LIKE ?${binds.length} OR lower(coalesce(patient_name,'')) LIKE ?${binds.length})`)
      }
      if (situacao) {
        binds.push(situacao)
        where.push(`status = ?${binds.length}`)
      }
      binds.push(limite ?? 50)
      const { results } = await env.WTM_DB.prepare(
        `SELECT id, patient_slug, patient_name, consulta, audio_key, status, error, transcript_chars, model,
                memory_status, clinical_status, wsm_run_id, wsm_error, created_at, completed_at
         FROM transcriptions WHERE ${where.join(" AND ")} ORDER BY created_at DESC LIMIT ?${binds.length}`,
      )
        .bind(...binds)
        .all()
      const contagem: Record<string, number> = {}
      for (const r of results as { status: string }[]) contagem[r.status] = (contagem[r.status] ?? 0) + 1
      return out({ desde, total: results.length, contagem, transcricoes: results })
    },
  )

  server.registerTool(
    "transcricao",
    { title: "Uma transcrição", description: "Situação de uma transcrição do wtm pelo `id` (sem o texto).", inputSchema: z.object({ id: ID }), annotations: LEITURA },
    async ({ id }) => {
      const j = await wtm(env).get(id, false)
      if (!j) throw new Error(`Transcrição não encontrada: ${id}`)
      const { transcript: _t, clinical_notes: _c, ...resto } = j as Record<string, unknown>
      return out(resto)
    },
  )

  // ── Site ────────────────────────────────────────────────────────────────

  server.registerTool(
    "site_paginas",
    { title: "Páginas do site", description: "Páginas do exemplo.com guardadas no D1 (id, endereço, situação).", inputSchema: z.object({}), annotations: LEITURA },
    async () => {
      const { results } = await env.SITE_DB.prepare("SELECT id, path, status FROM pages ORDER BY path").all()
      return out({ paginas: results })
    },
  )

  server.registerTool(
    "site_pagina",
    {
      title: "Blocos de uma página",
      description: "Blocos (tipo, ordem, situação e conteúdo JSON) e metadados de uma página do site pelo `id` (de site_paginas).",
      inputSchema: z.object({ id: ID }),
      annotations: LEITURA,
    },
    async ({ id }) => {
      const [pagina, meta, blocos] = await Promise.all([
        env.SITE_DB.prepare("SELECT * FROM pages WHERE id = ?1").bind(id).first(),
        env.SITE_DB.prepare("SELECT * FROM page_meta WHERE page_id = ?1").bind(id).first(),
        env.SITE_DB.prepare("SELECT * FROM blocks WHERE page_id = ?1 ORDER BY sort").bind(id).all(),
      ])
      if (!pagina) throw new Error(`Página não encontrada: ${id}`)
      return out({ pagina, meta, blocos: blocos.results })
    },
  )

  server.registerTool(
    "site_config",
    { title: "Configuração do site", description: "Chaves de configuração do site (marca, contato, menu e outras), com o valor JSON.", inputSchema: z.object({}), annotations: LEITURA },
    async () => {
      const { results } = await env.SITE_DB.prepare("SELECT key, value, updated_at FROM site_config ORDER BY key").all()
      return out({ config: results })
    },
  )

  server.registerTool(
    "site_config_definir",
    {
      title: "Alterar configuração do site",
      description:
        "Grava o valor JSON de uma chave de site_config (ex.: contact, nav). Leia antes com site_config e mande o objeto inteiro. " +
        "O site lê o D1 a cada página, mas pode haver cache antes de aparecer.",
      inputSchema: z.object({ chave: z.string().min(1).max(100), valor_json: z.string().min(2).max(100_000) }),
      annotations: ESCRITA,
    },
    async ({ chave, valor_json }) => {
      JSON.parse(valor_json)
      const antes = await env.SITE_DB.prepare("SELECT value FROM site_config WHERE key = ?1").bind(chave).first<{ value: string }>()
      await env.SITE_DB.prepare(
        "INSERT INTO site_config (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
      )
        .bind(chave, valor_json, Math.floor(Date.now() / 1000))
        .run()
      return out({ chave, antes: antes?.value ?? null, depois: valor_json })
    },
  )

  server.registerTool(
    "site_bloco_atualizar",
    {
      title: "Alterar bloco do site",
      description: "Troca o conteúdo JSON de um bloco (id de site_pagina). Leia antes e mande o JSON inteiro. Pode haver cache antes de aparecer.",
      inputSchema: z.object({ id: ID, content_json: z.string().min(2).max(200_000) }),
      annotations: ESCRITA,
    },
    async ({ id, content_json }) => {
      JSON.parse(content_json)
      const antes = await env.SITE_DB.prepare("SELECT content_json FROM blocks WHERE id = ?1").bind(id).first<{ content_json: string }>()
      if (!antes) throw new Error(`Bloco não encontrado: ${id}`)
      await env.SITE_DB.prepare("UPDATE blocks SET content_json = ?2 WHERE id = ?1").bind(id, content_json).run()
      return out({ id, antes: antes.content_json, depois: content_json })
    },
  )

  server.registerTool(
    "site_avaliacoes",
    {
      title: "Avaliações no site",
      description: "Lista as avaliações gravadas no site (tabela public_reviews), da mais nova para a mais antiga, e a contagem mostrada.",
      inputSchema: z.object({ limite: z.number().int().min(1).max(200).optional() }),
      annotations: LEITURA,
    },
    async ({ limite }) => {
      const { results } = await env.SITE_DB.prepare(
        "SELECT id, author_initials, rating, review_body, date_published, verification, verified_at, status, sort_order FROM public_reviews ORDER BY sort_order LIMIT ?1",
      )
        .bind(limite ?? 200)
        .all()
      const total = await env.SITE_DB.prepare("SELECT COUNT(*) n FROM public_reviews").first<{ n: number }>()
      const contato = await env.SITE_DB.prepare("SELECT value FROM site_config WHERE key = 'contact'").first<{ value: string }>()
      const c = contato ? JSON.parse(contato.value) : {}
      return out({ textos_no_site: total?.n ?? 0, contagem_mostrada: c.reviewCount ?? null, nota_mostrada: c.ratingValue ?? null, avaliacoes: results })
    },
  )

  server.registerTool(
    "site_avaliacoes_sincronizar",
    {
      title: "Trazer avaliações da Doctoralia",
      description:
        "Lê todas as opiniões do perfil na Doctoralia e compara com o site. Com gravar=false (padrão) só mostra as que faltam. " +
        "Com gravar=true insere os textos que faltam (só iniciais do autor), reordena da mais nova para a mais antiga e acerta a contagem em site_config.contact.",
      inputSchema: z.object({ gravar: z.boolean().optional() }),
      annotations: EXTERNA,
    },
    async ({ gravar }) => out(await sincronizar(env, gravar === true)),
  )

  // ── Modelos (Workers AI) ────────────────────────────────────────────────

  server.registerTool(
    "interpretar_pedido",
    {
      title: "Interpretar pedido",
      description:
        "Lê um pedido em texto livre (\"marca retorno da Maria quinta 15h, 350 na InfinitePay e manda o link\") com o Clef (decisão) e o Clairic (extração), " +
        "e devolve ação, paciente, dia, hora, tipo, valor e meio de pagamento, com a confiança de cada um, os pacientes do cadastro com esse nome " +
        "e os argumentos prontos para agenda_criar. Não cria nada.",
      inputSchema: z.object({ texto: z.string().min(3).max(2000) }),
      annotations: { ...LEITURA, openWorldHint: true },
    },
    async ({ texto }) => {
      const r = await interpretarPedido(env, texto)
      const nome = r.leitura.paciente
      const encontrados = nome && nome.length >= 2 ? await clientes(env).search(nome).catch(() => []) : []
      return out({ ...r, pacientes_encontrados: encontrados.slice(0, 5) })
    },
  )

  // ── DoctorAlias e briefing ──────────────────────────────────────────────

  registrarDoctor(server, env, doctorFerramentas)

  return server
}
