import type { Config, Context } from "@netlify/edge-functions";

/**
 * Portão de acesso do ebook.
 *
 * - Toda página é protegida por padrão; só login.html, os endpoints /api/* e
 *   os arquivos estáticos (css, js, imagens, fontes) passam livremente.
 * - O login é feito por código de comprador, conferido no servidor (Edge),
 *   e a sessão fica num cookie HttpOnly assinado com HMAC-SHA256.
 * - Os códigos ficam na variável de ambiente ACCESS_CODES, no formato
 *   {"CODIGO-DO-COMPRADOR": "Nome do comprador", ...}
 */

const NOME_COOKIE = "ebook_acesso";
const DIAS_SESSAO = 30;
const encoder = new TextEncoder();

type Sessao = { nome: string; exp: number };

function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function deBase64url(texto: string): Uint8Array {
  const s = texto.replace(/-/g, "+").replace(/_/g, "/");
  const sobra = s.length % 4;
  const bin = atob(sobra ? s + "=".repeat(4 - sobra) : s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function assinar(dados: string, segredo: string): Promise<string> {
  const chave = await crypto.subtle.importKey(
    "raw",
    encoder.encode(segredo),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const assinatura = await crypto.subtle.sign("HMAC", chave, encoder.encode(dados));
  return base64url(new Uint8Array(assinatura));
}

/** Comparação em tempo constante, para não vazar informação por timing. */
function compararSeguro(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diferenca = 0;
  for (let i = 0; i < a.length; i++) diferenca |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diferenca === 0;
}

async function criarToken(nome: string, segredo: string): Promise<string> {
  const payload: Sessao = {
    nome,
    exp: Math.floor(Date.now() / 1000) + DIAS_SESSAO * 86400,
  };
  const corpo = base64url(encoder.encode(JSON.stringify(payload)));
  return `${corpo}.${await assinar(corpo, segredo)}`;
}

async function lerToken(token: string, segredo: string): Promise<Sessao | null> {
  const partes = token.split(".");
  if (partes.length !== 2) return null;
  const [corpo, assinatura] = partes;
  if (!compararSeguro(assinatura, await assinar(corpo, segredo))) return null;
  try {
    const payload = JSON.parse(new TextDecoder().decode(deBase64url(corpo))) as Sessao;
    if (typeof payload?.exp !== "number") return null;
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

function lerCookie(request: Request, nome: string): string | null {
  const bruto = request.headers.get("cookie");
  if (!bruto) return null;
  for (const parte of bruto.split(";")) {
    const [chave, ...resto] = parte.trim().split("=");
    if (chave === nome) return resto.join("=");
  }
  return null;
}

function normalizar(texto: string): string {
  return texto.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function carregarCodigos(): Record<string, string> {
  const bruto = Netlify.env.get("ACCESS_CODES") ?? "";
  if (!bruto.trim()) return {};
  try {
    const dados = JSON.parse(bruto);
    if (dados && typeof dados === "object") return dados as Record<string, string>;
  } catch {
    // aceita também uma lista simples: "CODIGO1,CODIGO2"
  }
  const mapa: Record<string, string> = {};
  for (const codigo of bruto.split(",")) {
    const limpo = codigo.trim();
    if (limpo) mapa[limpo] = "Leitor";
  }
  return mapa;
}

async function identificarComprador(codigo: string): Promise<string | null> {
  const alvo = normalizar(codigo);
  if (!alvo) return null;
  let encontrado: string | null = null;
  for (const [chave, nome] of Object.entries(carregarCodigos())) {
    if (compararSeguro(normalizar(String(chave)), alvo)) {
      encontrado = String(nome || "Leitor");
    }
  }
  return encontrado;
}

/** Só aceita caminhos relativos do próprio site, para evitar open redirect. */
function destinoSeguro(next: string | null): string {
  if (!next) return "/index.html";
  if (!next.startsWith("/") || next.startsWith("//")) return "/index.html";
  return next;
}

async function sessaoAtual(request: Request, segredo: string): Promise<Sessao | null> {
  const token = lerCookie(request, NOME_COOKIE);
  return token ? await lerToken(token, segredo) : null;
}

function cookieDeSessao(token: string): string {
  return `${NOME_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${
    DIAS_SESSAO * 86400
  }`;
}

function redirecionar(
  location: string,
  headers: Record<string, string> = {},
  status = 302,
): Response {
  return new Response(null, {
    status,
    headers: { Location: location, "Cache-Control": "no-store", ...headers },
  });
}

export default async function portao(
  request: Request,
  context: Context,
): Promise<Response | void> {
  const url = new URL(request.url);
  const caminho = url.pathname;
  const segredo = Netlify.env.get("SESSION_SECRET") ?? "";

  if (!segredo) {
    return new Response("Erro de configuração: SESSION_SECRET não definido.", {
      status: 500,
      headers: { "content-type": "text/plain; charset=utf-8" },
    });
  }

  // ---- Login por código ----
  if (caminho === "/api/login" && request.method === "POST") {
    let codigo = "";
    let next = url.searchParams.get("next");

    const tipo = request.headers.get("content-type") ?? "";
    if (tipo.includes("application/json")) {
      const dados = (await request.json().catch(() => ({}))) as Record<string, unknown>;
      codigo = String(dados.codigo ?? "");
      next = typeof dados.next === "string" ? dados.next : next;
    } else {
      const form = await request.formData();
      codigo = String(form.get("codigo") ?? "");
      const nextForm = form.get("next");
      if (typeof nextForm === "string" && nextForm) next = nextForm;
    }

    const nome = await identificarComprador(codigo);
    if (!nome) {
      const falha = new URL("/login.html", url.origin);
      falha.searchParams.set("erro", "1");
      if (next) falha.searchParams.set("next", destinoSeguro(next));
      return redirecionar(falha.pathname + falha.search, {}, 303);
    }

    const token = await criarToken(nome, segredo);
    return redirecionar(destinoSeguro(next), { "Set-Cookie": cookieDeSessao(token) }, 303);
  }

  // ---- Logout ----
  if (caminho === "/api/logout") {
    return redirecionar(
      "/login.html",
      { "Set-Cookie": `${NOME_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0` },
      303,
    );
  }

  // ---- Quem está logado (usado pelo botão "Sair") ----
  if (caminho === "/api/me") {
    const sessao = await sessaoAtual(request, segredo);
    if (!sessao) {
      return new Response(JSON.stringify({ autenticado: false }), {
        status: 401,
        headers: { "content-type": "application/json", "Cache-Control": "no-store" },
      });
    }
    return new Response(JSON.stringify({ autenticado: true, nome: sessao.nome }), {
      headers: { "content-type": "application/json", "Cache-Control": "no-store" },
    });
  }

  // ---- Página de login ----
  if (caminho === "/login.html") {
    const sessao = await sessaoAtual(request, segredo);
    if (sessao) return redirecionar(destinoSeguro(url.searchParams.get("next")));
    return context.next();
  }

  // ---- Qualquer outra página exige sessão válida ----
  const sessao = await sessaoAtual(request, segredo);
  if (!sessao) {
    const login = new URL("/login.html", url.origin);
    login.searchParams.set("next", caminho + url.search);
    return redirecionar(login.pathname + login.search);
  }

  return context.next();
}

export const config: Config = {
  path: "/*",
  excludedPath: [
    "/*.css",
    "/*.js",
    "/*.png",
    "/*.jpg",
    "/*.jpeg",
    "/*.gif",
    "/*.svg",
    "/*.webp",
    "/*.avif",
    "/*.ico",
    "/*.woff",
    "/*.woff2",
    "/*.ttf",
    "/favicon.ico",
    "/.netlify/*",
  ],
};
