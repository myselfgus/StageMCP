/**
 * interpretar_pedido: lê um pedido em texto livre ("marca retorno da Maria quinta 15h, 350 na InfinitePay")
 * e devolve os campos para agenda_criar / agenda_alterar. Não age.
 *
 * - Clef (@cf/cloudflare/clef, decisão): ação, tipo, meio de pagamento, dia, horário, valor, enviar link.
 *   O dia e o horário são escolhas fechadas (listas de datas e de horários), porque o Clairic erra
 *   datas relativas ("quinta") e confundiu "dia 20 às 9h30" com 20h30 nos testes.
 * - Clairic (@cf/cloudflare/clairic, extração): nome do paciente e número de semanas do pacote.
 */
import { diaDaSemana, hojeSP, somarDias } from "./tempo"

const DIAS_A_FRENTE = 28

type Choice = { type: "choice"; choice: string; probabilities: Record<string, number>; confidence: number }
type Noul = { type: "noul"; noul: number }
type Extracao = { value: unknown; guess?: unknown; p_null?: number; confidence?: number }

export type Interpretacao = Awaited<ReturnType<typeof interpretarPedido>>

function horarios(): Record<string, string> {
  const out: Record<string, string> = {}
  for (let h = 6; h <= 22; h++) {
    for (const m of [0, 30]) out[`${String(h).padStart(2, "0")}:${m ? "30" : "00"}`] = m ? `${h}h30` : `${h}h`
  }
  out.nenhum = "O pedido não cita horário"
  return out
}

function dias(hoje: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (let i = 0; i < DIAS_A_FRENTE; i++) {
    const d = somarDias(hoje, i)
    const [a, m, dd] = d.split("-")
    out[d] = `${diaDaSemana(d)}, ${dd}/${m}/${a}${i === 0 ? " (hoje)" : i === 1 ? " (amanhã)" : ""}`
  }
  out.nenhum = "O pedido não cita dia, ou o dia está fora desta lista"
  return out
}

export async function interpretarPedido(env: Env, texto: string, agora = Date.now()) {
  const hoje = hojeSP(agora)
  const horaAgora = new Date(agora - 3 * 3600_000).toISOString().slice(11, 16)
  const state = `Agora: ${diaDaSemana(hoje)}, ${hoje.split("-").reverse().join("/")}, ${horaAgora} (America/Sao_Paulo).\nPedido do médico: ${texto}`

  const valores: Record<string, string> = {}
  for (const v of [200, 250, 300, 350, 400, 450]) valores[String(v)] = `R$ ${v}`
  valores.nenhum = "O pedido não cita valor"

  const [clef, clairic] = await Promise.all([
    env.AI.run("@cf/cloudflare/clef" as any, {
      model: "clef",
      state,
      questions: {
        acao: {
          type: "choice",
          instructions: "O que o médico está pedindo?",
          criteria: {
            agendar: "Criar um horário novo",
            remarcar: "Mudar data ou hora de um horário existente",
            cancelar: "Cancelar ou apagar um horário",
            consultar: "Ver a agenda, um horário ou um paciente",
            pagamento: "Gerar, conferir ou liberar pagamento",
          },
        },
        tipo: {
          type: "choice",
          instructions: "Tipo de atendimento do horário",
          criteria: { initial: "Primeira consulta", return: "Retorno", therapy: "Sessão de terapia ou pacote de terapia", test: "Teste de pagamento" },
        },
        pagamento_por: {
          type: "choice",
          instructions: "Meio de pagamento pedido",
          criteria: { infinitepay: "InfinitePay", mercadopago: "Mercado Pago", nenhum: "O pedido não cita meio de pagamento" },
        },
        dia: { type: "choice", instructions: "Dia do horário novo (ou o novo dia, se for remarcação)", criteria: dias(hoje) },
        hora: { type: "choice", instructions: "Horário de início do horário novo (ou o novo horário, se for remarcação)", criteria: horarios() },
        valor: { type: "choice", instructions: "Valor por consulta ou por sessão citado no pedido", criteria: valores },
        enviar: { type: "noul", instructions: "O médico pediu para enviar o link ou o convite ao paciente?" },
        sem_cobranca: { type: "noul", instructions: "O médico pediu que o horário seja sem cobrança ou gratuito?" },
      },
    } as any) as unknown as Promise<{ answers: Record<string, Choice | Noul> }>,
    env.AI.run("@cf/cloudflare/clairic" as any, {
      model: "clairic",
      state: `Pedido do médico: ${texto}`,
      fields: {
        paciente: { type: "text", instructions: "Nome do paciente" },
        semanas: { type: "number", integer: true, instructions: "Quantidade de semanas ou sessões do pacote de terapia" },
      },
    } as any) as unknown as Promise<{ answers: Record<string, Extracao> }>,
  ])

  const c = clef.answers
  const escolha = (k: string) => {
    const a = c[k] as Choice | undefined
    return a && a.choice !== "nenhum" ? a.choice : null
  }
  const conf = (k: string) => Math.round(((c[k] as Choice | undefined)?.confidence ?? 0) * 100) / 100
  const prob = (k: string) => Math.round(((c[k] as Noul | undefined)?.noul ?? 0) * 100) / 100

  const paciente = (clairic.answers.paciente?.value as string | null) ?? null
  const semanasLidas = clairic.answers.semanas?.value
  const tipo = escolha("tipo")
  const semanas = tipo === "therapy" && typeof semanasLidas === "number" && semanasLidas > 1 ? Math.min(24, semanasLidas) : 1
  const dia = escolha("dia")
  const hora = escolha("hora")
  const valor = escolha("valor")
  const pagamentoPor = escolha("pagamento_por")
  const semCobranca = prob("sem_cobranca") >= 0.5

  const leitura = {
    acao: escolha("acao"),
    tipo,
    paciente,
    inicio: dia && hora ? `${dia}T${hora}` : null,
    dia,
    hora,
    pagamento_por: pagamentoPor,
    valor_reais: valor ? Number(valor) : null,
    semanas,
    enviar_link: prob("enviar") >= 0.5,
    sem_cobranca: semCobranca,
  }

  const faltando = [
    !leitura.paciente && "paciente",
    !leitura.dia && "dia",
    !leitura.hora && "horário",
    !leitura.tipo && "tipo",
  ].filter(Boolean) as string[]

  const argumentos: Record<string, unknown> = {}
  if (leitura.inicio) argumentos.inicio = leitura.inicio
  if (tipo) argumentos.tipo = tipo
  if (paciente) argumentos.paciente_nome = paciente
  if (pagamentoPor) argumentos.pagamento_por = pagamentoPor
  if (valor) argumentos.valor_reais = Number(valor)
  if (semanas > 1) argumentos.semanas = semanas
  if (semCobranca) argumentos.cobrar = false

  return {
    leitura,
    confianca: {
      acao: conf("acao"),
      tipo: conf("tipo"),
      dia: conf("dia"),
      hora: conf("hora"),
      valor: conf("valor"),
      pagamento_por: conf("pagamento_por"),
      paciente: Math.round((clairic.answers.paciente?.confidence ?? 0) * 100) / 100,
      enviar_link: prob("enviar"),
    },
    faltando,
    sugestao:
      leitura.acao === "agendar"
        ? { ferramenta: "agenda_criar", argumentos }
        : leitura.acao === "remarcar"
          ? { ferramenta: "agenda_alterar", argumentos: { inicio: leitura.inicio } }
          : null,
    modelos: { decisao: "@cf/cloudflare/clef", extracao: "@cf/cloudflare/clairic" },
  }
}
