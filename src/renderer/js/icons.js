// Finder-style folder: a darker back tab and a lighter front sheet. Open folders show the sheet tilted.
export function svgFolder(open) {
  return open
    ? `<svg viewBox="0 0 16 16"><path d="M1.2 3.6c0-.5.4-.9.9-.9h3.6l1.4 1.3h6.8c.5 0 .9.4.9.9v8.3H1.2z" fill="#3f8fe0"/><path d="M2.6 6.4h12.6l-1.3 6.9H1.3z" fill="#7cc0f7"/><path d="M2.6 6.4h12.6l-.15.8H2.45z" fill="#a9d6fb"/></svg>`
    : `<svg viewBox="0 0 16 16"><path d="M1.2 3.6c0-.5.4-.9.9-.9h3.6l1.4 1.3h6.8c.5 0 .9.4.9.9v8.3H1.2z" fill="#3f8fe0"/><path d="M1.2 5.8c0-.4.3-.7.7-.7h12.2c.4 0 .7.3.7.7v6.8c0 .4-.3.7-.7.7H1.9c-.4 0-.7-.3-.7-.7z" fill="#6cb6f5"/><path d="M1.2 5.8c0-.4.3-.7.7-.7h12.2c.4 0 .7.3.7.7v.5H1.2z" fill="#9fd0fa"/></svg>`;
}

// A white document with a folded corner and a small type-coloured badge, like a Finder list icon.
export function svgFile(ext) {
  const MAP = {
    jpg:'#f2711c', jpeg:'#f2711c', png:'#f2711c', gif:'#f2711c', webp:'#f2711c', svg:'#f2711c', heic:'#f2711c',
    mp4:'#7c5cf0', mov:'#7c5cf0', avi:'#7c5cf0', mkv:'#7c5cf0',
    mp3:'#e0457b', wav:'#e0457b', flac:'#e0457b', aac:'#e0457b', m4a:'#e0457b',
    pdf:'#e5484d',
    zip:'#a07a43', gz:'#a07a43', tar:'#a07a43', '7z':'#a07a43', rar:'#a07a43',
    js:'#d4a20b',  ts:'#2f6fe4', jsx:'#1fa5c8', tsx:'#1fa5c8',
    py:'#2f9e5b',  rb:'#d23f3f', go:'#1fa5c8',  rs:'#c2581c',
    html:'#e2662d', css:'#2f6fe4', scss:'#d4498f',
    json:'#7d8592', xml:'#2f9e8f', yaml:'#2f9e8f', yml:'#2f9e8f',
    md:'#5b63d3',   txt:'#7d8592', log:'#7d8592',
    dmg:'#5f6b7a',  pkg:'#5f6b7a', app:'#2f6fe4', exe:'#5f6b7a',
  };
  const c = MAP[ext] || null;
  const badge = c ? `<rect x="4.6" y="9.6" width="6.8" height="3" rx=".9" fill="${c}"/>` : `<path d="M5 9h6M5 10.9h4.4" stroke="#b9bfc8" stroke-width=".9" stroke-linecap="round"/>`;
  return `<svg viewBox="0 0 16 16"><path d="M3.4 1.3h6l3.2 3.2v9.6c0 .35-.28.6-.6.6H3.4a.6.6 0 0 1-.6-.6V1.9c0-.33.27-.6.6-.6z" fill="#fff" stroke="#c4c9d1" stroke-width=".7"/><path d="M9.4 1.3v2.6c0 .33.27.6.6.6h2.6" fill="#eef0f3" stroke="#c4c9d1" stroke-width=".7" stroke-linejoin="round"/>${badge}</svg>`;
}
