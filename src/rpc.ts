/** Formas dos RPC usados pelo dr-mcp (subconjunto de AgendaRPC, ClientesRPC e WtmRPC). */

export type Horario = {
  id: string
  title: string
  person_name: string
  person_email: string
  person_whatsapp: string
  user_id?: string | null
  notes: string
  starts_at: string
  ends_at: string
  status: string
  visit_kind: string
  require_payment: number
  payment_status: string
  amount_cents: number
  /** Desconto em centavos (InfinitePay: percentual em Pix e cartão, ou só no Pix) */
  discount_cents?: number
  /** 1 = desconto só no Pix; 0 = Pix e cartão */
  discount_pix_only?: number
  /** Valor que o paciente paga com o desconto (Pix ou cartão), calculado pelo dr-agenda */
  discounted_cents?: number | null
  pay_provider?: string
  series_id: string | null
  series_index: number
  series_weeks: number
  meeting_id: string | null
  lead_status: string
  intake_done?: boolean
  can_pay?: boolean
  patient_can_join?: boolean
  amount_label?: string
  pay_provider_label?: string
  host_url?: string | null
  patient_url?: string | null
  pay_url?: string | null
  confirm_url?: string | null
  whatsapp_url?: string | null
  payment_deadline_label?: string
  ip_receipt_url?: string | null
  email_sent_at?: string | null
}

export type MensagemPacienteEntrada = {
  userId?: string
  email?: string
  nome?: string
  assunto: string
  titulo: string
  paragrafos: string[]
  detalhes?: { rotulo: string; valor: string }[]
  botoes?: { texto: string; url: string }[]
  assinatura?: string
  /** Chaves patients/<slug>/arquivos/... do próprio paciente, anexadas no e-mail. */
  anexos?: string[]
  canal: "email" | "whatsapp" | "ambos"
  enviar?: boolean
}

export type MensagemPacienteSaida = {
  assunto: string
  anexos?: string[]
  whatsapp?: { texto: string; link: string }
  email?: { enviado: boolean; para?: string; messageId?: string; erro?: string }
  previaHtml?: string
}

type Resposta = Record<string, any>

export interface AgendaRPC {
  listAppointments(opts?: { from?: string; to?: string }): Promise<Horario[]>
  getAppointment(id: string): Promise<Horario | null>
  listLeads(): Promise<Resposta>
  listClientes(q?: string): Promise<unknown[]>
  activeMeetings(): Promise<Resposta>
  meetingAccess(meetingId: string): Promise<Resposta>
  updateAppointment(id: string, input: Record<string, unknown>): Promise<Horario | null>
  createAppointment(input: Record<string, unknown>): Promise<Resposta>
  deleteAppointment(id: string): Promise<Resposta | null>
  checkout(id: string): Promise<Resposta | null>
  syncPayment(id: string, paymentId?: string): Promise<Resposta | null>
  unlock(id: string, reason?: string): Promise<Resposta | null>
  lock(id: string): Promise<Resposta | null>
  sendEmail(id: string, personEmail?: string): Promise<Resposta | null>
  /** E-mail só para o médico (EMAIL_DOCTOR_COPY), de agenda@exemplo.com. */
  emailAoMedico(msg: { assunto: string; texto: string; html?: string }): Promise<{ enviado: boolean; para: string; messageId: string }>
  /** Mensagem ao paciente no modelo do consultório: e-mail (com cópia oculta ao médico) e/ou texto de WhatsApp com link wa.me. */
  mensagemPaciente(entrada: MensagemPacienteEntrada): Promise<MensagemPacienteSaida>
  createMeeting(id: string): Promise<Resposta | null>
  health(): Promise<Resposta>
  icsUrl(): Promise<Resposta>
}

export interface ClientesRPC {
  search(q: string): Promise<
    { userId: string | null; slug: string; nome: string; email: string; whatsapp: string; cpf: string; meetingId: string | null }[]
  >
  get(userId: string): Promise<Record<string, unknown> | null>
  conversa(
    slug: string,
    limite?: number,
  ): Promise<{ id: number; papel: "paciente" | "agente"; texto: string; arquivo: { key: string; nome: string; tipo: string; tamanho: number } | null; em: string }[]>
}

export interface WtmRPC {
  get(jobId: string, withTranscript?: boolean): Promise<Record<string, unknown> | null>
}

/** Ferramenta do DoctorAgent (dr-doctor): declaração em JSON Schema. */
export type FerramentaDoctor = { nome: string; descricao: string; parametros: Record<string, unknown> }

/** DoctorRPC (dr-doctor): ferramentas do DoctorAgent sem o Gemini (DoctorAlias) e briefing do dia. */
export interface DoctorRPC {
  ferramentas(): Promise<FerramentaDoctor[]>
  ferramenta(nome: string, args: Record<string, unknown>): Promise<Record<string, unknown>>
  guardarBriefing(dia: string, texto: string, assunto?: string, pasta?: "briefings" | "encerramentos"): Promise<{ key: string; tamanho: number }>
}

export function doctor(env: Env): DoctorRPC {
  return (env as unknown as { DOCTOR: DoctorRPC }).DOCTOR
}

export function agenda(env: Env): AgendaRPC {
  return env.AGENDA as unknown as AgendaRPC
}

export function clientes(env: Env): ClientesRPC {
  return env.CLIENTES as unknown as ClientesRPC
}

export function wtm(env: Env): WtmRPC {
  return env.WTM as unknown as WtmRPC
}
