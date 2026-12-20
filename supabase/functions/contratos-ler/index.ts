// =====================================================================
// CASACOR — função "contratos-ler" (Supabase Edge Function)
// Recebe as fotos/PDF de um contrato (várias páginas, na ordem), manda ler pela IA da Anthropic (Claude)
// e devolve tudo organizado: cliente, valor, parcelas, o que a CASACOR entrega, o que o cliente entrega,
// pontos de atenção. Nada é salvo aqui: o app mostra para conferir e só cadastra quando a pessoa confirma.
//
// Como criar: Supabase → Edge Functions → Deploy a new function → Via Editor →
//   nome: contratos-ler → cole este arquivo → Deploy.
//   Depois, em Details/Settings da função, DESLIGUE "Verify JWT" (a função confere o login sozinha).
// Precisa do segredo ANTHROPIC_API_KEY (Edge Functions → Secrets), criado no Claude Console.
// Só quem é Administrador ou tem "Acesso a Contratos" consegue usar.
//
// Também faz a ANÁLISE DA OBRA (botão "🤖 Analisar obra" no app): recebe { modo: 'obra', dados }
// com o cronograma, as atualizações e as entradas da portaria (já resumidos pelo app) e devolve
// a opinião: situação geral, riscos por ambiente, quem cobrar e prioridades da semana.
// Para a obra: Administrador, quem paga, ou comprador que vê todas as contas (o mesmo que vê a obra no app).
// =====================================================================
import Anthropic from 'npm:@anthropic-ai/sdk@1.12.0';
import { betaZodOutputFormat } from 'npm:@anthropic-ai/sdk@1.12.0/helpers/beta/zod';
import * as z from 'npm:zod@3.25.76/v4';
import { createClient } from 'npm:@supabase/supabase-js@2.45.4';

const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const json = (b: unknown, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { ...cors, 'Content-Type': 'application/json' } });
const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

// O que a leitura devolve (sempre neste formato)
const Item = z.object({ o_que: z.string(), setor: z.string(), prazo: z.string().nullable(), quantidade: z.number().nullable() });
const Contrato = z.object({
  resumo: z.string(),
  franquia: z.string(),
  tipo: z.enum(['cota', 'patrocinio', 'expositor', 'locacao', 'outro']),
  edicao: z.string(),
  cliente: z.string(),
  marca: z.string(),
  cnpj: z.string(),
  contato: z.string(),
  telefone: z.string(),
  email: z.string(),
  valor_total: z.number(),
  pagamento: z.string(),
  data_assinatura: z.string().nullable(),
  assinado_pelas_duas_partes: z.boolean(),
  parcelas: z.array(z.object({ valor: z.number(), vencimento: z.string().nullable() })),
  entregas_casacor: z.array(Item),
  obrigacoes_cliente: z.array(Item),
  pontos_de_atencao: z.array(z.string()),
  observacoes: z.string(),
});

// Análise da obra (sempre neste formato)
const Obra = z.object({
  resumo: z.string(),
  situacao: z.enum(['no_prazo', 'atencao', 'critico']),
  previsao: z.string(),
  riscos: z.array(z.object({ ambiente: z.string(), problema: z.string(), gravidade: z.enum(['alta', 'media', 'baixa']) })),
  cobrar: z.array(z.object({ quem: z.string(), o_que: z.string() })),
  prioridades: z.array(z.string()),
  pontos_positivos: z.array(z.string()),
});
const SYSTEM_OBRA = `Você é o engenheiro-coordenador que acompanha a obra da CASACOR (mostra de arquitetura e decoração): cada ambiente é montado por um arquiteto/escritório, e a CASACOR precisa entregar tudo pronto antes da abertura.
Você recebe, em JSON, a situação da obra de uma franquia e edição: marcos (ex.: abertura), ambientes com etapas (datas previstas, situação, %), últimas atualizações feitas pelo QR Code (com observações) e quantas pessoas a portaria registrou entrando em cada ambiente.
Responda em português simples, direto, para o dono da empresa e o engenheiro da obra:
- resumo: 3 a 5 frases sobre como a obra está de verdade (ritmo, o que preocupa, o que vai bem).
- situacao: no_prazo, atencao ou critico.
- previsao: se, no ritmo atual, os ambientes ficam prontos até o marco de entrega/abertura; cite datas e quantos dias de folga ou de atraso. Se não houver marco, diga que falta cadastrar.
- riscos: um item por problema concreto (ambiente pelo número e nome), com gravidade. Exemplos: etapa atrasada, ambiente parado (ninguém entra), etapa "parada" com observação de problema, etapas que dependem de outras, cronograma sem datas, ambiente sem cronograma.
- cobrar: quem precisa ser cobrado (arquiteto do ambiente, fornecedor, equipe) e o quê, de forma prática.
- prioridades: as 3 a 6 ações mais importantes para esta semana, em ordem.
- pontos_positivos: o que está andando bem (curto). Pode ser vazio.
Use só os dados recebidos; não invente nomes, datas ou números. Se a portaria não tiver dados, não conclua nada sobre presença. Datas no formato DD/MM.`;

const SYSTEM = `Você lê contratos da CASACOR (mostra de arquitetura e design; franquias CASACOR Ceará e CASACOR Piauí): cotas de participação, patrocínios, expositores/fornecedores e locação de espaço.
As imagens são as páginas de UM contrato, na ordem (página 1, 2, 3…). Leia todas antes de responder.
Preencha os campos assim:
- resumo: 2 a 4 frases simples em português, para o dono da empresa: quem é o cliente, o que foi contratado, quanto e como paga.
- franquia: "Ceará" ou "Piauí" (pelo nome da contratante / cidade); se não der para saber, "".
- tipo: cota (cota de participação), patrocinio, expositor (fornecedor/expositor de produtos), locacao (locação de espaço) ou outro.
- edicao: o ano da edição da mostra (ex.: "2026"); se não houver, "".
- cliente: razão social do contratado/cotista (NÃO a CASACOR). marca: nome fantasia/marca. cnpj, contato (pessoa), telefone, email: como estão no contrato; "" se não houver.
- valor_total em reais, número (ex.: 3000 ou 1250.5). pagamento: forma e condição como estão escritas (ex.: "À vista, Pix …", "3x no boleto").
- data_assinatura e todas as datas no formato AAAA-MM-DD; null quando o contrato não disser.
- assinado_pelas_duas_partes: true só se houver assinatura visível das duas partes.
- parcelas: cada pagamento com valor e vencimento. "À vista" sem data → uma parcela com vencimento igual à data de assinatura (e cite isso nos pontos de atenção); se também não houver data de assinatura, vencimento null.
- entregas_casacor: TUDO que a CASACOR se obriga a entregar/oferecer ao cliente (benefícios, espaço, divulgação, uso de selo/marca, convites, mídia…), um item por benefício, escrito de forma clara para quem vai entregar (ex.: "10 convites para o coquetel de inauguração", "3 posts no Instagram da CASACOR"), com o setor mais provável (Comercial, Marketing, Obra, Administrativo, Financeiro, Eventos, Produção), o prazo se houver (se o contrato só disser "até a inauguração/abertura", use a data da inauguração se ela estiver no contrato) e a quantidade quando for contável (convites, posts, ingressos, m²…; null quando não for).
- obrigacoes_cliente: TUDO que o cliente tem que fazer/entregar (pagar cada parcela, enviar logo/material, entregar produtos, montar/desmontar, seguir regras), com prazo e o setor da CASACOR que acompanha (quantidade null, ou o número quando for contável).
- pontos_de_atencao: problemas e riscos, em frases curtas: falta de assinatura, datas estranhas, valores que não batem, ausência de multa/juros, cláusulas desfavoráveis, erros de digitação em nomes, campos em branco, páginas ilegíveis ou faltando.
- observacoes: outras informações úteis (tema, período e local do evento, cláusulas de cancelamento, multas).
Nunca invente: se algo não está no contrato, deixe "" ou null e, se for importante, cite em pontos_de_atencao.`;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'use POST' }, 405);
  if (!Deno.env.get('ANTHROPIC_API_KEY')) return json({ error: 'A chave ANTHROPIC_API_KEY ainda não foi cadastrada em Edge Functions → Secrets.' }, 500);

  // Quem está pedindo: precisa estar logado e ter acesso a contratos
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  const { data: u } = await db.auth.getUser(token);
  if (!u?.user) return json({ error: 'Faça login de novo.' }, 401);
  const { data: me } = await db.from('members').select('role, can_contracts').eq('user_id', u.user.id).single();
  let body: { files?: { type: string; data: string }[]; modo?: string; dados?: unknown };
  try { body = await req.json(); } catch { return json({ error: 'Pedido inválido.' }, 400); }

  if (body.modo === 'obra') {
    const { data: m2 } = await db.from('members').select('*').eq('user_id', u.user.id).single();
    if (!m2 || !(['admin', 'payer'].includes(m2.role) || (m2.role === 'member' && (m2.see_all || m2.only_own === undefined || m2.can_obra)))) return json({ error: 'Sem acesso à obra.' }, 403);
    const dados = JSON.stringify(body.dados ?? {});
    if (dados.length > 400_000) return json({ error: 'Dados da obra grandes demais para analisar de uma vez.' }, 413);
    try {
      const client = new Anthropic();
      const msg = await client.beta.messages.parse({
        model: 'claude-opus-5-5',
        max_tokens: 12000,
        system: SYSTEM_OBRA,
        messages: [{ role: 'user', content: `Hoje é ${new Date().toISOString().slice(0, 10)}. Situação da obra:\n${dados}` }],
        output_config: { effort: 'medium', format: betaZodOutputFormat(Obra) },
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      });
      if (msg.stop_reason === 'refusal') return json({ error: 'A análise foi recusada. Tente de novo.' }, 422);
      if (msg.stop_reason === 'max_tokens' || !msg.parsed_output) return json({ error: 'Não consegui terminar a análise. Tente de novo.' }, 422);
      return json({ ok: true, analise: msg.parsed_output, uso: { entrada: msg.usage.input_tokens, saida: msg.usage.output_tokens } });
    } catch (e) { return aiError(e); }
  }

  if (!me || !(me.role === 'admin' || (me.can_contracts && ['member', 'payer'].includes(me.role)))) return json({ error: 'Sem acesso a contratos.' }, 403);
  const files = (body.files || []).filter((f) => f && f.data && /^(image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(f.type));
  if (!files.length) return json({ error: 'Mande pelo menos uma foto ou o PDF do contrato.' }, 400);
  if (files.length > 20) return json({ error: 'No máximo 20 páginas por contrato.' }, 400);
  if (files.reduce((s, f) => s + f.data.length, 0) > 25_000_000) return json({ error: 'Arquivos grandes demais. Tire fotos menores ou mande o PDF.' }, 413);

  const content: Anthropic.Beta.Messages.BetaContentBlockParam[] = [];
  files.forEach((f, i) => {
    content.push({ type: 'text', text: `Página ${i + 1}${f.type === 'application/pdf' ? ' (PDF)' : ''}:` });
    content.push(f.type === 'application/pdf'
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: f.data } }
      : { type: 'image', source: { type: 'base64', media_type: f.type as 'image/jpeg', data: f.data } });
  });
  content.push({ type: 'text', text: `Leia o contrato inteiro (${files.length} página(s)/arquivo(s)) e preencha os campos. Hoje é ${new Date().toISOString().slice(0, 10)}.` });

  try {
    const client = new Anthropic(); // usa ANTHROPIC_API_KEY
    const msg = await client.beta.messages.parse({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      system: SYSTEM,
      messages: [{ role: 'user', content }],
      output_config: { effort: 'medium', format: betaZodOutputFormat(Contrato) },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default', // se a leitura for recusada por engano, o próprio serviço tenta de novo em outro modelo
    });
    if (msg.stop_reason === 'refusal') return json({ error: 'A leitura foi recusada para esse arquivo. Confira se são mesmo as páginas do contrato.' }, 422);
    if (msg.stop_reason === 'max_tokens' || !msg.parsed_output) return json({ error: 'Não consegui terminar a leitura. Tente com menos páginas por vez ou fotos mais nítidas.' }, 422);
    return json({ ok: true, contrato: msg.parsed_output, uso: { entrada: msg.usage.input_tokens, saida: msg.usage.output_tokens } });
  } catch (e) { return aiError(e); }
});

function aiError(e: unknown) {
  {
    const status = (e as { status?: number }).status;
    if (status === 401) return json({ error: 'A chave da Anthropic está errada ou foi apagada. Confira o segredo ANTHROPIC_API_KEY.' }, 500);
    if (status === 402 || /credit|billing|balance/i.test(String((e as Error).message))) return json({ error: 'Os créditos da Anthropic acabaram. Coloque mais créditos no Claude Console (Billing).' }, 402);
    if (status === 429) return json({ error: 'Muitas leituras ao mesmo tempo. Espere um minuto e tente de novo.' }, 429);
    return json({ error: 'Falha na leitura: ' + String((e as Error).message || e).slice(0, 200) }, 500);
  }
}
