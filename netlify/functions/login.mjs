/**
 * Login da área do comprador.
 *
 * Aceita três tipos de código:
 *   1. CPF usado na compra (só números, com ou sem pontuação)
 *   2. E-mail usado na compra
 *   3. Códigos de teste/brinde cadastrados na variável ACCESS_CODES
 *
 * Os compradores são gravados pela função kiwify.mjs quando a Kiwify avisa
 * uma compra aprovada. A sessão continua sendo um cookie HttpOnly assinado
 * com HMAC-SHA256, exatamente igual ao que a Edge Function confere.
 */

import { createHmac } from "node:crypto";

const NOME_COOKIE = "ebook_acesso";
const DIAS_SESSAO = 30;
const LOJA = "acessos";

function base64url(buffer) {
  return Buffer.from(buffer)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function criarToken(nome, segredo) {
  const payload = {
    nome,
    exp: Math.floor(Date.now() / 1000) + DIAS_SESSAO * 86400,
  };
  const corpo = base64url(Buffer.from(JSON.stringify(payload), "utf8"));
  const assinatura = base64url(createHmac("sha256", segredo).update(corpo).digest());
  return `${corpo}.${assinatura}`;
}

function cookieDeSessao(token) {
  return `${NOME_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${
    DIAS_SESSAO * 86400
  }`;
}

function destinoSeguro(next) {
  if (!next || typeof next !== "string") return "/index.html";
  if (!next.startsWith("/") || next.startsWith("//")) return "/index.html";
  return next;
}

function redirecionar(location, headers = {}, status = 303) {
  return new Response(null, {
    status,
    headers: { Location: location, "Cache-Control": "no-store", ...headers },
  });
}

/** Transforma o que a pessoa digitou na chave usada no banco de acessos. */
function chaveDeBusca(codigo) {
  const texto = String(codigo ?? "").trim();
  if (!texto) return null;
  if (texto.includes("@")) return `email:${texto.toLowerCase()}`;
  const digitos = texto.replace(/\D/g, "");
  if (digitos.length === 11 || digitos.length === 14) return `cpf:${digitos}`;
  return null;
}

function nomeDeCodigoFixo(codigo) {
  const bruto = process.env.ACCESS_CODES ?? "";
  if (!bruto.trim()) return null;
  const alvo = String(codigo).trim().toUpperCase().replace(/[^A-Z0-9]/g, "");

  try {
    const dados = JSON.parse(bruto);
    if (dados && typeof dados === "object") {
      for (const [chave, nome] of Object.entries(dados)) {
        if (String(chave).toUpperCase().replace(/[^A-Z0-9]/g, "") === alvo) {
          return String(nome || "Leitor");
        }
      }
      return null;
    }
  } catch {
    // cai para o formato de lista separada por vírgula
  }

  for (const item of bruto.split(",")) {
    if (item.trim().toUpperCase().replace(/[^A-Z0-9]/g, "") === alvo) return "Leitor";
  }
  return null;
}

async function lerCorpo(request) {
  const tipo = request.headers.get("content-type") ?? "";
  if (tipo.includes("application/json")) {
    const dados = await request.json().catch(() => ({}));
    return { codigo: String(dados.codigo ?? ""), next: dados.next };
  }
  const form = await request.formData().catch(() => null);
  if (!form) return { codigo: "", next: null };
  return { codigo: String(form.get("codigo") ?? ""), next: form.get("next") };
}

export default async (request, context) => {
  const url = new URL(request.url);
  const segredo = process.env.SESSION_SECRET ?? "";

  if (!segredo) {
    return new Response("Erro de configuração: SESSION_SECRET não definido.", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  if (request.method !== "POST") {
    return redirecionar("/login.html");
  }

  const { codigo, next } = await lerCorpo(request);
  let nome = nomeDeCodigoFixo(codigo);
  let origem = nome ? "codigo-fixo" : null;

  if (!nome) {
    const chave = chaveDeBusca(codigo);
    if (chave) {
      try {
        const { getStore } = await import("@netlify/blobs");
        // O webhook grava com consistência forte; os acessos manuais (via API
        // REST) caem na camada padrão. Por isso tentamos as duas.
        let registro = await getStore(LOJA, { consistency: "strong" }).get(chave, {
          type: "json",
        });
        if (!registro) {
          registro = await getStore(LOJA).get(chave, { type: "json" });
        }
        if (registro && registro.status !== "reembolsado") {
          nome = registro.nome || "Comprador";
          origem = "compra";
        }
      } catch (erro) {
        console.error("falha ao consultar o banco de acessos", erro);
      }
    }
  }

  if (!nome) {
    const falha = new URL("/login.html", url.origin);
    falha.searchParams.set("erro", "1");
    if (next) falha.searchParams.set("next", destinoSeguro(next));
    return redirecionar(falha.pathname + falha.search);
  }

  console.log(`login ok (${origem}) para ${nome}`);
  return redirecionar(destinoSeguro(next), {
    "Set-Cookie": cookieDeSessao(criarToken(nome, segredo)),
  });
};

export const config = { path: "/api/login" };
