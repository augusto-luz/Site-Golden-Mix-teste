// api/produtos.js
// Endpoint CRUD de produtos — Vercel Serverless Function + Neon (via @vercel/postgres)
//
// GET    /api/produtos        -> lista todos os produtos (público, usado no site)
// GET    /api/produtos?exclusivo=1 -> lista só as Peças Exclusivas (público)
// POST   /api/produtos        -> cria produto (exige senha admin)
// PUT    /api/produtos        -> atualiza produto (exige senha admin, precisa de "id" no body)
// DELETE /api/produtos?id=1   -> remove produto (exige senha admin)

const { sql } = require('@vercel/postgres');
const { compararSenhaSegura, aplicarRateLimit, validarEsquemaUrlImagem, primeiroValor } = require('./_lib/security');

// Limites de tamanho para os campos de texto — evita abuso (payloads gigantes) mesmo
// vindo de quem já tem a senha do admin, e mantém o banco/PDF do catálogo saudáveis.
const LIMITE_NOME = 200;
const LIMITE_CATEGORIA = 50;
const LIMITE_DESCRICAO = 2000;
const LIMITE_URL = 2000;

let tabelaVerificada = false;

async function garantirTabela() {
  if (tabelaVerificada) return;
  await sql`
    CREATE TABLE IF NOT EXISTS produtos (
      id SERIAL PRIMARY KEY,
      nome TEXT NOT NULL,
      preco NUMERIC(10,2) NOT NULL DEFAULT 0,
      categoria TEXT NOT NULL DEFAULT 'colares',
      descricao TEXT DEFAULT '',
      imagem_url TEXT DEFAULT '',
      criado_em TIMESTAMPTZ NOT NULL DEFAULT now()
    );
  `;
  // Migração segura: adiciona as colunas da 2ª e 3ª foto em bancos já existentes
  // (quem já tinha o site no ar antes de o produto ter 3 fotos).
  await sql`ALTER TABLE produtos ADD COLUMN IF NOT EXISTS imagem_url_2 TEXT DEFAULT '';`;
  await sql`ALTER TABLE produtos ADD COLUMN IF NOT EXISTS imagem_url_3 TEXT DEFAULT '';`;
  // Peças Exclusivas: marcação independente da categoria (a peça continua na categoria original).
  await sql`ALTER TABLE produtos ADD COLUMN IF NOT EXISTS exclusivo BOOLEAN NOT NULL DEFAULT false;`;
  tabelaVerificada = true;
}

function verificarSenha(req) {
  const esperado = process.env.ADMIN_PASSWORD;
  if (!esperado) {
    return { ok: false, status: 500, error: 'ADMIN_PASSWORD não configurado nas variáveis de ambiente do servidor.' };
  }
  const recebida = req.headers['x-admin-password'];
  if (!compararSenhaSegura(recebida, esperado)) {
    return { ok: false, status: 401, error: 'Senha administrativa inválida ou ausente.' };
  }
  return { ok: true };
}

// Corta o texto no limite (em vez de rejeitar tudo) para não travar o cadastro
// por um campo um pouco grande demais — mas nunca deixa passar sem limite.
// Aceita true/'true'/'1'/'on'/1 como verdadeiro (formulários e JSON variam).
function paraBooleano(valor) {
  return valor === true || valor === 1 || valor === '1' || valor === 'true' || valor === 'on';
}

function limitar(texto, tamanho) {
  return String(texto || '').slice(0, tamanho);
}

module.exports = async function handler(req, res) {
  try {
    await garantirTabela();

    if (req.method === 'GET') {
      if (primeiroValor(req.query.exclusivo) === '1') {
        const { rows } = await sql`SELECT * FROM produtos WHERE exclusivo = true ORDER BY criado_em DESC, id DESC;`;
        return res.status(200).json(rows);
      }
      const { rows } = await sql`SELECT * FROM produtos ORDER BY criado_em DESC, id DESC;`;
      return res.status(200).json(rows);
    }

    // A partir daqui, todas as operações alteram dados e exigem a senha do admin
    if (aplicarRateLimit(req, res, { chave: 'produtos-escrita', maxTentativas: 30, janelaMs: 60 * 1000 })) {
      return;
    }
    const auth = verificarSenha(req);
    if (!auth.ok) {
      return res.status(auth.status).json({ error: auth.error });
    }

    if (req.method === 'POST') {
      const body = req.body || {};
      const nome = limitar((body.nome || '').trim(), LIMITE_NOME);
      const categoria = limitar((body.categoria || '').trim(), LIMITE_CATEGORIA);
      const precoNum = parseFloat(body.preco);
      const descricao = limitar((body.descricao || '').trim(), LIMITE_DESCRICAO);
      const imagemUrl = validarEsquemaUrlImagem(limitar((body.imagem_url || '').trim(), LIMITE_URL));
      const imagemUrl2 = body.imagem_url_2 ? (validarEsquemaUrlImagem(limitar(body.imagem_url_2.trim(), LIMITE_URL)) || '') : '';
      const imagemUrl3 = body.imagem_url_3 ? (validarEsquemaUrlImagem(limitar(body.imagem_url_3.trim(), LIMITE_URL)) || '') : '';
      const exclusivo = paraBooleano(body.exclusivo);

      if (!nome || !categoria || isNaN(precoNum) || precoNum < 0 || precoNum > 1000000 || !imagemUrl) {
        return res.status(400).json({ error: 'Preencha nome, preço válido, categoria e uma foto principal com link http(s) válido.' });
      }

      const { rows } = await sql`
        INSERT INTO produtos (nome, preco, categoria, descricao, imagem_url, imagem_url_2, imagem_url_3, exclusivo)
        VALUES (${nome}, ${precoNum}, ${categoria}, ${descricao}, ${imagemUrl}, ${imagemUrl2}, ${imagemUrl3}, ${exclusivo})
        RETURNING *;
      `;
      return res.status(201).json(rows[0]);
    }

    if (req.method === 'PUT') {
      const body = req.body || {};
      const id = parseInt(body.id, 10);
      const nome = limitar((body.nome || '').trim(), LIMITE_NOME);
      const categoria = limitar((body.categoria || '').trim(), LIMITE_CATEGORIA);
      const precoNum = parseFloat(body.preco);
      const descricao = limitar((body.descricao || '').trim(), LIMITE_DESCRICAO);
      const imagemUrl = validarEsquemaUrlImagem(limitar((body.imagem_url || '').trim(), LIMITE_URL));
      const imagemUrl2 = body.imagem_url_2 ? (validarEsquemaUrlImagem(limitar(body.imagem_url_2.trim(), LIMITE_URL)) || '') : '';
      const imagemUrl3 = body.imagem_url_3 ? (validarEsquemaUrlImagem(limitar(body.imagem_url_3.trim(), LIMITE_URL)) || '') : '';
      // Se o campo não vier no corpo, mantém a marcação atual (compatível com chamadas antigas).
      const exclusivoOuNulo = body.exclusivo === undefined ? null : paraBooleano(body.exclusivo);

      if (!id) {
        return res.status(400).json({ error: 'ID do produto é obrigatório para atualizar.' });
      }
      if (!nome || !categoria || isNaN(precoNum) || precoNum < 0 || precoNum > 1000000 || !imagemUrl) {
        return res.status(400).json({ error: 'Preencha nome, preço válido, categoria e uma foto principal com link http(s) válido.' });
      }

      const { rows } = await sql`
        UPDATE produtos
        SET nome = ${nome}, preco = ${precoNum}, categoria = ${categoria},
            descricao = ${descricao}, imagem_url = ${imagemUrl},
            imagem_url_2 = ${imagemUrl2}, imagem_url_3 = ${imagemUrl3},
            exclusivo = COALESCE(${exclusivoOuNulo}::boolean, exclusivo)
        WHERE id = ${id}
        RETURNING *;
      `;

      if (rows.length === 0) {
        return res.status(404).json({ error: 'Produto não encontrado.' });
      }
      return res.status(200).json(rows[0]);
    }

    if (req.method === 'DELETE') {
      const id = parseInt(primeiroValor(req.query.id), 10);
      if (!id) {
        return res.status(400).json({ error: 'ID do produto é obrigatório para excluir.' });
      }
      await sql`DELETE FROM produtos WHERE id = ${id};`;
      return res.status(200).json({ ok: true });
    }

    res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    return res.status(405).json({ error: 'Método não permitido.' });

  } catch (err) {
    console.error('Erro em /api/produtos:', err);
    // Não devolve detalhes internos do erro pro cliente (pode vazar estrutura do
    // banco/infra) — o detalhe completo fica só no log do servidor (Vercel).
    return res.status(500).json({ error: 'Erro interno no servidor. Tente novamente em instantes.' });
  }
};
