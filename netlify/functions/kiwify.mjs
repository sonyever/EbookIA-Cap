/**
 * Webhook da Kiwify.
 *
 * A Kiwify chama este endereço a cada evento da loja. Quando a compra é
 * aprovada, o comprador é gravado no banco de acessos (Netlify Blobs) com
 * duas chaves — o CPF e o e-mail usados na compra. Em reembolso, as duas
 * chaves são apagadas e o acesso deixa de funcionar.
 *
 * Segurança: a Kiwify manda ?signature=<HMAC-SHA1 do corpo bruto com o token
 * configurado na loja>. Sem assinatura válida, o pedido é recusado.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

const LOJA = "acessos";

function assinaturaValida(corpoBruto, recebida) {
  const token = process.env.KIWIFY_TOKEN ?? "";
  if (!token || !recebida) return false;
  const esperada = createHmac("sha1", token).update(corpoBruto).digest("hex");
  const a = Buffer.from(esperada, "utf8");
  const b = Buffer.from(String(recebida).toLowerCase(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function apenasDigitos(texto) {
  return String(texto ?? "").replace(/\D/g, "");
}

function json(dados, status = 200) {
  return new Response(JSON.stringify(dados), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export default async (request, context) => {
  if (request.method !== "POST") {
    return json({ ok: false, erro: "use POST" }, 405);
  }

  const corpoBruto = await request.text();
  const url = new URL(request.url);
  const assinatura =
    url.searchParams.get("signature") ?? request.headers.get("x-kiwify-signature") ?? "";

  if (!assinaturaValida(corpoBruto, assinatura)) {
    console.warn("webhook recusado: assinatura inválida");
    return json({ ok: false, erro: "assinatura inválida" }, 401);
  }

  let evento;
  try {
    evento = JSON.parse(corpoBruto);
  } catch {
    return json({ ok: false, erro: "corpo não é JSON" }, 400);
  }

  const tipo = String(evento.webhook_event_type ?? "").toLowerCase();
  const situacao = String(evento.order_status ?? "").toLowerCase();
  const cliente = evento.Customer ?? {};
  const nome = cliente.full_name ?? cliente.name ?? "Comprador";
  const email = String(cliente.email ?? "").trim().toLowerCase();
  const cpf = apenasDigitos(cliente.CPF ?? cliente.cpf ?? "");
  const pedido = String(evento.order_id ?? "");

  const { getStore } = await import("@netlify/blobs");
  const loja = getStore(LOJA, { consistency: "strong" });

  const aprovada = tipo === "order_approved" || situacao === "paid";
  const reembolsada = tipo === "order_refunded" || situacao === "refunded";

  if (aprovada) {
    const registro = {
      nome,
      email,
      pedido,
      status: "ativo",
      produto: evento.Product?.product_name ?? "",
      valor: evento.Commissions?.charge_amount ?? null,
      data: new Date().toISOString(),
    };
    const gravadas = [];
    if (cpf) {
      await loja.setJSON(`cpf:${cpf}`, registro);
      gravadas.push(`cpf:${cpf}`);
    }
    if (email) {
      await loja.setJSON(`email:${email}`, registro);
      gravadas.push(`email:${email}`);
    }
    console.log(`acesso liberado para ${nome} (${pedido}): ${gravadas.join(", ") || "sem chave"}`);
    return json({ ok: true, acao: "acesso liberado", chaves: gravadas.length });
  }

  if (reembolsada) {
    if (cpf) await loja.delete(`cpf:${cpf}`);
    if (email) await loja.delete(`email:${email}`);
    console.log(`acesso removido para ${nome} (${pedido})`);
    return json({ ok: true, acao: "acesso removido" });
  }

  // Outros eventos (pix gerado, cartão recusado, etc.) são apenas registrados.
  console.log(`evento ignorado: ${tipo || situacao || "desconhecido"}`);
  return json({ ok: true, acao: "ignorado", evento: tipo || situacao });
};

export const config = { path: "/webhooks/kiwify" };
