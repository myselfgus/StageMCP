/** Datas no fuso de São Paulo (UTC-3, sem horário de verão desde 2019). */

const OFFSET = "-03:00"
const OFFSET_MS = 3 * 60 * 60 * 1000

/** "2026-11-12T15:00" ou "2026-11-12 15:00" sem fuso = horário de São Paulo. Com fuso, respeita. */
export function paraIso(entrada: string): string {
  const t = entrada.trim().replace(" ", "T")
  const temFuso = /([zZ]|[+-]\d{2}:?\d{2})$/.test(t)
  const base = /^\d{4}-\d{2}-\d{2}$/.test(t) ? `${t}T00:00` : t
  const d = new Date(temFuso ? base : `${base.length === 16 ? `${base}:00` : base}${OFFSET}`)
  if (Number.isNaN(d.getTime())) throw new Error(`Data inválida: ${entrada}`)
  return d.toISOString()
}

/** Dia de hoje em São Paulo, "AAAA-MM-DD". */
export function hojeSP(agora = Date.now()): string {
  return new Date(agora - OFFSET_MS).toISOString().slice(0, 10)
}

/** Início do dia (00:00 de São Paulo) em ISO UTC. */
export function inicioDoDia(dia: string): string {
  return new Date(`${dia}T00:00:00${OFFSET}`).toISOString()
}

export function somarDias(dia: string, n: number): string {
  const d = new Date(`${dia}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

const SEMANA = ["domingo", "segunda-feira", "terça-feira", "quarta-feira", "quinta-feira", "sexta-feira", "sábado"]

export function diaDaSemana(dia: string): string {
  return SEMANA[new Date(`${dia}T12:00:00Z`).getUTCDay()]
}

/** "qui 12/11 15:00" no fuso de São Paulo. */
export function rotulo(iso: string): string {
  return new Date(iso).toLocaleString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

/** Data e hora de São Paulo, "AAAA-MM-DDTHH:MM". */
export function localSP(iso: string): string {
  return new Date(new Date(iso).getTime() - OFFSET_MS).toISOString().slice(0, 16)
}
