/**
 * Avaliações: lê as opiniões públicas do perfil na Doctoralia e mantém a tabela public_reviews do site (D1 dr_blog).
 * A Doctoralia entrega as opiniões em páginas de 10 em /ajax/mobile/doctor-opinions/<id>/<página> ({ numRows, html }).
 * No site entram só as iniciais do autor.
 */
import { hojeSP } from "./tempo"

const DOCTORALIA_ID = "850099"
const PERFIL = "https://www.doctoralia.com.br/gustavo-mendes-e-silva/psiquiatra/jundiai"
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36"
const MESES = ["janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto", "setembro", "outubro", "novembro", "dezembro"]
const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#039": "'" }

export type Opiniao = {
  doctoralia_id: string
  iniciais: string
  nota: number
  texto: string
  data: string
  verificacao: string
}

function texto(html: string) {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
      if (/^#x/i.test(e)) return String.fromCodePoint(parseInt(e.slice(2), 16))
      if (e[0] === "#" && !ENT[e]) return String.fromCodePoint(Number(e.slice(1)))
      return ENT[e.toLowerCase()] ?? m
    })
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()
}

function iniciais(nome: string) {
  const partes = nome
    .split(/[\s.]+/)
    .filter((p) => p && !/^(da|de|do|das|dos|e)$/i.test(p))
  const letras = partes.length === 1 && /^[A-ZÀ-Ú]{2,4}$/.test(partes[0]) ? [...partes[0]] : partes.map((p) => p[0])
  return letras.map((l) => l.toUpperCase() + ".").join("") || "—"
}

function dataIso(s: string) {
  const m = s.toLowerCase().match(/(\d{1,2}) de ([a-zç]+) de (\d{4})/)
  const mes = m ? MESES.indexOf(m[2]) : -1
  if (!m || mes < 0) throw new Error(`Data não reconhecida na Doctoralia: ${s}`)
  return `${m[3]}-${String(mes + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`
}

function verificacao(bloco: string) {
  const b = bloco.match(/<button[^>]*badges-describe-modal[^>]*>\s*<span>([^<]+)<\/span>/)?.[1]?.trim().toLowerCase() ?? ""
  if (b.startsWith("pagamento")) return "Pagamento e consulta verificados"
  if (b.startsWith("consulta")) return "Consulta verificada"
  return "Opinião verificada"
}

export function lerPagina(html: string): Opiniao[] {
  return html
    .split(/(?=<div\s+id="o-\d+")/)
    .filter((b) => /^<div\s+id="o-\d+"/.test(b))
    .map((b) => {
      const id = b.match(/data-id="(\d+)"/)![1]
      const nome = texto(b.match(/<h4[^>]*>([\s\S]*?)<\/h4>/)?.[1] ?? "")
      const corpo = b.match(/data-test-id="opinion-comment"[^>]*>([\s\S]*?)<\/p>/)?.[1] ?? ""
      const quando = b.match(/<time[^>]*>([^<]+)<\/time>/)?.[1] ?? ""
      return {
        doctoralia_id: id,
        iniciais: iniciais(nome),
        nota: Number(b.match(/data-score="(\d)"/)?.[1] ?? 5),
        texto: texto(corpo),
        data: dataIso(quando),
        verificacao: verificacao(b),
      }
    })
}

export async function lerDoctoralia(): Promise<{ total: number; opinioes: Opiniao[] }> {
  const opinioes: Opiniao[] = []
  let total = 0
  for (let p = 1; p <= 30; p++) {
    const r = await fetch(`https://www.doctoralia.com.br/ajax/mobile/doctor-opinions/${DOCTORALIA_ID}/${p}`, {
      headers: { "user-agent": UA, "x-requested-with": "XMLHttpRequest", accept: "application/json" },
    })
    if (!r.ok) throw new Error(`Doctoralia respondeu ${r.status} na página ${p}`)
    const j = (await r.json()) as { numRows: number; html: string }
    total = j.numRows
    const lidas = lerPagina(j.html)
    if (!lidas.length) break
    opinioes.push(...lidas)
    if (opinioes.length >= total) break
  }
  return { total, opinioes }
}

type Linha = { id: string; review_body: string; date_published: string; sort_order: number; status: string }

const chave = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[^a-zA-Z0-9]/g, "")
    .toLowerCase()
    .slice(0, 40)

/** Compara a Doctoralia com o site; com gravar=true insere as que faltam, reordena e acerta a contagem. */
export async function sincronizar(env: Env, gravar: boolean) {
  const { total, opinioes } = await lerDoctoralia()
  const { results: site } = await env.SITE_DB.prepare(
    "SELECT id, review_body, date_published, sort_order, status FROM public_reviews",
  ).all<Linha>()
  const noSite = new Set(site.map((l) => chave(l.review_body)))
  const faltam = opinioes.filter((o) => o.texto && !noSite.has(chave(o.texto)))
  const semTexto = opinioes.filter((o) => !o.texto).length

  const contato = await env.SITE_DB.prepare("SELECT value FROM site_config WHERE key = 'contact'").first<{ value: string }>()
  const contatoObj = contato ? (JSON.parse(contato.value) as Record<string, unknown>) : null
  const contagemAntes = contatoObj?.reviewCount ?? null

  if (gravar && (faltam.length || String(contagemAntes) !== String(total))) {
    const hoje = hojeSP()
    const agora = new Date().toISOString()
    const novas = faltam.map((o) => ({
      id: `doctoralia-${o.data.replace(/-/g, "")}-${o.iniciais.replace(/\./g, "").toLowerCase()}-${o.doctoralia_id}`,
      o,
    }))
    const ordem = [
      ...site.map((l) => ({ id: l.id, data: l.date_published, antes: l.sort_order })),
      ...novas.map((n) => ({ id: n.id, data: n.o.data, antes: -1 })),
    ].sort((a, b) => (a.data < b.data ? 1 : a.data > b.data ? -1 : a.antes - b.antes))

    const lote = novas.map((n) =>
      env.SITE_DB.prepare(
        "INSERT OR IGNORE INTO public_reviews (id, source, source_url, author_initials, rating, review_body, date_published, verification, verified_at, status, sort_order, created_at, updated_at) " +
          "VALUES (?1, 'Doctoralia', ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'published', 0, ?9, ?9)",
      ).bind(n.id, PERFIL, n.o.iniciais, n.o.nota, n.o.texto, n.o.data, n.o.verificacao, hoje, agora),
    )
    ordem.forEach((l, i) => lote.push(env.SITE_DB.prepare("UPDATE public_reviews SET sort_order = ?2 WHERE id = ?1").bind(l.id, i)))
    if (contatoObj && String(contagemAntes) !== String(total)) {
      contatoObj.reviewCount = String(total)
      lote.push(
        env.SITE_DB.prepare("UPDATE site_config SET value = ?1, updated_at = ?2 WHERE key = 'contact'").bind(
          JSON.stringify(contatoObj),
          Math.floor(Date.now() / 1000),
        ),
      )
    }
    await env.SITE_DB.batch(lote)
  }

  return {
    doctoralia: { total, lidas: opinioes.length, sem_texto: semTexto },
    site: { antes: site.length, depois: gravar ? site.length + faltam.length : site.length, contagem_antes: contagemAntes, contagem: gravar ? String(total) : contagemAntes },
    gravado: gravar,
    [gravar ? "inseridas" : "faltam"]: faltam.map((o) => ({ data: o.data, iniciais: o.iniciais, verificacao: o.verificacao, nota: o.nota, texto: o.texto })),
  }
}
