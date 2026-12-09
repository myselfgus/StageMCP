<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/voither-fina-escuro.svg">
    <img src="docs/marca/voither-fina.svg" alt="Voither" width="240">
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/marca/modulos-escuro.svg">
    <img src="docs/marca/modulos.svg" alt="Módulos da Voither: Praticien, Utente, Kalender, Ambiance, Sema, Apotheca, Ward e Polypress" width="420">
  </picture>
</p>

<h1 align="center">StageMCP · o consultório por MCP</h1>

<p align="center">
  <img alt="Em produção" src="https://img.shields.io/badge/status-em%20produ%C3%A7%C3%A3o-47745f?style=flat-square">
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare-Workers%20%C2%B7%20Agents%20SDK-345a49?style=flat-square">
  <img alt="MCP" src="https://img.shields.io/badge/protocolo-MCP%20Streamable%20HTTP-47745f?style=flat-square">
  <img alt="Sem estado" src="https://img.shields.io/badge/servidor-sem%20estado-345a49?style=flat-square">
</p>

---

O **StageMCP** (Worker `dr-mcp`) é um servidor [MCP](https://modelcontextprotocol.io) que dá a um assistente, como o Claude ou outro cliente MCP, as mesmas ações que o médico tem nas telas do consultório: agenda, pagamentos, pacientes, mensagens, teleconsulta, transcrições, o conteúdo do site e todas as ferramentas do agente do médico.

A ideia central é que ele seja **uma fachada, não um sistema**. Ele não tem banco próprio, não guarda cópia do que passa por ele e não reimplementa regra nenhuma. Cada ferramenta traduz os argumentos e chama, por RPC, o serviço que é dono do dado, pelos mesmos caminhos que as telas usam. O que o assistente faz é exatamente o que o médico faria clicando, com as mesmas validações.

Três escolhas de desenho:

1. **Sem estado.** O servidor MCP é montado de novo a cada requisição. Não há sessão a manter nem Durable Object.
2. **Ferramentas do agente do médico por espelho.** A lista de ferramentas `doctor_*` não está escrita aqui: é lida do agente do médico em tempo de execução. Uma ferramenta nova lá aparece aqui sem nova implantação.
3. **Interpretar não é agir.** O pedido em texto livre é convertido em argumentos por modelos de decisão e extração, mas a ferramenta que interpreta nunca cria nada. Quem cria é outra chamada, depois da confirmação do médico.

## Sumário

- [Na Voither](#na-voither)
- [O que dá para pedir](#o-que-dá-para-pedir)
- [Arquitetura](#arquitetura)
- [O ciclo de uma requisição](#o-ciclo-de-uma-requisição)
- [Ferramentas](#ferramentas)
- [Anotações das ferramentas](#anotações-das-ferramentas)
- [Ferramentas do agente do médico](#ferramentas-do-agente-do-médico)
- [Pedido em texto livre](#pedido-em-texto-livre)
- [Do pedido ao horário](#do-pedido-ao-horário)
- [Mensagem ao paciente](#mensagem-ao-paciente)
- [Briefing do dia](#briefing-do-dia)
- [Conteúdo do site e avaliações](#conteúdo-do-site-e-avaliações)
- [Datas](#datas)
- [Verificação de saúde](#verificação-de-saúde)
- [Ligações com a plataforma](#ligações-com-a-plataforma)
- [Segurança e privacidade](#segurança-e-privacidade)
- [Recursos e dados](#recursos-e-dados)
- [Tecnologia](#tecnologia)
- [Comandos](#comandos)
- [Estrutura do repositório](#estrutura-do-repositório)
- [Sobre esta cópia pública](#sobre-esta-cópia-pública)
- [Autoria](#autoria)

## Na Voither

A **Voither** é a plataforma. Cada módulo dela tem um nome, um ícone e uma cor. Este repositório (Worker `dr-mcp`) é infraestrutura comum aos módulos.

| | Módulo | Papel | Cor | Código público |
|---|---|---|---|---|
| <img src="docs/marca/praticien.svg" alt="" height="22"> | Voither Praticien | médico | esmeralda `#00764F` | [StagePraticien](https://github.com/myselfgus/StagePraticien) |
| <img src="docs/marca/utente.svg" alt="" height="22"> | Voither Utente | paciente | safira `#3A58C3` | [WorkerPatientAgent](https://github.com/myselfgus/WorkerPatientAgent) |
| <img src="docs/marca/kalender.svg" alt="" height="22"> | Voither Kalender | agenda | água-marinha `#008399` | [StageSchedular](https://github.com/myselfgus/StageSchedular) |
| <img src="docs/marca/ambiance.svg" alt="" height="22"> | Voither Ambiance | consulta | rubi `#AF283D` | [StageAmbiance](https://github.com/myselfgus/StageAmbiance), [WorkerScribeMeetings](https://github.com/myselfgus/WorkerScribeMeetings) |
| <img src="docs/marca/sema.svg" alt="" height="22"> | Voither Sema | linguagem | ametista `#7945AB` | [StageSemiolex](https://github.com/myselfgus/StageSemiolex) |
| <img src="docs/marca/apotheca.svg" alt="" height="22"> | Voither Apotheca | prescrição | topázio `#AB7306` | [apotheca](https://github.com/myselfgus/apotheca) |
| <img src="docs/marca/ward.svg" alt="" height="22"> | Voither Ward | gestão | cornalina `#B64E10` | — |
| <img src="docs/marca/polypress.svg" alt="" height="22"> | Voither Polypress | mídia | turmalina `#A8347F` | [WorkerMultimodalMedia](https://github.com/myselfgus/WorkerMultimodalMedia) |

Infraestrutura comum aos módulos: [WorkerDevelopWorker](https://github.com/myselfgus/WorkerDevelopWorker), [UsersAccessEntrance](https://github.com/myselfgus/UsersAccessEntrance), [TrainingNewTrainees](https://github.com/myselfgus/TrainingNewTrainees), [LinguisticClinicalCorpus](https://github.com/myselfgus/LinguisticClinicalCorpus), [StageRTT](https://github.com/myselfgus/StageRTT), [StageMCP](https://github.com/myselfgus/StageMCP).

### Com quem este serviço conversa

```mermaid
flowchart LR
  n_dr_mcp(["StageMCP<br/>dr-mcp"])
  n_dr_agenda["Voither Kalender<br/>dr-agenda"]:::kalender
  n_dr_clientes["Voither Utente<br/>dr-clientes"]:::utente
  n_wtm["WTM<br/>wtm"]
  n_dr_doctor["Voither Praticien<br/>dr-doctor"]:::praticien
  n_dr_mcp -->|"AgendaRPC"| n_dr_agenda
  n_dr_mcp -->|"ClientesRPC"| n_dr_clientes
  n_dr_mcp -->|"WtmRPC"| n_wtm
  n_dr_mcp -->|"DoctorRPC"| n_dr_doctor
  classDef praticien stroke:#00764F,stroke-width:2px
  classDef utente stroke:#3A58C3,stroke-width:2px
  classDef kalender stroke:#008399,stroke-width:2px
  style n_dr_mcp stroke-width:4px
```

As setas vêm das ligações de serviço declaradas no `wrangler.jsonc` deste repositório e dos outros repositórios públicos da Voither. O rótulo da seta é o ponto de entrada chamado (`fetch` quando a chamada é HTTP).

## O que dá para pedir

- "Quais são os horários de amanhã?"
- "Marca a Laura na quinta às 10h, online, com link de pagamento."
- "Quem está com pagamento pendente?"
- "Manda para o paciente a mensagem de remarcação, com a receita em anexo."
- "A transcrição da consulta de hoje ficou pronta?"
- "Troca o texto do bloco de apresentação do site."
- "Pergunta ao agente do paciente como foi a última consulta."

## Arquitetura

```mermaid
flowchart LR
    C["Assistentes<br/>Claude e outros clientes MCP"] -->|Streamable HTTP| D

    subgraph D["Worker dr-mcp, sem estado"]
        H["index.ts<br/>/mcp e /health"]
        T["mcp.ts<br/>ferramentas próprias"]
        AL["doctor.ts<br/>espelho doctor_* e briefing"]
        IA["ia.ts<br/>interpretar_pedido"]
        AV["avaliacoes.ts<br/>avaliações do site"]
    end

    subgraph Voither
        AG["Kalender<br/>AgendaRPC"]
        CL["Utente<br/>ClientesRPC"]
        WTM["Transcribe Meeting<br/>WtmRPC"]
        DOC["Praticien<br/>DoctorRPC"]
    end

    WDB[("D1 das transcrições<br/>só leitura")]
    SDB[("D1 do site<br/>leitura e escrita")]
    WAI["Workers AI<br/>decisão e extração"]
    EXT["Perfil público<br/>de avaliações"]

    H --> T & AL
    T --> AG & CL & WTM
    T --> WDB & SDB
    T --> IA --> WAI
    T --> AV --> EXT
    AV --> SDB
    AL --> DOC
    AL --> AG
```

O Worker fala com quatro serviços por **service binding com entrypoint nomeado** e com dois bancos D1 que não são dele. O das transcrições é só consultado, para montar listas sem carregar texto clínico. O do site é lido e alterado, porque as ferramentas `site_*` são o editor de conteúdo do site.

## O ciclo de uma requisição

```mermaid
sequenceDiagram
    autonumber
    participant C as Cliente MCP
    participant W as dr-mcp
    participant P as Praticien (DoctorRPC)
    participant S as Serviço dono do dado

    C->>W: POST /mcp (initialize, tools/list ou tools/call)
    W->>P: ferramentas() se a lista em memória tem mais de 5 minutos
    P-->>W: declarações das ferramentas do agente
    W->>W: monta o servidor MCP com as ferramentas próprias e as doctor_*
    alt tools/list
        W-->>C: lista completa, com esquemas e anotações
    else tools/call
        W->>S: RPC equivalente à ação da tela
        S-->>W: resultado
        W-->>C: texto JSON e conteúdo estruturado
    end
```

Cada resposta de ferramenta sai em duas formas: um bloco de texto com o JSON formatado, que qualquer cliente lê, e o mesmo conteúdo como `structuredContent`, para clientes que consomem dados estruturados.

Se o agente do médico não responde ao pedido da lista, o Worker usa a última lista que tinha em memória. Sem nenhuma, publica só as ferramentas próprias, em vez de falhar.

## Ferramentas

| Grupo | Ferramentas | Dono do dado |
|---|---|---|
| **Agenda** | `agenda_listar`, `agenda_horario`, `agenda_criar`, `agenda_alterar`, `agenda_apagar`, `agenda_enviar_convite`, `agenda_criar_sala`, `agenda_leads`, `agenda_calendario` | [Kalender](https://github.com/myselfgus/StageSchedular) |
| **Pagamentos** | `pagamento_pendentes`, `pagamento_link`, `pagamento_conferir`, `pagamento_liberar`, `pagamento_bloquear`, `pagamento_configuracao` | Kalender |
| **Pacientes** | `pacientes_buscar`, `paciente`, `paciente_conversa` | [Utente](https://github.com/myselfgus/StageUsager) |
| **Mensagens** | `mensagem_paciente` | Kalender, com anexos da pasta do paciente |
| **Teleconsulta** | `teleconsulta_salas` | Kalender |
| **Transcrição** | `transcricoes`, `transcricao` | [Transcribe Meeting](https://github.com/myselfgus/WorkerTranscribeMeeting) |
| **Site** | `site_paginas`, `site_pagina`, `site_config`, `site_config_definir`, `site_bloco_atualizar`, `site_avaliacoes`, `site_avaliacoes_sincronizar` | banco do site |
| **Dia** | `briefing_enviar` | [Praticien](https://github.com/myselfgus/StagePraticien) e Kalender |
| **Agente do médico** | `doctor_*` | Praticien |
| **Modelos** | `interpretar_pedido` | Workers AI |

Alguns detalhes que não são óbvios pelo nome:

- `agenda_criar` aceita `valor_reais` e `desconto_reais` em reais e converte para centavos. Em pacote de terapia, o valor é por sessão e o desconto é sobre o pacote inteiro. O convite por e-mail sai sozinho quando há e-mail (informado ou no cadastro), e `enviar_email: false` desliga.
- `transcricoes` e `transcricao` devolvem a **situação** da transcrição (paciente, consulta, etapa, erro, tamanho), nunca o texto nem as notas clínicas, que são retirados da resposta.
- `teleconsulta_salas` cobre de três horas atrás até 14 dias à frente, com o link do médico e se o paciente já pode entrar.
- `pagamento_bloquear` desfaz só a liberação manual. Não toca em pagamento confirmado pelo meio de pagamento.

## Anotações das ferramentas

Toda ferramenta declara as anotações do MCP, para que o cliente saiba o risco antes de chamar e possa pedir confirmação quando fizer sentido. São quatro perfis:

| Perfil | `readOnlyHint` | `destructiveHint` | `openWorldHint` | Exemplos |
|---|---|---|---|---|
| **Leitura** | sim | não | não | `agenda_listar`, `paciente`, `transcricoes`, `site_pagina` |
| **Escrita** | não | não | não | `agenda_criar`, `agenda_alterar`, `pagamento_liberar`, `site_bloco_atualizar` |
| **Apaga** | não | sim | não | `agenda_apagar` |
| **Externa** | não | não | sim | `agenda_enviar_convite`, `pagamento_link`, `pagamento_conferir`, `mensagem_paciente`, `site_avaliacoes_sincronizar` |

"Externa" marca o que produz efeito fora da plataforma: um e-mail que sai, um checkout criado no meio de pagamento, uma página de terceiros lida. As instruções do servidor, enviadas ao cliente na inicialização, pedem que o assistente confirme com o médico antes de criar, apagar ou cobrar.

## Ferramentas do agente do médico

O agente do médico ([Praticien](https://github.com/myselfgus/StagePraticien)) tem um conjunto próprio de ferramentas: pasta e memória do paciente, transcrição, documentação, painel da linguagem, prescrição pelo [Apotheca](https://github.com/myselfgus/apotheca), arquivos, liberar e encerrar consulta, e outras. O StageMCP expõe cada uma como `doctor_<nome>`, sem copiar nenhuma:

```mermaid
flowchart TD
    A["DoctorRPC.ferramentas()"] --> B["Lista de declarações<br/>nome, descrição, parâmetros em JSON Schema"]
    B --> C["zDe converte cada JSON Schema em zod"]
    C --> D["Registra doctor_nome no servidor MCP"]
    D --> E{"O nome está na lista<br/>das que escrevem?"}
    E -- sim --> F["Anotação de escrita"]
    E -- não --> G["Anotação de leitura"]
    F & G --> H["Chamada: DoctorRPC.ferramenta(nome, argumentos)<br/>a execução acontece no Praticien"]
```

O conversor `zDe` cobre o subconjunto de JSON Schema que as declarações usam: texto, inteiro, número, booleano, enumeração de textos, lista e objeto com campos obrigatórios. Objetos aceitam campos extras, para que uma ferramenta que ganhe um parâmetro novo não seja rejeitada antes de a lista ser relida.

A lista fica em memória por cinco minutos. A classificação entre leitura e escrita é uma lista mantida aqui, e o padrão é leitura: ferramenta nova que escreva precisa ser acrescentada a ela.

## Pedido em texto livre

`interpretar_pedido` recebe uma frase como *"marca retorno da Maria quinta às 15h, 350 na InfinitePay"* e devolve os argumentos de `agenda_criar` ou de `agenda_alterar`. Dois modelos do Workers AI rodam em paralelo, cada um no que faz bem:

```mermaid
flowchart LR
    P["Pedido em texto livre<br/>mais a data e a hora de agora"] --> CL
    P --> CA

    subgraph CL["Modelo de decisão"]
        Q1["ação"]
        Q2["tipo de atendimento"]
        Q3["meio de pagamento"]
        Q4["dia, entre os próximos 28"]
        Q5["horário, de meia em meia hora"]
        Q6["valor, entre os da tabela"]
        Q7["enviar link? sem cobrança?"]
    end

    subgraph CA["Modelo de extração"]
        E1["nome do paciente"]
        E2["semanas do pacote"]
    end

    CL --> R["Leitura, confiança por campo,<br/>campos faltando e sugestão de ferramenta"]
    CA --> R
```

- **Decisão por escolha fechada.** O modelo de decisão nunca escreve uma data. Ele escolhe uma opção numa lista montada na hora: os próximos 28 dias, cada um com o dia da semana por extenso e a marca de hoje e amanhã, e os horários das 6h às 22h de meia em meia hora. Toda lista tem a opção "o pedido não cita".
- **Por que não extrair a data.** Nos testes, o modelo de extração errava datas relativas, como "quinta", e leu "dia 20 às 9h30" como 20h30. Transformar a data em escolha entre opções já resolvidas eliminou esse tipo de erro.
- **Extração só para texto aberto.** Nome do paciente e número de semanas não cabem em lista, então ficam com o modelo de extração.
- **Confiança explícita.** A resposta traz a confiança de cada campo e a lista do que faltou (paciente, dia, horário, tipo), para o assistente perguntar em vez de supor.
- **Sem efeito.** A ferramenta devolve uma sugestão `{ ferramenta, argumentos }`. Não chama a agenda.

## Do pedido ao horário

```mermaid
sequenceDiagram
    autonumber
    actor M as Médico
    participant C as Assistente
    participant D as dr-mcp
    participant U as Utente
    participant A as Kalender

    M->>C: marca a Laura na quinta às 10h, com link
    C->>D: interpretar_pedido
    D-->>C: sugestão de agenda_criar e o que faltou
    C->>D: pacientes_buscar
    D->>U: search
    U-->>D: cadastros encontrados
    D-->>C: lista de pacientes
    C->>M: confirma o horário e o paciente?
    M->>C: sim
    C->>D: agenda_criar com user_id
    D->>A: createAppointment
    A-->>D: horário criado, convite enviado
    D-->>C: resumo com os links do médico
```

## Mensagem ao paciente

`mensagem_paciente` monta uma mensagem no modelo visual do consultório a partir de peças simples: assunto, título, parágrafos, detalhes em pares de rótulo e valor, botões e assinatura.

```mermaid
flowchart TD
    IN["mensagem_paciente"] --> ID{"Como veio<br/>o paciente?"}
    ID -- user_id --> OK
    ID -- slug ou nome --> BUS["Busca no cadastro"]
    BUS --> N{"Quantos<br/>encontrou?"}
    N -- nenhum --> ERR["Erro: paciente não encontrado"]
    N -- mais de um --> LISTA["Devolve a lista e não envia"]
    N -- um --> OK["Paciente definido"]
    OK --> ENV{"enviar?"}
    ENV -- false --> PREV["Devolve só a prévia"]
    ENV -- true --> SAI["E-mail com cópia oculta ao médico<br/>e texto de WhatsApp com link"]
```

- **Nunca escolhe por conta própria.** Se o nome casa com mais de um cadastro, devolve a lista para o médico escolher.
- **Anexos restritos.** Até cinco arquivos, e cada chave precisa estar dentro de `patients/<slug>/arquivos/`. O esquema rejeita qualquer outro caminho antes de a chamada sair.
- **WhatsApp não é enviado.** A ferramenta devolve o texto formatado e um link `wa.me`. Quem envia é o médico.
- **Canal** pode ser e-mail, WhatsApp ou ambos.

## Briefing do dia

`briefing_enviar` entrega o briefing da manhã, ou o encerramento da noite, em dois passos independentes: guarda o texto na pasta do médico, pelo Praticien, e manda por e-mail ao médico, pela agenda. O destinatário do e-mail é fixo na configuração da agenda, de modo que essa ferramenta não serve para mandar e-mail a terceiros. Se um dos passos falha, o outro ainda acontece, e a resposta diz qual deu certo.

## Conteúdo do site e avaliações

As ferramentas `site_*` editam o conteúdo do site do consultório, guardado em um banco D1: páginas, blocos de cada página e chaves de configuração.

- As duas ferramentas de escrita exigem **JSON inteiro e válido**: o valor é analisado antes de gravar, e a resposta devolve o **antes e o depois**, para que uma alteração errada possa ser desfeita com o valor anterior.
- `site_avaliacoes_sincronizar` lê as opiniões públicas do perfil do médico em uma plataforma de avaliações e atualiza a tabela usada pelo site. No site entram só as **iniciais** do autor, a nota, o texto e a data.

## Datas

Todo o consultório funciona no fuso de São Paulo. `tempo.ts` trata isso em um lugar só: uma data sem fuso, como `2026-11-12T15:00`, é entendida como horário de São Paulo, e uma data com fuso é respeitada. As janelas de busca ("hoje", "próximos 14 dias") são calculadas em dias de São Paulo e convertidas para UTC só na hora de consultar.

## Verificação de saúde

`GET /health` testa as quatro ligações de que o servidor depende (agenda, cadastro, banco das transcrições e banco do site) e devolve a situação de cada uma. Serve para distinguir "o MCP está fora" de "um serviço por trás está fora".

## Ligações com a plataforma

| Serviço | Como | Para quê |
|---|---|---|
| [Kalender](https://github.com/myselfgus/StageSchedular) | `AgendaRPC` | horários, pagamentos, salas, convites, mensagens e e-mail ao médico |
| [Utente](https://github.com/myselfgus/StageUsager) | `ClientesRPC` | busca e leitura do cadastro, conversa do paciente |
| [Transcribe Meeting](https://github.com/myselfgus/WorkerTranscribeMeeting) | `WtmRPC` e leitura do D1 | situação das transcrições |
| [Praticien](https://github.com/myselfgus/StagePraticien) | `DoctorRPC` | ferramentas do agente do médico e guarda do briefing |
| [Patient Agent](https://github.com/myselfgus/WorkerPatientAgent) | indireto, pela agenda | anexos da pasta do paciente |
| [Apotheca](https://github.com/myselfgus/apotheca) | indireto, pelo Praticien | prescrição |

## Segurança e privacidade

- **O Worker não autentica quem chama.** O código não tem login, OAuth nem conferência de token. Ele pressupõe uma camada de acesso à frente do endereço. Publicá-lo sem essa camada dá a qualquer pessoa as ações do médico.
- **Sem estado e sem cópia.** Não há banco próprio, cache em disco nem registro do conteúdo das chamadas.
- **Mesmas regras das telas.** As escritas passam pelo RPC do serviço dono do dado, que aplica as validações dele.
- **Texto clínico fora das listas.** As ferramentas de transcrição removem o texto e as notas antes de responder.
- **Anexos presos à pasta do paciente** por expressão regular no esquema de entrada.
- **Destinatário fixo** no e-mail ao médico.
- **Avaliações só com iniciais.**
- **Anotações de risco** em todas as ferramentas, e instrução ao cliente para confirmar antes de criar, apagar ou cobrar. Essa confirmação é uma convenção com o cliente MCP, não uma trava do servidor.

## Recursos e dados

Onde este Worker guarda dados e o que ele usa da Cloudflare, lido do `wrangler.jsonc`.

```mermaid
flowchart LR
  W(["Worker<br/>dr-mcp"])
  W --- r1[("D1<br/>wtm")]
  W --- r2[("D1<br/>dr_blog")]
  W --- r3["Workers AI"]
```

| Recurso | Nome | Binding |
|---|---|---|
| D1 | `wtm` | `WTM_DB` |
| D1 | `dr_blog` | `SITE_DB` |
| Workers AI | — | — |

## Tecnologia

| Camada | Uso |
|---|---|
| Cloudflare Workers | servidor sem estado |
| Agents SDK (`createMcpHandler`) | transporte MCP por Streamable HTTP |
| `@modelcontextprotocol/server` | registro das ferramentas |
| zod | esquemas de entrada, inclusive os convertidos de JSON Schema |
| Service bindings com entrypoint | RPC com agenda, cadastro, transcrição e agente do médico |
| D1 | leitura das transcrições, leitura e escrita do site |
| Workers AI | decisão e extração em `interpretar_pedido` |

## Comandos

| Comando | O que roda |
|---|---|
| `npm run types` | `wrangler types` |
| `npm run check` | `tsc --noEmit` |
| `npm run dev` | `wrangler dev` |
| `npm run deploy` | `wrangler deploy` |

Nesta cópia, os endereços e identificadores do `wrangler.jsonc` são exemplos. Para publicar, é preciso trocar pelos da própria conta Cloudflare.

## Estrutura do repositório

```
src/
  index.ts        HTTP: /mcp e /health
  mcp.ts          servidor MCP e ferramentas próprias
  doctor.ts       espelho das ferramentas do agente do médico e briefing_enviar
  ia.ts           interpretar_pedido (decisão e extração)
  avaliacoes.ts   leitura e sincronização das avaliações do site
  rpc.ts          formas dos RPC usados
  tempo.ts        datas no fuso de São Paulo
```

## Sobre esta cópia pública

- **Estado do código:** igual ao da fonte em 07/12/2026 (commit `4eea137` da fonte).
- **O que muda em relação à fonte:** 5 arquivos, em que endereços e identificadores de implantação foram trocados por exemplos. Os outros arquivos de código são idênticos, um a um.
- **O que não vem:** as notas internas de desenvolvimento e o histórico de commits, que ficam na fonte.
- **Uso:** público para leitura; todos os direitos reservados. Veja [LICENSE](LICENSE).

## Autoria

Criado e mantido por **Gustavo Mendes e Silva** (IREAJE). Contato: doctor@drgustavomendes.com.
