// api/catalogo-lookbook.js
// Catálogo em PDF no estilo "lookbook": uma peça por página, foto grande em tela cheia,
// foto menor com moldura branca, ficha técnica, valor e bolinhas de cor.
//
// GET /api/catalogo-lookbook                      -> todas as peças
// GET /api/catalogo-lookbook?categoria=aneis      -> só uma categoria
// GET /api/catalogo-lookbook?categoria=exclusivas -> só as Peças Exclusivas (marcadas no admin)
// GET /api/catalogo-lookbook?download=1           -> força o download

const { sql } = require('@vercel/postgres');
const PDFDocument = require('pdfkit');
const path = require('path');
const fs = require('fs');
const { aplicarRateLimit, validarUrlImagemSegura, primeiroValor } = require('./_lib/security');

let sharp = null;
try {
  sharp = require('sharp');
} catch (e) {
  console.error('Não foi possível carregar o módulo sharp — o catálogo será gerado sem fotos:', e && e.message);
}

/* ------------------------------------------------------------------ */
/* Validação numérica segura contra NaN / Infinity                    */
/* ------------------------------------------------------------------ */
function num(v, fallback) {
  const padrao = typeof fallback === 'number' && Number.isFinite(fallback) ? fallback : 0;
  if (v === null || v === undefined || v === '') return padrao;
  const n = Number(v);
  return Number.isFinite(n) ? n : padrao;
}

/* ------------------------------------------------------------------ */
/* Design                                                              */
/* ------------------------------------------------------------------ */
const CORES = {
  creamHeader: '#efeee6',
  cream: '#f8f3e9',
  creamDeep: '#ecdfc2',
  goldLight: '#efd89b',
  gold: '#c9a24d',
  goldDeep: '#8a5e22',
  ink: '#241b12',
  inkSoft: '#5c5040',
  white: '#fffdf8'
};

const CATEGORIA_LABELS = {
  aneis: 'Anéis', colares: 'Colares', brincos: 'Brincos',
  pulseiras: 'Pulseiras', conjuntos: 'Conjuntos', pingentes: 'Pingentes',
  broches: 'Broches'
};

const WHATSAPP = '5592984602401';

// A4
const W = 595.28;
const H = 841.89;

const MAIN_H = 548;
const MOLDURA = { x: 254, y: 392, w: 328, h: 338, borda: 7 };
const MINI = { x: 16, y: 326, w: 150, h: 212, borda: 6 };
const COL_TEXTO = { x: 16, w: 226 };
const AMOSTRAS = { raio: 19, passo: 76, centroY: 786, ultimoX: W - 66 };

const ESCALA = 1.35;
const VARIANTES = {
  main:  { w: Math.round(W * ESCALA), h: Math.round(MAIN_H * ESCALA), q: 76, pos: 'attention' },
  inset: { w: Math.round((MOLDURA.w - MOLDURA.borda * 2) * ESCALA), h: Math.round((MOLDURA.h - MOLDURA.borda * 2) * ESCALA), q: 76, pos: 'centre' },
  mini:  { w: Math.round((MINI.w - MINI.borda * 2) * ESCALA), h: Math.round((MINI.h - MINI.borda * 2) * ESCALA), q: 76, pos: 'centre' },
  full:  { w: Math.round(W * 1.5), h: Math.round(H * 1.5), q: 78, pos: 'attention' }
};

/* ------------------------------------------------------------------ */
/* Fontes                                                              */
/* ------------------------------------------------------------------ */
const PASTA_FONTES = path.join(__dirname, '_fonts');
const FONTES = {
  serifLight:     ['CormorantGaramond-Light.ttf', 'Times-Roman'],
  serif:          ['CormorantGaramond-Regular.ttf', 'Times-Roman'],
  serifSemi:      ['CormorantGaramond-SemiBold.ttf', 'Times-Bold'],
  serifItalic:    ['CormorantGaramond-Italic.ttf', 'Times-Italic'],
  serifBold:      ['CormorantGaramond-Bold.ttf', 'Times-Bold'],
  sansLight:      ['Roboto-Light.ttf', 'Helvetica'],
  sans:           ['Roboto-Regular.ttf', 'Helvetica'],
  sansMedium:     ['Roboto-Medium.ttf', 'Helvetica-Bold'],
  sansBold:       ['Roboto-Bold.ttf', 'Helvetica-Bold'],
  sansBoldItalic: ['Roboto-BoldItalic.ttf', 'Helvetica-BoldOblique']
};

function registrarFontes(doc) {
  const F = {};
  Object.keys(FONTES).forEach(function (chave) {
    const caminho = path.join(PASTA_FONTES, FONTES[chave][0]);
    try {
      if (fs.existsSync(caminho)) {
        doc.registerFont(chave, caminho);
        F[chave] = chave;
        return;
      }
    } catch (e) { /* cai no fallback */ }
    F[chave] = FONTES[chave][1];
  });
  return F;
}

/* ------------------------------------------------------------------ */
/* Ficha técnica e cores, lidas da descrição                           */
/* ------------------------------------------------------------------ */
function norm(s) {
  return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim();
}

function listaPt(itens) {
  if (!itens.length) return '';
  const ajust = itens.map(function (t, i) { return i === 0 ? t : t.charAt(0).toLowerCase() + t.slice(1); });
  if (ajust.length === 1) return ajust[0];
  return ajust.slice(0, -1).join(', ') + ' e ' + ajust[ajust.length - 1];
}

const SUBSTANTIVOS = {
  anel: 'm', colar: 'm', brinco: 'm', argola: 'f', pulseira: 'f', bracelete: 'm', gargantilha: 'f',
  corrente: 'f', conjunto: 'm', pingente: 'm', broche: 'm', aro: 'm', choker: 'm', tornozeleira: 'f'
};
function generoDaPeca(nome) {
  const palavras = norm(nome).split(' ').slice(0, 4);
  for (let i = 0; i < palavras.length; i++) {
    if (SUBSTANTIVOS[palavras[i]]) return SUBSTANTIVOS[palavras[i]];
  }
  return 'm';
}

const ACABAMENTOS = [
  [/cravejad/, 'Cravejado', 'Cravejada'],
  [/cravacao inglesa/, 'Cravação inglesa', 'Cravação inglesa'],
  [/\blis[oa]s?\b/, 'Liso', 'Lisa'],
  [/fosc[oa]/, 'Fosco', 'Fosca'],
  [/texturizad/, 'Texturizado', 'Texturizada'],
  [/vazad/, 'Vazado', 'Vazada'],
  [/martelad/, 'Martelado', 'Martelada'],
  [/trancad/, 'Trançado', 'Trançada'],
  [/craquelad/, 'Craquelado', 'Craquelada'],
  [/escovad/, 'Escovado', 'Escovada'],
  [/abaulad/, 'Abaulado', 'Abaulada'],
  [/ondulad/, 'Ondulado', 'Ondulada'],
  [/esmalt/, 'Esmaltado', 'Esmaltada'],
  [/aramad/, 'Aramado', 'Aramada'],
  [/polid/, 'Polido', 'Polida']
];

const PEDRAS = [
  [/madre\s*perola/, 'Madrepérola'],
  [/zirconi/, 'Zircônias'],
  [/cristal|cristais/, 'Cristais'],
  [/strass/, 'Strass'],
  [/navete/, 'Navetes'],
  [/ametista/, 'Ametista'],
  [/turmalina/, 'Turmalina'],
  [/topazio/, 'Topázio'],
  [/citrino/, 'Citrino'],
  [/morganita/, 'Morganita'],
  [/feldspato/, 'Feldspato'],
  [/esmeralda/, 'Esmeralda'],
  [/safira/, 'Safira'],
  [/olho de tigre/, 'Olho de tigre'],
  [/agata/, 'Ágata'],
  [/onix/, 'Ônix'],
  [/quartzo/, 'Quartzo'],
  [/opala/, 'Opala'],
  [/howlita/, 'Howlita'],
  [/druza/, 'Druza'],
  [/pedra natural/, 'Pedra natural']
];

const MATERIAIS = [
  [/prata\s*925|prata de lei/, 'Prata 925'],
  [/\baco\b|inox/, 'Aço inoxidável'],
  [/acrilic/, 'Acrílico'],
  [/resina/, 'Resina'],
  [/\blatao\b/, 'Latão'],
  [/\bzamac\b|zamak/, 'Zamac']
];

const CORES_PECA = [
  [/azul\s*(bebe|claro)/, 'Azul claro', 'azulClaro'],
  [/azul/, 'Azul', 'azul'],
  [/verde/, 'Verde', 'verde'],
  [/vermelho/, 'Vermelho', 'vermelho'],
  [/\brosa\b|fuscia|fucsia|\bpink\b/, 'Rosa', 'rosa'],
  [/roxo|lilas|violeta/, 'Roxo', 'roxo'],
  [/preto/, 'Preto', 'preto'],
  [/off\s*white/, 'Off white', 'offwhite'],
  [/\bbranco\b/, 'Branco', 'branco'],
  [/\bnude\b/, 'Nude', 'nude'],
  [/terracota/, 'Terracota', 'terracota'],
  [/mostarda/, 'Mostarda', 'mostarda'],
  [/amarelo/, 'Amarelo', 'amarelo'],
  [/laranja/, 'Laranja', 'laranja'],
  [/marrom|caramelo/, 'Marrom', 'marrom'],
  [/turquesa/, 'Turquesa', 'turquesa'],
  [/coral/, 'Coral', 'coral'],
  [/incolor|transparente/, 'Incolor', 'incolor'],
  [/colorid[oa]s?|multicolor/, 'Colorido', 'colorido']
];

const PALETA = {
  dourado:  ['#f6e3a6', '#d4af5a', '#9a6d28'],
  prata:    ['#fafafa', '#c4c8ce', '#868c95'],
  rose:     ['#f8dcd0', '#dba592', '#a96d5f'],
  grafite:  ['#8b8b8b', '#444444', '#151515'],
  azulClaro:['#e4f1fb', '#bcdcf2', '#8fbbdb'],
  azul:     ['#a9c7ee', '#4f7fc4', '#2c4f86'],
  verde:    ['#a8d7b4', '#4c9a62', '#2b6a3f'],
  vermelho: ['#f0a29a', '#c8372d', '#8a1f18'],
  rosa:     ['#f9c8d8', '#e8789e', '#b04468'],
  roxo:     ['#d5c0ec', '#8d5fc4', '#5a3590'],
  preto:    ['#777777', '#222222', '#000000'],
  offwhite: ['#ffffff', '#f4f1e8', '#ddd7c6'],
  branco:   ['#ffffff', '#f7f5ee', '#e0dacb'],
  nude:     ['#f3e0cf', '#dcb999', '#b08a68'],
  terracota:['#e0a58a', '#b8603f', '#7d3a22'],
  mostarda: ['#f6e08a', '#e0b030', '#a67c10'],
  amarelo:  ['#fbefa0', '#f0cf3a', '#bf9a10'],
  laranja:  ['#f8b49a', '#ee7a52', '#b34a2a'],
  marrom:   ['#c9a07c', '#8a5a37', '#55321a'],
  turquesa: ['#a8e6e0', '#3cbab0', '#1f7f78'],
  coral:    ['#f9b7a5', '#f26e55', '#b8402c'],
  incolor:  ['#ffffff', '#eef3f7', '#cfd8de'],
  colorido: ['#e8789e', '#e0b030', '#4c9a62', '#4f7fc4']
};

function acharPrimeiro(lista, texto, idx) {
  const out = [];
  lista.forEach(function (par) {
    if (par[0].test(texto)) out.push(par[idx == null ? 1 : idx]);
  });
  return out;
}

function detectarBanho(t) {
  const partes = [];
  const tem18 = /\b18\s*k\b|18k/.test(t);
  const ouroRose = /ouro\s*rose/.test(t);
  const semOuroRose = t.replace(/ouro\s*rose/g, ' ');
  const temOuro = /\bouro\b/.test(semOuroRose);
  const temRose = ouroRose || (temOuro && /\brose\b/.test(semOuroRose)) || /banh\w*\s+(de\s+|em\s+)?rose/.test(semOuroRose);
  const rodioNegro = /rodio\s*(negro|preto)/.test(t);
  const rodioBranco = /rodio\s*branco/.test(t);
  const rodioGenerico = !rodioNegro && !rodioBranco && /rodio|rodinad/.test(t);

  if (temOuro) partes.push(tem18 ? 'Ouro 18k' : 'Ouro');
  if (temRose) partes.push(ouroRose && !temOuro ? 'Ouro rosé' : 'Rosé');
  if (rodioBranco) partes.push('Ródio branco');
  if (rodioGenerico) partes.push('Ródio');
  if (rodioNegro) partes.push('Ródio negro');
  if (/chapead/.test(t)) partes.push('Chapeado');
  if (/folheado/.test(t)) partes.push('Folheado');

  const mil = t.match(/(\d{1,3})\s*milesimos?/);
  if (mil) {
    if (partes.length) partes[0] += ' (' + mil[1] + ' milésimos)';
    else partes.push(mil[1] + ' milésimos');
  }
  return listaPt(partes);
}

function detectarMetais(t) {
  const out = [];
  const ouroRose = /ouro\s*rose/.test(t);
  const sem = t.replace(/ouro\s*rose/g, ' ');
  if (/dourad|\bouro\b|\bgold\b/.test(sem)) out.push({ rotulo: 'Dourado', paleta: 'dourado' });
  if (/prat(a|eado)|rodio(?!\s*(negro|preto))|rodinad|rhodium|cromad|\bsilver\b/.test(t)) out.push({ rotulo: 'Prata', paleta: 'prata' });
  if (ouroRose || /\brose\b|rose gold/.test(sem)) out.push({ rotulo: 'Rosé', paleta: 'rose' });
  if (/rodio\s*(negro|preto)|\bgrafite\b|\bnegro\b/.test(t)) out.push({ rotulo: 'Grafite', paleta: 'grafite' });
  return out;
}

function detectarMedida(t, ehAnel) {
  const partes = [];
  const aro = t.match(/\baro\s*(\d{2})\b/) || t.match(/\b(?:n|no)\s*[°º.]?\s*(\d{2})\b/);
  if (aro && +aro[1] >= 10 && +aro[1] <= 30) partes.push((ehAnel || /\baro\s*\d{2}/.test(t) ? 'Aro ' : 'Nº ') + aro[1]);

  const abertura = t.match(/abertura\s*(?:de\s*)?(\d+(?:[.,]\d+)?)\s*mm/);
  if (abertura) partes.push('Abertura ' + abertura[1].replace('.', ',') + ' mm');

  const cm = t.match(/(\d+(?:[.,]\d+)?)\s*cm\b/);
  if (cm) partes.push(cm[1].replace('.', ',') + ' cm');

  const semAbertura = t.replace(/abertura\s*(?:de\s*)?\d+(?:[.,]\d+)?\s*mm/g, ' ');
  const mm = semAbertura.match(/(\d+(?:[.,]\d+)?)\s*mm\b/);
  if (mm) partes.push(mm[1].replace('.', ',') + ' mm');

  if (!partes.length) {
    const tam = t.match(/\b(pequen[oa]|medi[oa]|grande)\b/);
    if (tam) {
      const mapa = { pequeno: 'Pequeno', pequena: 'Pequena', medio: 'Médio', media: 'Média', grande: 'Grande' };
      partes.push(mapa[tam[1]] || tam[1]);
    }
  }
  return partes.join('  ·  ');
}

function extrairFicha(produto) {
  const textos = [norm(produto.descricao), norm(produto.nome)];
  const nomeNorm = textos[1];
  const feminino = generoDaPeca(produto.nome) === 'f';
  const ehAnel = /\banel\b/.test(nomeNorm) || /^an[eé]is$/.test(norm(produto.categoria));

  function primeiroNaoVazio(fn) {
    for (let i = 0; i < textos.length; i++) {
      if (!textos[i]) continue;
      const r = fn(textos[i]);
      if (r && (!Array.isArray(r) || r.length)) return r;
    }
    return Array.isArray(fn('')) ? [] : '';
  }

  const banho = primeiroNaoVazio(detectarBanho);
  const material = primeiroNaoVazio(function (t) { return listaPt(acharPrimeiro(MATERIAIS, t, 1)); });
  const pedras = primeiroNaoVazio(function (t) {
    const sem = t.replace(/madre\s*perola/g, ' ');
    const lista = acharPrimeiro(PEDRAS, t, 1);
    if (/perola/.test(sem)) lista.push('Pérolas');
    return listaPt(lista.slice(0, 4));
  });
  const acabamento = primeiroNaoVazio(function (t) {
    return listaPt(acharPrimeiro(ACABAMENTOS, t, feminino ? 2 : 1).slice(0, 4));
  });
  const medida = primeiroNaoVazio(function (t) { return detectarMedida(t, ehAnel); });
  const diferencial = primeiroNaoVazio(function (t) {
    const d = [];
    if (/antialerg|hipoalerg/.test(t)) d.push('Antialérgico');
    if (/sem niquel|livre de niquel|nickel free/.test(t)) d.push('Sem níquel');
    return listaPt(d);
  });

  const linhas = [];
  if (banho) linhas.push({ rotulo: 'Banho', valor: banho });
  if (material) linhas.push({ rotulo: 'Material', valor: material });
  if (pedras) linhas.push({ rotulo: 'Pedras', valor: pedras });
  if (acabamento) linhas.push({ rotulo: 'Acabamento', valor: acabamento });
  if (medida) linhas.push({ rotulo: 'Medida', valor: medida });
  if (diferencial) linhas.push({ rotulo: 'Diferencial', valor: diferencial });

  if (!linhas.length) {
    const d = String(produto.descricao || '').replace(/\s+/g, ' ').trim();
    if (d) linhas.push({ rotulo: 'Detalhes', valor: d.length > 140 ? d.slice(0, 137) + '…' : d });
  }

  function coresExtras(t) {
    const sem = t.replace(/rodio\s*branco/g, ' ');
    const out = [];
    CORES_PECA.forEach(function (c) {
      if (!c[0].test(sem)) return;
      if (c[2] === 'branco' && /off\s*white/.test(sem)) return;
      if (c[2] === 'azul' && /azul\s*(bebe|claro)/.test(sem)) return;
      out.push({ rotulo: c[1], paleta: c[2] });
    });
    return out;
  }
  let metais = [];
  let extras = [];
  for (let i = 0; i < textos.length; i++) {
    if (!metais.length) metais = detectarMetais(textos[i]);
    if (!extras.length) extras = coresExtras(textos[i]);
  }
  const cores = metais.concat(extras);

  return { linhas: linhas, cores: cores.slice(0, 4) };
}

/* ------------------------------------------------------------------ */
/* Imagens                                                             */
/* ------------------------------------------------------------------ */
const HEADERS_IMAGEM = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
  'Accept': 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8',
  'Referer': 'https://www.mercadolivre.com.br/'
};
const ORCAMENTO_TEMPO_IMAGENS_MS = 18000;
const FRACAO_MODO_APERTADO = 0.7;
const CONCORRENCIA_IMAGENS = 12;
const LIMITE_BYTES_IMAGEM = 12 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const FUNDO_RGB = { r: 255, g: 253, b: 248 };

async function baixarComRedirectsSeguros(urlInicial) {
  let url = urlInicial;
  for (let salto = 0; salto <= MAX_REDIRECTS; salto++) {
    const urlSegura = await validarUrlImagemSegura(url);
    if (!urlSegura) return null;

    const controller = new AbortController();
    const timeout = setTimeout(function () { controller.abort(); }, 6000);
    let resposta;
    try {
      resposta = await fetch(urlSegura, { signal: controller.signal, headers: HEADERS_IMAGEM, redirect: 'manual' });
    } finally {
      clearTimeout(timeout);
    }
    if (resposta.status >= 300 && resposta.status < 400) {
      const destino = resposta.headers.get('location');
      if (!destino) return null;
      url = new URL(destino, urlSegura).href;
      continue;
    }
    return resposta.ok ? resposta : null;
  }
  return null;
}

async function baixarBruto(url) {
  const resposta = await baixarComRedirectsSeguros(url);
  if (!resposta) return null;
  const informado = parseInt(resposta.headers.get('content-length') || '0', 10);
  if (informado && informado > LIMITE_BYTES_IMAGEM) return null;
  const buf = Buffer.from(await resposta.arrayBuffer());
  return buf.length > LIMITE_BYTES_IMAGEM ? null : buf;
}

async function processarTarefa(url, chaves) {
  const saida = {};
  if (!sharp) return saida;
  let bruto;
  try { bruto = await baixarBruto(url); } catch (e) { return saida; }
  if (!bruto) return saida;
  const atencao = (sharp.strategy && sharp.strategy.attention) || 'centre';
  for (let i = 0; i < chaves.length; i++) {
    const v = VARIANTES[chaves[i]];
    if (!v) continue;
    const posicao = v.pos === 'attention' ? atencao : 'centre';
    try {
      saida[chaves[i]] = await sharp(bruto, { limitInputPixels: 60000000 })
        .rotate()
        .flatten({ background: FUNDO_RGB })
        .resize(Math.max(1, num(v.w, 400)), Math.max(1, num(v.h, 400)), { fit: 'cover', position: posicao })
        .jpeg({ quality: num(v.q, 76) })
        .toBuffer();
    } catch (e) { /* sem este recorte */ }
  }
  return saida;
}

async function baixarTudo(tarefas) {
  const lista = Array.from(tarefas.entries());
  const resultado = new Map();
  const inicio = Date.now();
  let indice = 0;
  async function worker() {
    while (indice < lista.length) {
      const decorrido = Date.now() - inicio;
      if (decorrido > ORCAMENTO_TEMPO_IMAGENS_MS) return;
      const meu = indice++;
      let chaves = Array.from(lista[meu][1]);
      if (decorrido > ORCAMENTO_TEMPO_IMAGENS_MS * FRACAO_MODO_APERTADO) {
        chaves = chaves.filter(function (k) { return k === 'main' || k === 'full'; });
        if (!chaves.length) continue;
      }
      resultado.set(lista[meu][0], await processarTarefa(lista[meu][0], chaves));
    }
  }
  const workers = [];
  for (let i = 0; i < CONCORRENCIA_IMAGENS; i++) workers.push(worker());
  await Promise.all(workers);
  return resultado;
}

let logoCache = null;
async function carregarLogo() {
  if (logoCache) return logoCache;
  const candidatos = [path.join(process.cwd(), 'logo.png'), path.join(__dirname, '..', 'logo.png')];
  const caminho = candidatos.find(function (c) { return fs.existsSync(c); });
  if (!caminho) return null;
  try {
    const bruto = fs.readFileSync(caminho);
    if (!sharp) {
      logoCache = { buffer: bruto, fundo: CORES.creamHeader };
      return logoCache;
    }
    const meta = await sharp(bruto).metadata();
    const buffer = await sharp(bruto).flatten({ background: '#efeee6' }).resize({ width: 1200, withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    const height = Math.max(8, num(meta && meta.height, 800));
    const pixel = await sharp(bruto).flatten({ background: '#efeee6' })
      .extract({ left: 4, top: Math.max(0, height - 6), width: 1, height: 1 })
      .raw().toBuffer();
    const hex = '#' + [pixel[0], pixel[1], pixel[2]].map(function (v) { return num(v, 239).toString(16).padStart(2, '0'); }).join('');
    logoCache = { buffer: buffer, fundo: hex };
    return logoCache;
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Dados                                                               */
/* ------------------------------------------------------------------ */
// A coluna "exclusivo" é criada pela API de produtos. Aqui garantimos que ela exista também,
// caso o catálogo de exclusivas seja aberto antes de qualquer chamada a /api/produtos.
let colunaExclusivoVerificada = false;
async function garantirColunaExclusivo() {
  if (colunaExclusivoVerificada) return;
  await sql`ALTER TABLE produtos ADD COLUMN IF NOT EXISTS exclusivo BOOLEAN NOT NULL DEFAULT false;`;
  colunaExclusivoVerificada = true;
}

async function buscarProdutos(categoria) {
  if (categoria === 'exclusivas') {
    await garantirColunaExclusivo();
    const { rows } = await sql`SELECT * FROM produtos WHERE exclusivo = true ORDER BY categoria, nome;`;
    return rows || [];
  }
  if (categoria && categoria !== 'todos') {
    const { rows } = await sql`SELECT * FROM produtos WHERE categoria = ${categoria} ORDER BY categoria, nome;`;
    return rows || [];
  }
  const { rows } = await sql`SELECT * FROM produtos ORDER BY categoria, nome;`;
  return rows || [];
}

function rotuloCategoria(cat) {
  if (cat === 'exclusivas') return 'Peças Exclusivas';
  return CATEGORIA_LABELS[cat] || (cat ? String(cat).charAt(0).toUpperCase() + String(cat).slice(1) : 'Outros');
}

function formatarPreco(preco) {
  const n = Number(preco);
  if (!Number.isFinite(n)) return 'Consulte';
  return 'R$ ' + n.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function linkWhatsApp(p, fotoUrl, siteBase) {
  const ref = String(p.id != null ? p.id : '').padStart(4, '0');
  const linhas = [
    'Olá! Vi no catálogo da Golden Mix Semijoias e tenho interesse nesta peça:',
    '*' + (p.nome || '') + '*' + (p.exclusivo === true ? ' — Peça Exclusiva' : '') + ' (Ref: ' + ref + ')',
    'Valor: ' + formatarPreco(p.preco)
  ];
  if (fotoUrl && /^https?:\/\//i.test(fotoUrl)) linhas.push('Foto: ' + fotoUrl);
  if (siteBase) linhas.push('Ver no site: ' + siteBase + '/produtos.html#produto-' + encodeURIComponent(p.id));
  return 'https://wa.me/' + WHATSAPP + '?text=' + encodeURIComponent(linhas.join('\n'));
}

function descobrirSiteBase(req) {
  if (process.env.SITE_URL) return String(process.env.SITE_URL).replace(/\/+$/, '');
  const bruto = primeiroValor(req.headers['x-forwarded-host']) || primeiroValor(req.headers.host);
  const host = String(bruto).split(',')[0].trim();
  return /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host) ? 'https://' + host : '';
}

function destinoCategoria(cat) {
  return 'cat-' + String(cat || 'outros').replace(/[^a-zA-Z0-9_-]/g, '_');
}

function agruparPorCategoria(produtos) {
  const mapa = {};
  (produtos || []).forEach(function (p) {
    const c = (p && p.categoria) ? String(p.categoria) : 'outros';
    (mapa[c] = mapa[c] || []).push(p);
  });
  const conhecidas = Object.keys(CATEGORIA_LABELS).filter(function (c) { return mapa[c]; });
  const outras = Object.keys(mapa).filter(function (c) { return !CATEGORIA_LABELS[c]; }).sort();
  return conhecidas.concat(outras).map(function (c) {
    const lista = mapa[c].slice().sort(function (a, b) {
      return String((a && a.nome) || '').localeCompare(String((b && b.nome) || ''), 'pt-BR');
    });
    let menor = Infinity;
    lista.forEach(function (p) {
      const v = Number(p && p.preco);
      if (Number.isFinite(v) && v < menor) menor = v;
    });
    return { categoria: c, rotulo: rotuloCategoria(c), produtos: lista, menorPreco: menor === Infinity ? null : menor };
  });
}

// Catálogo de Peças Exclusivas: uma única coleção, com as peças ordenadas por categoria e nome.
function agruparExclusivas(produtos) {
  const porCategoria = agruparPorCategoria(produtos);
  const todas = [];
  let menor = Infinity;
  porCategoria.forEach(function (g) {
    g.produtos.forEach(function (p) { todas.push(p); });
    if (g.menorPreco != null && g.menorPreco < menor) menor = g.menorPreco;
  });
  if (!todas.length) return [];
  return [{ categoria: 'exclusivas', rotulo: 'Peças Exclusivas', produtos: todas, menorPreco: menor === Infinity ? null : menor }];
}

function fotosDoProduto(p) {
  const raw = [p.imagem_url, p.imagem_url_2, p.imagem_url_3]
    .map(function (u) { return String(u || '').trim(); })
    .filter(Boolean);
  if (!raw.length) return [];
  const principal = raw[0];
  // Garante sempre 3 slots repetindo a foto principal quando faltar foto secundária
  return [
    principal,
    raw[1] || principal,
    raw[2] || principal
  ];
}

/* ------------------------------------------------------------------ */
/* Helpers de desenho                                                  */
/* ------------------------------------------------------------------ */
function seguro(fn) {
  try { fn(); } catch (e) { /* ignora */ }
}

function rotulo(doc, F, texto, x, y, o) {
  o = o || {};
  const px = num(x, 0);
  const py = num(y, 0);
  const tam = Math.max(1, num(o.tam, 9));
  const esp = num(o.esp == null ? 3 : o.esp, 0);
  doc.font(o.fonte || F.sansMedium).fontSize(tam).fillColor(o.cor || CORES.inkSoft);
  const opts = { characterSpacing: esp };
  if (o.w) {
    opts.width = Math.max(1, num(o.w, 100));
    opts.align = o.align || 'left';
  } else {
    opts.lineBreak = false;
  }
  seguro(function () {
    doc.text(String(texto == null ? '' : texto).toUpperCase(), px, py, opts);
  });
}

function degrade(doc, x1, y1, x2, y2, paradas) {
  const g = doc.linearGradient(num(x1, 0), num(y1, 0), num(x2, 0), num(y2, 0));
  paradas.forEach(function (p) {
    g.stop(num(p[0], 0), p[1], p[2] == null ? 1 : num(p[2], 1));
  });
  return g;
}

function sombraDeTexto(doc, y, altura, deCima) {
  const py = num(y, 0);
  const ph = Math.max(1, num(altura, 40));
  const g = deCima
    ? degrade(doc, 0, py, 0, py + ph, [[0, '#000000', 0.45], [1, '#000000', 0]])
    : degrade(doc, 0, py, 0, py + ph, [[0, '#000000', 0], [1, '#000000', 0.68]]);
  seguro(function () {
    doc.rect(0, py, W, ph).fill(g);
  });
}

function marcadorSemFoto(doc, x, y, w, h) {
  const px = num(x, 0);
  const py = num(y, 0);
  const pw = Math.max(4, num(w, 40));
  const ph = Math.max(4, num(h, 40));
  doc.rect(px, py, pw, ph).fill(CORES.creamDeep);
  const lado = Math.min(pw, ph);
  seguro(function () {
    doc.save();
    doc.ellipse(px + pw / 2, py + ph / 2, Math.max(1, lado * 0.17), Math.max(1, lado * 0.27)).lineWidth(2).stroke(CORES.gold);
    doc.restore();
  });
}

function colocarFoto(doc, buf, x, y, w, h, cobrir) {
  const px = num(x, 0);
  const py = num(y, 0);
  const pw = Math.max(1, num(w, 40));
  const ph = Math.max(1, num(h, 40));
  if (buf) {
    try {
      if (cobrir) doc.image(buf, px, py, { cover: [pw, ph], align: 'center', valign: 'center' });
      else doc.image(buf, px, py, { width: pw, height: ph });
      return true;
    } catch (e) { /* corrompida: marcador */ }
  }
  marcadorSemFoto(doc, px, py, pw, ph);
  return false;
}

function moldura(doc, buf, m) {
  const mx = num(m.x, 0);
  const my = num(m.y, 0);
  const mw = Math.max(10, num(m.w, 80));
  const mh = Math.max(10, num(m.h, 80));
  const mb = Math.max(1, num(m.borda, 6));
  seguro(function () {
    doc.save();
    doc.fillOpacity(0.2).rect(mx + 3, my + 5, mw, mh).fill('#000000');
    doc.restore();
  });
  doc.rect(mx, my, mw, mh).fill('#ffffff');
  colocarFoto(doc, buf, mx + mb, my + mb, Math.max(1, mw - mb * 2), Math.max(1, mh - mb * 2), true);
}

function amostras(doc, F, cores) {
  const n = (cores || []).length;
  if (!n) return;
  cores.forEach(function (c, i) {
    const cx = num(AMOSTRAS.ultimoX - (n - 1 - i) * AMOSTRAS.passo, AMOSTRAS.ultimoX);
    const cy = num(AMOSTRAS.centroY, 786);
    const r = Math.max(4, num(AMOSTRAS.raio, 19));

    doc.font(F.sansBoldItalic).fontSize(8.5).fillColor(CORES.ink);
    doc.text(c.rotulo, cx - 40, cy - r - 17, { width: 80, align: 'center', lineBreak: false });

    const tons = PALETA[c.paleta] || PALETA.dourado;
    const paradas = tons.map(function (t, k) {
      return [tons.length === 1 ? 0 : k / (tons.length - 1), t];
    });
    seguro(function () {
      doc.circle(cx, cy, r).fill(degrade(doc, cx - r, cy - r, cx + r, cy + r, paradas));
      doc.circle(cx, cy, r).lineWidth(0.6).stroke('#d6cdb6');
    });
  });
}

function fichaTecnica(doc, F, linhas, x, y, w, yMax) {
  let py = num(y, 0);
  const px = num(x, 16);
  const pw = Math.max(20, num(w, 200));
  const limiteY = num(yMax, 756);

  for (let i = 0; i < (linhas || []).length; i++) {
    const l = linhas[i];
    doc.font(F.sansBoldItalic).fontSize(9.5).fillColor(CORES.ink);
    const rot = l.rotulo + ':';
    const lw = num(doc.widthOfString(rot), 40);
    doc.text(rot, px, py, { lineBreak: false });

    doc.font(F.sans).fontSize(9.5).fillColor(CORES.ink);
    const vx = num(px + lw + 4, px + 44);
    const vw = Math.max(10, pw - lw - 4);
    const lh = Math.max(4, num(doc.currentLineHeight(), 12));
    const h = Math.max(lh, Math.min(num(doc.heightOfString(l.valor, { width: vw }), lh), lh * 3));
    if (py + h > limiteY) break;
    doc.text(l.valor, vx, py, { width: vw, height: h, ellipsis: true });
    py = num(py + h + 3.5, py);
  }
  return py;
}

/* ------------------------------------------------------------------ */
/* Páginas                                                             */
/* ------------------------------------------------------------------ */
function paginaFotoCheia(doc, F, buf, logo, opcoes) {
  doc.addPage({ size: [W, H], margin: 0 });
  if (opcoes.destino) seguro(function () { doc.addNamedDestination(opcoes.destino); });

  const temFoto = !!buf;
  if (temFoto) {
    colocarFoto(doc, buf, 0, 0, W, H);
    sombraDeTexto(doc, H * 0.42, H * 0.58, false);
    sombraDeTexto(doc, 0, 90, true);
  } else {
    doc.rect(0, 0, W, H).fill(logo && logo.fundo ? logo.fundo : CORES.creamHeader);
    if (logo && logo.buffer) seguro(function () { doc.image(logo.buffer, 0, 0, { width: W, height: W }); });
  }
  const corTexto = temFoto ? '#ffffff' : CORES.ink;

  doc.font(F.serif).fontSize(14).fillColor(corTexto);
  doc.text('Golden Mix', 0, 26, { width: W - 24, align: 'right', lineBreak: false });

  if (opcoes.tipo === 'capa') {
    doc.font(F.serifLight).fontSize(104).fillColor(corTexto);
    doc.text('Golden Mix', 30, H - 330, { lineBreak: false });
    rotulo(doc, F, 'Semijoias', 36, H - 205, { tam: 30, esp: 10, cor: corTexto, fonte: F.sansLight });
    seguro(function () { doc.moveTo(36, H - 150).lineTo(96, H - 150).lineWidth(1).stroke(corTexto); });
    doc.font(F.sansLight).fontSize(11).fillColor(corTexto);
    doc.text(opcoes.legenda, 36, H - 130, { width: W - 72, lineBreak: false });
    doc.text('Toque na foto de uma peça para pedir pelo WhatsApp.', 36, H - 112, { width: W - 72, lineBreak: false });
  } else {
    rotulo(doc, F, opcoes.sobretitulo || 'Coleção', 36, H - 270, { tam: 11, esp: 7, cor: corTexto, fonte: F.sansLight });
    // Títulos longos (ex.: "Peças Exclusivas") diminuem para caber na largura da página
    const tamTitulo = Math.max(40, Math.min(96, Math.floor((W - 70) / (String(opcoes.titulo || '').length * 0.46))));
    doc.font(F.serifLight).fontSize(tamTitulo).fillColor(corTexto);
    doc.text(opcoes.titulo, 30, H - 250, { width: W - 60, lineBreak: false });
    seguro(function () { doc.moveTo(36, H - 130).lineTo(96, H - 130).lineWidth(1).stroke(corTexto); });
    doc.font(F.sansLight).fontSize(12).fillColor(corTexto);
    doc.text(opcoes.legenda, 36, H - 112, { width: W - 72, lineBreak: false });
  }
}

function paginaIndice(doc, F, grupos, paginaInicial) {
  doc.addPage({ size: [W, H], margin: 0 });
  seguro(function () { doc.addNamedDestination('indice'); });
  doc.rect(0, 0, W, H).fill(CORES.cream);

  rotulo(doc, F, 'Golden Mix Semijoias', 48, 56, { tam: 9, esp: 6, cor: CORES.goldDeep });
  doc.font(F.serifLight).fontSize(70).fillColor(CORES.ink);
  doc.text('Coleções', 44, 84, { lineBreak: false });
  seguro(function () { doc.moveTo(48, 176).lineTo(108, 176).lineWidth(1).stroke(CORES.goldDeep); });

  const lista = grupos || [];
  const topo = 214;
  const alt = lista.length > 0 ? Math.min(74, Math.max(24, (H - topo - 90) / lista.length)) : 74;

  lista.forEach(function (g, i) {
    const y = num(topo + i * alt, topo);
    seguro(function () { doc.moveTo(48, y).lineTo(W - 48, y).lineWidth(0.6).stroke(CORES.gold); });

    doc.font(F.serifSemi).fontSize(28).fillColor(CORES.ink);
    doc.text(g.rotulo, 48, num(y + 12, y), { lineBreak: false });
    const qtd = (g.produtos || []).length + ' peça' + ((g.produtos || []).length !== 1 ? 's' : '');
    const aPartir = g.menorPreco != null ? '   ·   a partir de ' + formatarPreco(g.menorPreco) : '';
    doc.font(F.sansLight).fontSize(9.5).fillColor(CORES.inkSoft);
    doc.text(qtd + aPartir, 48, num(y + 46, y), { lineBreak: false });

    doc.font(F.sansMedium).fontSize(13).fillColor(CORES.goldDeep);
    doc.text(String(paginaInicial[g.categoria] || ''), 48, num(y + 22, y), { width: W - 96, align: 'right', lineBreak: false });

    seguro(function () { doc.goTo(48, y, W - 96, alt, destinoCategoria(g.categoria)); });
  });

  if (lista.length > 0) {
    const baseY = num(topo + lista.length * alt, topo);
    seguro(function () { doc.moveTo(48, baseY).lineTo(W - 48, baseY).lineWidth(0.6).stroke(CORES.gold); });
  }

  rotulo(doc, F, 'goldenmixsemijoias  ·  Manaus/AM', 0, H - 56, { w: W, align: 'center', esp: 4, tam: 8, cor: CORES.inkSoft, fonte: F.sans });
}

// Selo "Exclusiva" (pílula escura com borda dourada e letras em itálico), no canto da foto principal.
function seloExclusiva(doc, F, x, y) {
  seguro(function () {
    const w = 88;
    const h = 22;
    doc.save();
    doc.roundedRect(x, y, w, h, h / 2).fill('#241b12');
    doc.roundedRect(x, y, w, h, h / 2).lineWidth(0.8).stroke(CORES.gold);
    doc.restore();
    // pequena gema (losango) dourada
    doc.save();
    doc.polygon([x + 14, y + 7], [x + 18, y + 11], [x + 14, y + 15], [x + 10, y + 11]).fill(CORES.gold);
    doc.restore();
    doc.font(F.serifItalic).fontSize(13).fillColor(CORES.goldLight);
    doc.text('Exclusiva', x + 25, y + 4, { lineBreak: false });
  });
}

function paginaProduto(doc, F, item, grupo, numeroPagina, siteBase) {
  const p = item.produto || {};
  doc.addPage({ size: [W, H], margin: 0 });
  doc.rect(0, 0, W, H).fill(CORES.white);

  // Foto principal em tela cheia (topo)
  colocarFoto(doc, item.main, 0, 0, W, MAIN_H);
  sombraDeTexto(doc, 0, 80, true);
  seguro(function () { doc.link(0, 0, W, MAIN_H, linkWhatsApp(p, item.fotos[0], siteBase)); });

  // No catálogo de exclusivas o grupo é "Peças Exclusivas"; aí mostramos a categoria real de cada peça.
  const rotuloTopo = grupo.categoria === 'exclusivas' ? rotuloCategoria(p.categoria) : grupo.rotulo;
  rotulo(doc, F, rotuloTopo, 20, 24, { tam: 8.5, esp: 4, cor: '#ffffff', fonte: F.sansMedium });
  if (p.exclusivo === true) seloExclusiva(doc, F, 20, 44);
  seguro(function () { doc.goTo(0, 0, 200, 50, 'indice'); });
  seguro(function () {
    doc.font(F.serif).fontSize(14).fillColor('#ffffff');
    doc.text('Golden Mix', 0, 22, { width: W - 20, align: 'right', lineBreak: false });
  });

  // Foto secundária com moldura branca (repete a principal quando faltar foto)
  moldura(doc, item.inset || item.main, MOLDURA);
  seguro(function () {
    doc.link(MOLDURA.x, MOLDURA.y, MOLDURA.w, MOLDURA.h, linkWhatsApp(p, item.fotos[1] || item.fotos[0], siteBase));
  });

  // Terceira moldura (repete a principal quando houver foto principal mas faltar a 3ª foto)
  if (item.mini || item.main) {
    moldura(doc, item.mini || item.main, MINI);
    seguro(function () {
      doc.link(MINI.x, MINI.y, MINI.w, MINI.h, linkWhatsApp(p, item.fotos[2] || item.fotos[0], siteBase));
    });
  }

  // Nome
  let y = 574;
  const nome = String(p.nome || '').toUpperCase();
  seguro(function () {
    doc.font(F.sansBold).fontSize(11.5).fillColor(CORES.ink);
    const lhNome = Math.max(4, num(doc.currentLineHeight(), 14)) + 1.5;
    const hNome = Math.max(lhNome, Math.min(num(doc.heightOfString(nome, { width: COL_TEXTO.w, lineGap: 1.5 }), lhNome), lhNome * 3));
    doc.text(nome, COL_TEXTO.x, y, { width: COL_TEXTO.w, height: hNome, ellipsis: true, lineGap: 1.5 });
    y = num(y + hNome + 9, y + 24);
  });
  if (y === 574) y = 598;

  // Ref
  seguro(function () {
    doc.font(F.sansBoldItalic).fontSize(9.5).fillColor(CORES.ink);
    doc.text('Ref: ' + String(p.id != null ? p.id : '').padStart(4, '0'), COL_TEXTO.x + 2, y, { lineBreak: false });
  });
  y = num(y + 22, y);

  // Ficha técnica e cores
  const ficha = item.ficha || { linhas: [], cores: [] };
  seguro(function () {
    fichaTecnica(doc, F, ficha.linhas, COL_TEXTO.x, y, COL_TEXTO.w, 756);
  });
  seguro(function () {
    amostras(doc, F, ficha.cores);
  });

  // Valor
  seguro(function () {
    doc.font(F.sansBoldItalic).fontSize(10).fillColor(CORES.ink);
    doc.text('Valor:', COL_TEXTO.x + 4, 772, { lineBreak: false });
    const lw = num(doc.widthOfString('Valor:'), 30);
    doc.font(F.sansBold).fontSize(14).fillColor(CORES.goldDeep);
    doc.text(formatarPreco(p.preco), COL_TEXTO.x + 4 + lw + 6, 769, { lineBreak: false });
  });

  // Chamada para o WhatsApp (sem underline: true no PDFKit para evitar NaN no lineTo)
  seguro(function () {
    doc.font(F.sansMedium).fontSize(8.5).fillColor(CORES.goldDeep);
    doc.text('PEDIR PELO WHATSAPP  ›', COL_TEXTO.x + 4, 798, { lineBreak: false, characterSpacing: 1.5 });
    doc.moveTo(COL_TEXTO.x + 4, 809).lineTo(COL_TEXTO.x + 132, 809).lineWidth(0.7).stroke(CORES.goldDeep);
  });
  seguro(function () { doc.link(COL_TEXTO.x, 568, COL_TEXTO.w + 4, 250, linkWhatsApp(p, item.fotos[0], siteBase)); });

  // Número da página
  seguro(function () {
    doc.font(F.sans).fontSize(7.5).fillColor('#9a8f78');
    doc.text(String(numeroPagina || ''), 0, 824, { width: W, align: 'center', lineBreak: false });
  });
}

function paginaEncerramento(doc, F, logo) {
  doc.addPage({ size: [W, H], margin: 0 });
  const fundo = logo && logo.fundo ? logo.fundo : CORES.creamHeader;
  doc.rect(0, 0, W, H).fill(fundo);
  if (logo && logo.buffer) seguro(function () { doc.image(logo.buffer, 0, 0, { width: W, height: W }); });

  doc.font(F.serifLight).fontSize(54).fillColor(CORES.ink);
  doc.text('Fale com a gente', 0, 640, { width: W, align: 'center' });
  seguro(function () { doc.moveTo(W / 2 - 40, 712).lineTo(W / 2 + 40, 712).lineWidth(1).stroke(CORES.goldDeep); });
  doc.font(F.sansLight).fontSize(11).fillColor(CORES.inkSoft);
  doc.text('Chame no WhatsApp para tirar dúvidas, ver mais fotos e fechar o seu pedido.', 60, 730, { width: W - 120, align: 'center' });

  doc.rect(W / 2 - 120, 770, 240, 42).fill(CORES.goldDeep);
  rotulo(doc, F, 'wa.me/' + WHATSAPP, W / 2 - 120, 785, { w: 240, align: 'center', tam: 10, esp: 3, cor: CORES.white });
  seguro(function () { doc.link(W / 2 - 120, 770, 240, 42, 'https://wa.me/' + WHATSAPP); });
}

/* ------------------------------------------------------------------ */
/* Handler                                                             */
/* ------------------------------------------------------------------ */
module.exports = async function handler(req, res) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Método não permitido.' });
  }

  if (aplicarRateLimit(req, res, { chave: 'catalogo', maxTentativas: 10, janelaMs: 60 * 1000 })) {
    return;
  }

  try {
    const categoria = primeiroValor(req.query.categoria).trim().toLowerCase().slice(0, 50);
    const forcarDownload = primeiroValor(req.query.download) === '1';

    const produtos = await buscarProdutos(categoria);
    const soExclusivas = categoria === 'exclusivas';
    const filtrado = categoria && categoria !== 'todos';
    const tituloCategoria = filtrado ? rotuloCategoria(categoria) : 'Todas as coleções';
    const nomeArquivo = 'catalogo-golden-mix-lookbook' + (filtrado ? '-' + categoria.replace(/[^a-z0-9_-]/g, '') : '') + '.pdf';

    const grupos = soExclusivas ? agruparExclusivas(produtos) : agruparPorCategoria(produtos);
    const siteBase = descobrirSiteBase(req);

    const comFoto = function (lista, idx) {
      for (let k = 0; k < lista.length; k++) {
        const p = lista[(idx + k) % lista.length];
        const fotos = fotosDoProduto(p);
        if (fotos.length) return fotos[0];
      }
      return null;
    };
    const urlCapa = produtos.length
      ? comFoto(produtos.slice().sort(function (a, b) { return num(a.id, 0) - num(b.id, 0); }), Math.floor(produtos.length / 2))
      : null;
    const urlDivisoria = {};
    grupos.forEach(function (g) {
      urlDivisoria[g.categoria] = comFoto(g.produtos, Math.floor(g.produtos.length / 3));
    });

    const tarefas = new Map();
    const precisar = function (url, chave) {
      if (!url) return;
      if (!tarefas.has(url)) tarefas.set(url, new Set());
      tarefas.get(url).add(chave);
    };
    precisar(urlCapa, 'full');
    grupos.forEach(function (g) { precisar(urlDivisoria[g.categoria], 'full'); });

    const itensPorGrupo = grupos.map(function (g) {
      return g.produtos.map(function (p) {
        const fotos = fotosDoProduto(p);
        const principal = fotos[0] || '';
        const segunda = fotos[1] || principal;
        const terceira = fotos[2] || principal;

        precisar(principal, 'main');
        if (segunda === principal) precisar(principal, 'main');
        else precisar(segunda, 'inset');

        if (terceira === principal) precisar(principal, 'main');
        else if (terceira === segunda) precisar(segunda, 'inset');
        else precisar(terceira, 'mini');

        return {
          produto: p,
          fotos: fotos.length ? [principal, segunda, terceira] : [],
          ficha: extrairFicha(p)
        };
      });
    });

    const [resultados, logo] = await Promise.all([
      (tarefas.size && sharp) ? baixarTudo(tarefas) : Promise.resolve(new Map()),
      carregarLogo()
    ]);

    const buscar = function (url, chave) {
      const r = url ? resultados.get(url) : null;
      return (r && r[chave]) || null;
    };

    let semFoto = 0;
    itensPorGrupo.forEach(function (itens) {
      itens.forEach(function (it) {
        const principalBuf = buscar(it.fotos[0], 'main');
        it.main = principalBuf;
        it.inset = buscar(it.fotos[1], 'inset') || principalBuf;
        it.mini = buscar(it.fotos[2], 'mini') || principalBuf;
        if (!it.main) semFoto++;
      });
    });
    if (semFoto) console.warn('Catálogo lookbook: ' + semFoto + ' peça(s) sem foto principal (falha ou limite de tempo).');

    const paginaInicial = {};
    let proxima = 3;
    grupos.forEach(function (g) {
      paginaInicial[g.categoria] = proxima;
      proxima += 1 + g.produtos.length;
    });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', (forcarDownload ? 'attachment' : 'inline') + '; filename="' + nomeArquivo + '"');
    res.setHeader('Cache-Control', 'no-store');
    res.statusCode = 200;

    const doc = new PDFDocument({
      size: [W, H], margin: 0, bufferPages: true, autoFirstPage: false,
      info: { Title: 'Catálogo Golden Mix Semijoias', Author: 'Golden Mix Semijoias' }
    });

    const chunks = [];
    const pdfPronto = new Promise(function (resolve, reject) {
      doc.on('data', function (chunk) { chunks.push(chunk); });
      doc.on('end', function () { resolve(Buffer.concat(chunks)); });
      doc.on('error', reject);
    });

    const F = registrarFontes(doc);

    const dataHoje = new Date().toLocaleDateString('pt-BR', { timeZone: 'America/Manaus' });
    const legendaCapa = 'Catálogo  ·  ' + tituloCategoria + '  ·  ' + produtos.length + ' peça' + (produtos.length !== 1 ? 's' : '') + '  ·  Atualizado em ' + dataHoje;

    paginaFotoCheia(doc, F, buscar(urlCapa, 'full'), logo, { tipo: 'capa', legenda: legendaCapa });

    if (!produtos.length) {
      doc.addPage({ size: [W, H], margin: 0 });
      doc.rect(0, 0, W, H).fill(CORES.cream);
      doc.font(F.serifLight).fontSize(54).fillColor(CORES.ink);
      doc.text('Em breve', 0, 340, { width: W, align: 'center' });
      doc.font(F.sansLight).fontSize(12).fillColor(CORES.inkSoft);
      doc.text(soExclusivas ? 'Nenhuma peça exclusiva cadastrada no momento.' : 'Nenhuma peça cadastrada nesta categoria no momento.', 0, 410, { width: W, align: 'center' });
      doc.end();
      const bufferVazio = await pdfPronto;
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', (forcarDownload ? 'attachment' : 'inline') + '; filename="' + nomeArquivo + '"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', bufferVazio.length);
      return res.status(200).send(bufferVazio);
    }

    paginaIndice(doc, F, grupos, paginaInicial);

    grupos.forEach(function (g, gi) {
      const aPartir = g.menorPreco != null ? '  ·  a partir de ' + formatarPreco(g.menorPreco) : '';
      paginaFotoCheia(doc, F, buscar(urlDivisoria[g.categoria], 'full'), logo, {
        tipo: 'divisoria',
        sobretitulo: soExclusivas ? 'Edição Golden Mix' : 'Coleção',
        titulo: g.rotulo,
        destino: destinoCategoria(g.categoria),
        legenda: g.produtos.length + ' peça' + (g.produtos.length !== 1 ? 's' : '') + aPartir
      });
      itensPorGrupo[gi].forEach(function (it, k) {
        paginaProduto(doc, F, it, g, paginaInicial[g.categoria] + 1 + k, siteBase);
      });
    });

    paginaEncerramento(doc, F, logo);
    doc.end();

    const pdfBuffer = await pdfPronto;
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', (forcarDownload ? 'attachment' : 'inline') + '; filename="' + nomeArquivo + '"');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Length', pdfBuffer.length);
    return res.status(200).send(pdfBuffer);

  } catch (err) {
    console.error('Erro em /api/catalogo-lookbook:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: 'Erro ao gerar o catálogo. Tente novamente em instantes.' });
    } else {
      res.end();
    }
  }
};

module.exports.extrairFicha = extrairFicha;