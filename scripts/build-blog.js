#!/usr/bin/env node
'use strict';
// Builds the static blog for the website (GitHub Pages serves docs/).
//
//   blog/posts/*.md      → docs/blog/<slug>/index.html
//                        → docs/blog/index.html   (post list)
//                        → docs/sitemap.xml       (home + blog + posts)
//                        → docs/ads.txt           (only if adsensePublisherId is set)
//
// Zero dependencies: front-matter + a small Markdown subset are parsed here.
// Usage: npm run blog

const fs   = require('fs');
const path = require('path');

const ROOT      = path.join(__dirname, '..');
const SRC_DIR   = path.join(ROOT, 'blog');
const POSTS_DIR = path.join(SRC_DIR, 'posts');
const DOCS_DIR  = path.join(ROOT, 'docs');
const OUT_DIR   = path.join(DOCS_DIR, 'blog');

const config     = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'config.json'), 'utf8'));
const affiliates = JSON.parse(fs.readFileSync(path.join(SRC_DIR, 'affiliates.json'), 'utf8'));
const SITE       = config.siteUrl.replace(/\/+$/, '');

// ─── Helpers ──────────────────────────────────────────────────────────────────

const esc = s => String(s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const slugify = s => s.toLowerCase()
  .replace(/<[^>]+>/g, '').replace(/&[a-z]+;/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

function fmtDate(iso) {
  return new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US',
    { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
}

// ─── Front-matter ─────────────────────────────────────────────────────────────

function parseFrontMatter(raw, file) {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) throw new Error(`${file}: missing front-matter (--- title: … ---)`);
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^(\w+)\s*:\s*(.*)$/);
    if (kv) meta[kv[1]] = kv[2].trim().replace(/^["']|["']$/g, '');
  }
  return { meta, body: raw.slice(m[0].length) };
}

// ─── Markdown (subset) ────────────────────────────────────────────────────────
// Blocks : # headings, paragraphs, - / 1. lists, > quotes, ``` code, ---,
//          raw HTML blocks (line starts with "<"), {{ad}} ad-slot marker.
// Inline : **bold**, *italic*, `code`, [text](url), ![alt](src).
// Links  : [text](aff:name) uses blog/affiliates.json and is marked sponsored.

function inline(text, ctx) {
  const codes = [];
  let s = text.replace(/`([^`]+)`/g, (_, c) => `\u0000${codes.push(c) - 1}\u0000`);
  s = esc(s);

  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g,
    (_, alt, src) => `<img src="${src}" alt="${alt}" loading="lazy" />`);

  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => {
    if (href.startsWith('aff:')) {
      const key = href.slice(4);
      const url = affiliates[key];
      if (!url) throw new Error(`${ctx.file}: unknown affiliate "${key}" (add it to blog/affiliates.json)`);
      ctx.hasAffiliate = true;
      return `<a href="${esc(url)}" target="_blank" rel="sponsored nofollow noopener">${label}</a>`;
    }
    if (/^https?:\/\//.test(href)) return `<a href="${href}" target="_blank" rel="noopener">${label}</a>`;
    return `<a href="${href}">${label}</a>`;
  });

  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${esc(codes[i])}</code>`);
}

function markdown(src, ctx) {
  const lines = src.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  const toc = [];
  let i = 0;

  const isBlockStart = l =>
    /^(#{1,4}\s|```|>\s?|[-*]\s|\d+\.\s|<|---\s*$|\{\{ad\}\}\s*$)/.test(l);

  while (i < lines.length) {
    const line = lines[i];

    if (!line.trim()) { i++; continue; }

    if (/^\{\{ad\}\}\s*$/.test(line)) { out.push(adSlot()); i++; continue; }

    if (line.startsWith('```')) {
      const lang = line.slice(3).trim();
      const buf = [];
      for (i++; i < lines.length && !lines[i].startsWith('```'); i++) buf.push(lines[i]);
      i++;
      out.push(`<pre><code${lang ? ` class="lang-${esc(lang)}"` : ''}>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    const h = line.match(/^(#{1,4})\s+(.*)$/);
    if (h) {
      const level = Math.max(2, h[1].length); // the post title is the only <h1>
      const html  = inline(h[2], ctx);
      const id    = slugify(h[2]);
      if (level === 2) toc.push({ id, html });
      out.push(`<h${level} id="${id}">${html}</h${level}>`);
      i++; continue;
    }

    if (/^---\s*$/.test(line)) { out.push('<hr />'); i++; continue; }

    if (line.startsWith('<')) {
      const buf = [];
      for (; i < lines.length && lines[i].trim(); i++) buf.push(lines[i]);
      out.push(buf.join('\n'));
      continue;
    }

    if (/^>\s?/.test(line)) {
      const buf = [];
      for (; i < lines.length && /^>\s?/.test(lines[i]); i++) buf.push(lines[i].replace(/^>\s?/, ''));
      out.push(`<blockquote>${markdown(buf.join('\n'), ctx).html}</blockquote>`);
      continue;
    }

    const list = line.match(/^([-*]|\d+\.)\s/);
    if (list) {
      const ordered = /\d/.test(list[1]);
      const re = ordered ? /^\d+\.\s+/ : /^[-*]\s+/;
      const items = [];
      while (i < lines.length && re.test(lines[i])) {
        let item = lines[i].replace(re, '');
        // indented continuation lines belong to the same item
        for (i++; i < lines.length && /^\s{2,}\S/.test(lines[i]); i++) item += ' ' + lines[i].trim();
        items.push(`<li>${inline(item, ctx)}</li>`);
      }
      const tag = ordered ? 'ol' : 'ul';
      out.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    const buf = [];
    for (; i < lines.length && lines[i].trim() && !isBlockStart(lines[i]); i++) buf.push(lines[i].trim());
    out.push(`<p>${inline(buf.join(' '), ctx)}</p>`);
  }

  return { html: out.join('\n'), toc };
}

// ─── Page pieces ──────────────────────────────────────────────────────────────

function adSlot() {
  if (!config.adsenseClient || !config.adsenseSlot) return '';
  return `<div class="ad-slot">
  <ins class="adsbygoogle" style="display:block" data-ad-client="${esc(config.adsenseClient)}"
       data-ad-slot="${esc(config.adsenseSlot)}" data-ad-format="auto" data-full-width-responsive="true"></ins>
  <script>(adsbygoogle = window.adsbygoogle || []).push({});</script>
</div>`;
}

function head({ title, description, url, image, type, rel, jsonLd }) {
  const adsense = config.adsenseClient
    ? `\n  <script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${esc(config.adsenseClient)}" crossorigin="anonymous"></script>`
    : '';
  const ga = config.gaMeasurementId
    ? `
  <script async src="https://www.googletagmanager.com/gtag/js?id=${esc(config.gaMeasurementId)}"></script>
  <script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${esc(config.gaMeasurementId)}');</script>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}" />
  <link rel="canonical" href="${url}" />
  <meta property="og:type" content="${type}" />
  <meta property="og:url" content="${url}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="${image}" />
  <meta property="og:site_name" content="DiskPilot" />
  <meta name="twitter:card" content="summary_large_image" />
  <meta name="twitter:title" content="${esc(title)}" />
  <meta name="twitter:description" content="${esc(description)}" />
  <meta name="twitter:image" content="${image}" />
  <link rel="icon" href="${rel}favicon.ico" />
  <link rel="stylesheet" href="${rel}blog/blog.css" />
  <script type="application/ld+json">${JSON.stringify(jsonLd)}</script>${ga}${adsense}
</head>
<body>`;
}

function nav(rel) {
  return `
<nav class="nav">
  <a class="nav-logo" href="${rel}"><img src="${rel}playstore.webp" alt="" width="26" height="26" />DiskPilot</a>
  <div class="nav-links">
    <a href="${rel}blog/">Blog</a>
    <a class="nav-hide-sm" href="https://github.com/mhkasif/DiskPilot" target="_blank" rel="noopener">GitHub</a>
    <a class="nav-cta" href="${rel}#download">Download</a>
  </div>
</nav>`;
}

function footer(rel) {
  return `
<footer class="footer">
  <div>© ${new Date().getFullYear()} DiskPilot — Free Disk Space Analyzer</div>
  <div class="footer-links">
    <a href="${rel}">Home</a>
    <a href="${rel}blog/">Blog</a>
    <a href="https://github.com/mhkasif/DiskPilot" target="_blank" rel="noopener">GitHub</a>
  </div>
</footer>
</body>
</html>
`;
}

const downloadCta = rel => `
<aside class="cta-box">
  <img src="${rel}playstore.webp" alt="" width="48" height="48" />
  <div>
    <div class="cta-title">See exactly what's filling your disk</div>
    <div class="cta-text">DiskPilot is a free, open-source disk space analyzer for macOS, Windows &amp; Linux.</div>
  </div>
  <a class="cta-btn" href="https://github.com/mhkasif/DiskPilot/releases" target="_blank" rel="noopener">Download free</a>
</aside>`;

// ─── Build ────────────────────────────────────────────────────────────────────

function loadPosts() {
  if (!fs.existsSync(POSTS_DIR)) return [];
  return fs.readdirSync(POSTS_DIR)
    .filter(f => f.endsWith('.md'))
    .map(file => {
      const { meta, body } = parseFrontMatter(fs.readFileSync(path.join(POSTS_DIR, file), 'utf8'), file);
      for (const k of ['title', 'description', 'date']) {
        if (!meta[k]) throw new Error(`${file}: front-matter needs "${k}"`);
      }
      if (!/^\d{4}-\d{2}-\d{2}$/.test(meta.date)) throw new Error(`${file}: date must be YYYY-MM-DD`);
      const slug = meta.slug || slugify(file.replace(/\.md$/, '').replace(/^\d{4}-\d{2}-\d{2}-/, ''));
      const ctx  = { file, hasAffiliate: false };
      const { html, toc } = markdown(body, ctx);
      const words = body.split(/\s+/).filter(Boolean).length;
      return {
        ...meta, slug, html, toc,
        draft       : meta.draft === 'true',
        tags        : (meta.tags || '').split(',').map(t => t.trim()).filter(Boolean),
        updated     : meta.updated || meta.date,
        readMins    : Math.max(1, Math.round(words / 220)),
        hasAffiliate: ctx.hasAffiliate,
        url         : `${SITE}/blog/${slug}/`,
      };
    })
    .filter(p => !p.draft)
    .sort((a, b) => b.date.localeCompare(a.date));
}

function renderPost(post, all) {
  const rel   = '../../';
  const image = post.image ? `${SITE}/${post.image.replace(/^\/+/, '')}` : `${SITE}/og-image.png`;
  const related = all.filter(p => p.slug !== post.slug).slice(0, 3);

  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'BlogPosting',
    headline: post.title, description: post.description, image,
    datePublished: post.date, dateModified: post.updated,
    mainEntityOfPage: post.url,
    author: { '@type': 'Person', name: config.author },
    publisher: { '@type': 'Organization', name: 'DiskPilot', logo: { '@type': 'ImageObject', url: `${SITE}/playstore.webp` } },
  };

  const toc = post.toc.length >= 3
    ? `<details class="toc" open><summary>On this page</summary><ol>${
        post.toc.map(t => `<li><a href="#${t.id}">${t.html}</a></li>`).join('')}</ol></details>`
    : '';

  const disclosure = post.hasAffiliate
    ? `<p class="disclosure">Some links in this article are affiliate links. If you buy through them we may earn a small commission at no extra cost to you — it helps keep DiskPilot free.</p>`
    : '';

  return head({ title: `${post.title} – DiskPilot Blog`, description: post.description, url: post.url, image, type: 'article', rel, jsonLd })
    + nav(rel) + `
<main class="wrap">
  <article class="post">
    <a class="back" href="../">← All articles</a>
    <h1>${esc(post.title)}</h1>
    <div class="meta">
      <time datetime="${post.date}">${fmtDate(post.date)}</time> · ${post.readMins} min read
      ${post.tags.map(t => `<span class="tag">${esc(t)}</span>`).join('')}
    </div>
    ${disclosure}
    ${toc}
    <div class="content">
${post.html}
    </div>
    ${adSlot()}
    ${downloadCta(rel)}
  </article>
  ${related.length ? `<section class="related"><h2>Keep reading</h2><div class="grid">${related.map(p => card(p, '../')).join('')}</div></section>` : ''}
</main>` + footer(rel);
}

// prefix is the path from the current page to the blog root ('' or '../')
function card(p, prefix) {
  return `
<a class="card" href="${prefix}${p.slug}/">
  <div class="card-meta">${fmtDate(p.date)} · ${p.readMins} min read</div>
  <div class="card-title">${esc(p.title)}</div>
  <div class="card-desc">${esc(p.description)}</div>
</a>`;
}

function renderIndex(posts) {
  const rel = '../';
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'Blog',
    name: 'DiskPilot Blog', url: `${SITE}/blog/`,
    blogPost: posts.map(p => ({ '@type': 'BlogPosting', headline: p.title, url: p.url, datePublished: p.date })),
  };
  const list = posts.length
    ? `<div class="grid">${posts.map(p => card(p, '')).join('')}</div>`
    : `<p class="empty">No articles yet — check back soon.</p>`;

  return head({
    title: 'DiskPilot Blog – Guides to Free Up Disk Space on Mac, Windows & Linux',
    description: 'Practical guides to finding what is using your storage and safely freeing up disk space on macOS, Windows and Linux.',
    url: `${SITE}/blog/`, image: `${SITE}/og-image.png`, type: 'website', rel, jsonLd,
  }) + nav(rel) + `
<main class="wrap">
  <header class="blog-hero">
    <h1>DiskPilot Blog</h1>
    <p>Practical guides to finding what's using your storage — and safely getting it back.</p>
  </header>
  ${list}
  ${adSlot()}
</main>` + footer(rel);
}

function renderSitemap(posts) {
  const today = new Date().toISOString().slice(0, 10);
  const urls = [
    { loc: `${SITE}/`,      lastmod: today, freq: 'monthly', pri: '1.0' },
    { loc: `${SITE}/blog/`, lastmod: posts[0]?.updated || today, freq: 'weekly', pri: '0.8' },
    ...posts.map(p => ({ loc: p.url, lastmod: p.updated, freq: 'monthly', pri: '0.7' })),
  ];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map(u => `  <url>
    <loc>${u.loc}</loc>
    <lastmod>${u.lastmod}</lastmod>
    <changefreq>${u.freq}</changefreq>
    <priority>${u.pri}</priority>
  </url>`).join('\n')}
</urlset>
`;
}

function main() {
  const posts = loadPosts();

  fs.mkdirSync(OUT_DIR, { recursive: true });

  // Remove previously generated post folders so deleted/renamed posts disappear.
  for (const entry of fs.readdirSync(OUT_DIR, { withFileTypes: true })) {
    if (entry.isDirectory() && fs.existsSync(path.join(OUT_DIR, entry.name, 'index.html'))) {
      fs.rmSync(path.join(OUT_DIR, entry.name), { recursive: true });
    }
  }

  for (const post of posts) {
    const dir = path.join(OUT_DIR, post.slug);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), renderPost(post, posts));
  }
  fs.writeFileSync(path.join(OUT_DIR, 'index.html'), renderIndex(posts));
  fs.writeFileSync(path.join(DOCS_DIR, 'sitemap.xml'), renderSitemap(posts));

  if (config.adsensePublisherId) {
    fs.writeFileSync(path.join(DOCS_DIR, 'ads.txt'),
      `google.com, ${config.adsensePublisherId}, DIRECT, f08c47fec0942fa0\n`);
  }

  console.log(`Blog built: ${posts.length} post(s)`);
  for (const p of posts) console.log(`  • ${p.url}`);
}

main();
