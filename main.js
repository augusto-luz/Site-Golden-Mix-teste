/* Golden Mix Semijoias — interações do site */

/* ---- Segurança: escapa texto antes de inserir via innerHTML e valida links de imagem ----
   Nome/categoria de produto vêm do banco (cadastrados no admin). Mesmo sendo uma área
   protegida por senha, escapamos tudo aqui para que um eventual dado malicioso nunca
   vire HTML/JS executável para quem visita o site. */
function escapeHtml(valor) {
  return String(valor == null ? '' : valor)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
function sanitizeImgUrl(url) {
  if (!url) return ''; // sem imagem cadastrada (null/vazio): não vira ".../null"
  try {
    var u = new URL(url, location.href);
    if (u.protocol === 'http:' || u.protocol === 'https:') return u.href;
  } catch (e) { /* URL inválida */ }
  return ''; // link inválido/perigoso (ex: javascript:) — não renderiza
}

var WHATSAPP_NUMBER = '5592984602401'; // Número da loja, formato 55 + DDD + número

document.addEventListener('DOMContentLoaded', function () {

  /* ---- Ano automático no rodapé ---- */
  document.querySelectorAll('[data-year]').forEach(function (el) {
    el.textContent = new Date().getFullYear();
  });

  /* ---- Menu mobile ---- */
  var burger = document.querySelector('.burger');
  if (burger) {
    burger.addEventListener('click', function () {
      document.body.classList.toggle('nav-open');
    });
    document.querySelectorAll('.mobile-nav a').forEach(function (a) {
      a.addEventListener('click', function () { document.body.classList.remove('nav-open'); });
    });
  }

  /* ---- Reveal on scroll (com rede de segurança: nunca deixa conteúdo escondido) ---- */
  function ativarReveal() {
    var revealEls = document.querySelectorAll('.reveal:not(.is-visible)');
    if ('IntersectionObserver' in window && revealEls.length) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            io.unobserve(entry.target);
          }
        });
      }, { threshold: 0.01, rootMargin: '0px 0px -5% 0px' });
      revealEls.forEach(function (el) { io.observe(el); });
      // Rede de segurança: garante visibilidade mesmo se o observer falhar/perder o elemento
      setTimeout(function () {
        revealEls.forEach(function (el) { el.classList.add('is-visible'); });
      }, 1800);
    } else {
      revealEls.forEach(function (el) { el.classList.add('is-visible'); });
    }
  }
  ativarReveal();

  /* ---- FAQ accordion ---- */
  document.querySelectorAll('.faq-item').forEach(function (item) {
    var q = item.querySelector('.faq-q');
    var a = item.querySelector('.faq-a');
    if (!q || !a) return;
    q.addEventListener('click', function () {
      var isOpen = item.classList.contains('open');
      document.querySelectorAll('.faq-item.open').forEach(function (other) {
        other.classList.remove('open');
        other.querySelector('.faq-a').style.maxHeight = null;
      });
      if (!isOpen) {
        item.classList.add('open');
        a.style.maxHeight = a.scrollHeight + 'px';
      }
    });
  });

  /* ---- Filtro de categorias na vitrine de produtos ----
     Reconsultamos os cards toda vez que o filtro é ativado, para funcionar
     tanto com as peças estáticas quanto com as carregadas do banco depois. */
  var chips = document.querySelectorAll('.chip[data-filter]');
  function atualizarLinkCatalogo(filter) {
    var btnCatalogo = document.getElementById('btn-catalogo-pdf');
    if (!btnCatalogo) return;
    var url = '/api/catalogo?download=1';
    // Inclusive "exclusivas": o catálogo em PDF tem versão só com as Peças Exclusivas.
    if (filter && filter !== 'todos') url += '&categoria=' + encodeURIComponent(filter);
    btnCatalogo.setAttribute('href', url);
  }
  function ativarFiltroCategorias() {
    if (!chips.length) return;
    chips.forEach(function (chip) {
      chip.onclick = function () {
        chips.forEach(function (c) { c.classList.remove('active'); });
        chip.classList.add('active');
        var filter = chip.getAttribute('data-filter');
        document.querySelectorAll('[data-category]').forEach(function (card) {
          // "exclusivas" filtra pela marcação da peça; as demais opções, pela categoria.
          var show = filter === 'todos' ||
            (filter === 'exclusivas'
              ? card.getAttribute('data-exclusivo') === '1'
              : card.getAttribute('data-category') === filter);
          card.style.display = show ? '' : 'none';
        });
        atualizarLinkCatalogo(filter);
      };
    });
  }
  ativarFiltroCategorias();

  /* ---- Botões "Comprar no WhatsApp" dos produtos ----
     Quando o botão pertence a um card de produto identificável (com id), a
     mensagem inclui também o link direto da peça, para o vendedor abrir e
     ver foto/preço com mais agilidade. */
  function configurarLinkDoCard(card) {
    if (!card.id) return;
    var btn = card.querySelector('[data-whatsapp-product]');
    if (btn && !btn.hasAttribute('data-whatsapp-link')) {
      btn.setAttribute('data-whatsapp-link', location.origin + location.pathname + '#' + card.id);
    }
  }
  document.querySelectorAll('.product-card[id]').forEach(configurarLinkDoCard);

  function ativarBotoesWhatsApp() {
    document.querySelectorAll('[data-whatsapp-product]').forEach(function (btn) {
      if (btn.dataset.wppBound) return; // evita ligar o mesmo botão duas vezes
      btn.dataset.wppBound = '1';
      btn.addEventListener('click', function (e) {
        e.preventDefault();
        var product = btn.getAttribute('data-whatsapp-product');
        var link = btn.getAttribute('data-whatsapp-link');
        var msg = 'Olá! Vi no site da Golden Mix Semijoias e gostaria de saber mais sobre: ' + product;
        if (link) msg += '\nLink da peça: ' + link;
        window.open('https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(msg), '_blank');
      });
    });
  }
  ativarBotoesWhatsApp();

  /* ---- Ao abrir a página com #produto-x ou #favorito-x na URL (vindo do link
     enviado no WhatsApp), rola até o card e destaca com um brilho temporário. */
  function destacarProdutoDaURL() {
    if (!location.hash) return;
    var alvo = document.getElementById(location.hash.slice(1));
    if (!alvo || !alvo.classList.contains('product-card')) return;
    setTimeout(function () {
      alvo.scrollIntoView({ behavior: 'smooth', block: 'center' });
      alvo.classList.add('produto-destacado');
      setTimeout(function () { alvo.classList.remove('produto-destacado'); }, 2600);
    }, 350);
  }
  destacarProdutoDaURL();

  /* ---- Formulário de contato -> abre WhatsApp com a mensagem preenchida ---- */
  var contactForm = document.getElementById('contact-form');
  if (contactForm) {
    contactForm.addEventListener('submit', function (e) {
      e.preventDefault();
      var name = contactForm.querySelector('#name').value.trim();
      var phone = contactForm.querySelector('#phone').value.trim();
      var subject = contactForm.querySelector('#subject').value;
      var message = contactForm.querySelector('#message').value.trim();

      var text = 'Olá, meu nome é ' + name + '.\n' +
                 'Assunto: ' + subject + '\n' +
                 'Mensagem: ' + message + '\n' +
                 (phone ? ('Meu contato: ' + phone) : '');

      window.open('https://wa.me/' + WHATSAPP_NUMBER + '?text=' + encodeURIComponent(text), '_blank');
    });
  }

  /* ---- Banners de imagem editáveis (hero, promo, sobre, favoritos) ----
     Roda em qualquer página que tenha elementos [data-banner-slot]. Se não houver
     imagem cadastrada para o slot, mantém o ícone/design padrão como está. */
  var CATEGORIA_LABELS = {
    aneis: 'Anéis', colares: 'Colares', brincos: 'Brincos',
    pulseiras: 'Pulseiras', conjuntos: 'Conjuntos', pingentes: 'Pingentes',
    broches: 'Broches'
  };

  async function carregarBanners() {
    var alvos = document.querySelectorAll('[data-banner-slot]');
    if (!alvos.length) return;

    try {
      var response = await fetch('/api/banners');
      if (!response.ok) throw new Error('Falha ao buscar banners (' + response.status + ')');
      var banners = await response.json();

      var mapa = {};
      banners.forEach(function (b) { mapa[b.slot] = b; });

      alvos.forEach(function (el) {
        var slot = el.getAttribute('data-banner-slot');
        var banner = mapa[slot];
        if (!banner) return;

        // Imagem (se houver) — substitui só o ícone SVG padrão, preservando outros
        // elementos que possam existir dentro do slot (ex.: a badge "Destaque").
        if (banner.imagem_url) {
          var img = document.createElement('img');
          img.src = banner.imagem_url;
          img.alt = el.getAttribute('data-banner-alt') || '';
          img.loading = 'lazy';

          var svgAntigo = el.querySelector('svg');
          if (svgAntigo) svgAntigo.remove();
          el.insertBefore(img, el.firstChild);
          el.classList.add('has-banner-img');
        }

        // Título, categoria e preço (só existem para os cards de "favoritos")
        if (banner.hasProductFields) {
          var card = el.closest('.product-card');
          if (!card) return;

          if (banner.titulo) {
            var tituloEl = card.querySelector('h4');
            if (tituloEl) tituloEl.textContent = banner.titulo;
            var whatsBtn = card.querySelector('[data-whatsapp-product]');
            if (whatsBtn) whatsBtn.setAttribute('data-whatsapp-product', banner.titulo);
            el.setAttribute('data-banner-alt', banner.titulo);
          }
          if (banner.categoria) {
            var catEl = card.querySelector('.cat-label');
            if (catEl) catEl.textContent = CATEGORIA_LABELS[banner.categoria] || banner.categoria;
          }
          if (banner.preco !== null && banner.preco !== undefined) {
            var amountEl = card.querySelector('.product-price .amount');
            if (amountEl) amountEl.textContent = 'R$ ' + parseFloat(banner.preco).toFixed(2).replace('.', ',');
          }
        }
      });
    } catch (error) {
      console.error('Erro ao carregar banners:', error);
      // Em caso de erro, mantém ícones e textos padrão já presentes no HTML.
    }
  }
  carregarBanners();

  /* ---- Carregamento automático da vitrine a partir do banco (Neon/Postgres) ----
     Só roda na página de produtos (produtos.html), que marca o grid com
     data-products-source="db". A home (index.html) mantém sua vitrine estática
     com peças em destaque escolhidas manualmente — isso é intencional. */
  /* ---- Montagem de um card de produto vindo do banco ----
     Usada na página de produtos e na faixa "Peças Exclusivas" da home. Usa exatamente
     as mesmas classes do card estático (.product-card, .product-art, .cat-label,
     .product-price) para manter o layout idêntico. Todo texto passa por escapeHtml
     e as fotos por sanitizeImgUrl. */
  var SELO_EXCLUSIVO_HTML =
    '<span class="selo-exclusivo" aria-label="Peça exclusiva">' +
      '<span class="selo-gema" aria-hidden="true"></span>' +
      '<span class="selo-texto">Exclusiva</span>' +
    '</span>';

  function montarCardProduto(p, baseLink) {
    var exclusivo = p.exclusivo === true;
    var itemCard = document.createElement('div');
    itemCard.className = 'product-card reveal is-visible' + (exclusivo ? ' produto-exclusivo' : '');
    itemCard.id = 'produto-' + p.id;
    itemCard.setAttribute('data-category', p.categoria);
    if (exclusivo) itemCard.setAttribute('data-exclusivo', '1');

    var fotos = [p.imagem_url, p.imagem_url_2, p.imagem_url_3].filter(Boolean).map(sanitizeImgUrl).filter(Boolean);
    var nomeSeguro = escapeHtml(p.nome);
    var nomeWhats = escapeHtml(p.nome + (exclusivo ? ' (Peça Exclusiva)' : ''));
    var categoriaSegura = escapeHtml(CATEGORIA_LABELS[p.categoria] || p.categoria);

    var pontosHtml = '';
    if (fotos.length > 1) {
      pontosHtml = '<div class="product-thumbs">' +
        fotos.map(function (url, i) {
          return '<button type="button" class="' + (i === 0 ? 'active' : '') + '" data-img="' + escapeHtml(url) + '" aria-label="Ver foto ' + (i + 1) + '"></button>';
        }).join('') +
        '</div>';
    }

    var linkProduto = baseLink + '#produto-' + encodeURIComponent(p.id);

    itemCard.innerHTML =
      '<div class="product-art">' + (exclusivo ? SELO_EXCLUSIVO_HTML : '') + '<img src="' + escapeHtml(fotos[0] || '') + '" alt="' + nomeSeguro + '" loading="lazy"></div>' +
      pontosHtml +
      '<p class="cat-label">' + categoriaSegura + '</p>' +
      '<h4>' + nomeSeguro + '</h4>' +
      '<p class="product-price">' +
        '<span class="from">A partir de</span>' +
        '<span class="amount">R$ ' + escapeHtml(parseFloat(p.preco).toFixed(2).replace('.', ',')) + '</span>' +
      '</p>' +
      '<button class="btn btn-outline btn-sm" data-whatsapp-product="' + nomeWhats + '" data-whatsapp-link="' + escapeHtml(linkProduto) + '">Comprar no WhatsApp</button>';

    // Troca a foto principal ao clicar nos pontinhos, sem alterar a moldura do card
    var imgPrincipal = itemCard.querySelector('.product-art img');
    itemCard.querySelectorAll('.product-thumbs button').forEach(function (dot) {
      dot.addEventListener('click', function () {
        imgPrincipal.src = dot.getAttribute('data-img');
        itemCard.querySelectorAll('.product-thumbs button').forEach(function (d) { d.classList.remove('active'); });
        dot.classList.add('active');
      });
    });

    return itemCard;
  }

  async function carregarVitrineBanco() {
    var containerGrid = document.querySelector('[data-products-source="db"]');
    if (!containerGrid) return;

    try {
      var response = await fetch('/api/produtos');
      if (!response.ok) throw new Error('Falha ao buscar produtos (' + response.status + ')');
      var produtos = await response.json();

      if (produtos && produtos.length > 0) {
        containerGrid.innerHTML = ''; // Limpa as peças estáticas de exemplo

        produtos.forEach(function (p) {
          containerGrid.appendChild(montarCardProduto(p, location.origin + location.pathname));
        });

        // Peças Exclusivas: filtro e banner só aparecem se houver ao menos uma peça marcada
        var temExclusivas = produtos.some(function (p) { return p.exclusivo === true; });
        var chipEx = document.querySelector('.chip[data-filter="exclusivas"]');
        var bannerEx = document.getElementById('exclusivas');
        if (chipEx) chipEx.hidden = !temExclusivas;
        if (bannerEx) bannerEx.hidden = !temExclusivas;

        // Reativa comportamentos para os elementos recém-criados
        ativarBotoesWhatsApp();
        ativarFiltroCategorias();
        ativarReveal();
        destacarProdutoDaURL();

        if (temExclusivas && chipEx) {
          // Botão do banner: liga o filtro e leva até a lista
          document.querySelectorAll('[data-ir-exclusivas]').forEach(function (btn) {
            btn.onclick = function () {
              chipEx.click();
              var barra = document.querySelector('.products-toolbar');
              if (barra) barra.scrollIntoView({ behavior: 'smooth', block: 'start' });
            };
          });
          // Chegou por produtos.html#exclusivas (ex.: link da home): já mostra só as exclusivas
          if (location.hash === '#exclusivas') {
            chipEx.click();
            setTimeout(function () {
              if (bannerEx) bannerEx.scrollIntoView({ behavior: 'smooth', block: 'start' });
            }, 350);
          }
        }
      }
    } catch (error) {
      console.error('Erro ao carregar produtos do banco:', error);
      // Em caso de erro, mantém as peças estáticas de exemplo já presentes no HTML.
    }
  }

  carregarVitrineBanco();

  /* ---- Faixa "Peças Exclusivas" da home ----
     Fica oculta; só aparece se houver peças marcadas como exclusivas no painel admin. */
  async function carregarExclusivasHome() {
    var secao = document.getElementById('exclusivas-home');
    var grade = document.getElementById('exclusivas-home-grid');
    if (!secao || !grade) return;

    try {
      var response = await fetch('/api/produtos?exclusivo=1');
      if (!response.ok) throw new Error('Falha ao buscar exclusivas (' + response.status + ')');
      var lista = await response.json();
      if (!lista || !lista.length) return;

      grade.innerHTML = '';
      lista.slice(0, 4).forEach(function (p) {
        grade.appendChild(montarCardProduto(p, location.origin + '/produtos.html'));
      });
      secao.hidden = false;
      ativarBotoesWhatsApp();
    } catch (error) {
      console.error('Erro ao carregar peças exclusivas:', error);
    }
  }

  carregarExclusivasHome();

});
