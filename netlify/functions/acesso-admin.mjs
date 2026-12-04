/**
 * Liberação manual de acesso (venda combinada, Pix direto, cortesia).
 *
 * Protegido por token: exige o cabeçalho x-admin-token igual à variável de
 * ambiente ADMIN_TOKEN. Grava no mesmo banco de acessos que o webhook da
 * Kiwify usa, com as mesmas chaves (CPF e e-mail).
 *
 * POST /api/admin/acesso
 *   { "acao": "liberar", "nome": "Maria", "email": "maria@x.com", "cpf": "12345678909" }
 *   { "acao": "remover", "email": "maria@x.com" }
 */

import { timingSafeEqual } from "node:crypto";

const LOJA = "acessos";

function json(dados, status = 200) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

function autorizado(request) {
  const esperado = process.env.ADMIN_TOKEN ?? "";
  const recebido = request.headers.get("x-admin-token") ?? "";
  if (!esperado || !recebido) return false;
  const a = Buffer.from(esperado);
  const b = Buffer.from(recebido);
  return a.length === b.length && timingSafeEqual(a, b);
}

export default async (request) => {
  if (request.method !== "POST") return json({ ok: false, erro: "use POST" }, 405);
  if (!autorizado(request)) return json({ ok: false, erro: "não autorizado" }, 401);

  let dados;
  try {
    dados = await request.json();
  } catch {
    return json({ ok: false, erro: "corpo não é JSON" }, 400);
  }

  const cpf = String(dados.cpf ?? "").replace(/\D/g, "");
  const email = String(dados.email ?? "").trim().toLowerCase();
  const chaves = [];
  if (cpf) chaves.push(`cpf:${cpf}`);
  if (email) chaves.push(`email:${email}`);
  if (!chaves.length) return json({ ok: false, erro: "informe cpf ou email" }, 400);

  const { getStore } = await import("@netlify/blobs");
  const loja = getStore(LOJA, { consistency: "strong" });

  if (dados.acao === "remover") {
    for (const chave of chaves) await loja.delete(chave);
    console.log(`acesso manual removido: ${chaves.join(", ")}`);
    return json({ ok: true, acao: "removido", chaves });
  }

  const nome = String(dados.nome ?? "").trim();
  if (!nome) return json({ ok: false, erro: "informe nome" }, 400);

  const registro = {
    nome,
    email,
    pedido: dados.pedido ?? "manual",
    status: "ativo",
    produto: "Dominando a IA com Prompts Eficazes",
    data: new Date().toISOString(),
  };
  for (const chave of chaves) await loja.setJSON(chave, registro);
  console.log(`acesso manual liberado para ${nome}: ${chaves.join(", ")}`);
  return json({ ok: true, acao: "liberado", chaves });
};

export const config = { path: "/api/admin/acesso" };
