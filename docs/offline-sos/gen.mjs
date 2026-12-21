// Generates offline-sos.html: three static SVG figures of the offline SOS and
// volunteer-alert design, as built. Every text carries data-in="<container id>"
// so a geometry check can verify it sits inside its box and overlaps nothing.
//   node docs/offline-sos/gen.mjs docs/offline-sos
import { writeFileSync, mkdirSync } from 'node:fs';

const OUT = process.argv[2] ?? '.';
const C = {
  ink: '#111827', soft: '#4b5563', line: '#374151', faint: '#9ca3af',
  sms: '#2563eb', smsFill: '#eff6ff', net: '#6b7280',
  newFill: '#ecfdf5', newLine: '#059669', newTag: '#047857', oldFill: '#ffffff', panel: '#f9fafb',
  changed: '#b45309', future: '#6b7280',
};
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function fig(W, H) {
  const out = [];
  let n = 0;
  const api = {
    out,
    box(id, x, y, w, h, o = {}) {
      out.push(`<rect id="${id}" data-box="1" ${o.in ? `data-in="${o.in}"` : ''} x="${x}" y="${y}" width="${w}" height="${h}" rx="${o.rx ?? 10}" fill="${o.fill ?? C.oldFill}" stroke="${o.stroke ?? C.line}" stroke-width="${o.sw ?? 1.5}" ${o.dash ? 'stroke-dasharray="6 5"' : ''}/>`);
    },
    text(x, y, s, o = {}) {
      out.push(`<text data-t="${++n}" ${o.in ? `data-in="${o.in}"` : ''} x="${x}" y="${y}" font-size="${o.size ?? 14}" font-weight="${o.bold ? 700 : 400}" fill="${o.fill ?? C.ink}" text-anchor="${o.anchor ?? 'start'}" ${o.halo ? 'paint-order="stroke" stroke="#fff" stroke-width="7" stroke-linejoin="round"' : ''}>${esc(s)}</text>`);
    },
    lines(x, y, arr, o = {}) { arr.forEach((s, i) => api.text(x, y + i * (o.lh ?? 19), s, o)); },
    arrow(x1, y1, x2, y2, o = {}) {
      const col = o.color ?? C.sms;
      out.push(`<line data-line="1" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="${col}" stroke-width="2.2" ${o.dash ? 'stroke-dasharray="7 6"' : ''} marker-end="url(#h-${o.dash ? 'net' : 'sms'})" ${o.both ? `marker-start="url(#t-${o.dash ? 'net' : 'sms'})"` : ''}/>`);
    },
    tag(x, y, label = 'NEW', o = {}) {
      const w = 12 + label.length * 8.2;
      out.push(`<g data-solid="1"><rect x="${x - w}" y="${y}" width="${w}" height="20" rx="10" fill="${o.fill ?? C.newTag}"/><text x="${x - w / 2}" y="${y + 14}" font-size="11.5" font-weight="700" fill="#fff" text-anchor="middle" letter-spacing="0.6">${label}</text></g>`);
    },
    badge(cx, cy, num) {
      out.push(`<g data-solid="1"><circle cx="${cx}" cy="${cy}" r="12" fill="${C.ink}"/><text x="${cx}" y="${cy + 5}" font-size="13" font-weight="700" fill="#fff" text-anchor="middle">${num}</text></g>`);
    },
    swatch(x, y, label, o = {}) {
      out.push(`<rect x="${x}" y="${y - 13}" width="26" height="16" rx="4" fill="${o.fill}" stroke="${o.stroke}" ${o.dash ? 'stroke-dasharray="4 3"' : ''}/>`);
      api.text(x + 34, y, label, { size: 14, fill: C.soft, in: 'legend' });
    },
    svg(title) {
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Arial, Helvetica, sans-serif" role="img" aria-label="${esc(title)}">
<defs>
  <marker id="h-sms" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${C.sms}"/></marker>
  <marker id="t-sms" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="${C.sms}"/></marker>
  <marker id="h-net" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${C.net}"/></marker>
  <marker id="t-net" viewBox="0 0 10 10" refX="1" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M10,0 L0,5 L10,10 z" fill="${C.net}"/></marker>
</defs>
<rect width="${W}" height="${H}" fill="#fff"/>
${out.join('\n')}
</svg>`;
    },
  };
  return api;
}

const STYLE = {
  NEW:         { fill: C.newFill, stroke: C.newLine, tag: C.newTag },
  CHANGED:     { fill: C.oldFill, stroke: C.line, tag: C.changed },
  'NOT BUILT': { fill: C.panel, stroke: C.faint, tag: C.future, dash: true },
};

/** A row inside a phone or the server: optional step badge, bold title, detail lines, optional tag. */
function row(f, id, inId, x, y, w, h, { step, title, detail, tag }) {
  const st = STYLE[tag] ?? { fill: C.oldFill, stroke: C.faint };
  f.box(id, x, y, w, h, { in: inId, fill: st.fill, stroke: tag === 'CHANGED' ? C.faint : st.stroke, rx: 8 });
  const tx = step ? x + 42 : x + 16;
  if (step) f.badge(x + 21, y + 19, step);
  f.text(tx, y + 24, title, { bold: true, size: 15, in: id });
  f.lines(tx, y + 45, detail, { size: 14, fill: C.soft, in: id, lh: 19 });
  if (tag) f.tag(x + w - 10, y + 8, tag, { fill: st.tag });
}

// ------------------------------------------------------------- figure 1 --
function layers() {
  const f = fig(1400, 810);
  f.text(60, 52, 'When the internet fails — which way an SOS goes', { size: 26, bold: true });
  f.text(60, 82, 'The app uses the best connection the phone still has, from the top of this list down.', { size: 16, fill: C.soft });
  f.text(60, 128, 'What the phone still has', { size: 14, bold: true, fill: C.soft, in: 'heads' });
  f.text(420, 128, 'What DisasterAid does', { size: 14, bold: true, fill: C.soft, in: 'heads' });

  const rows = [
    ['Internet', 'mobile data works', 'CHANGED', 'The app, as before', [
      'The SOS button sends straight to the server, which alerts nearby volunteers whose skills fit:',
      'in the app as before, and now also by text message when the request is critical.']],
    ['Internet comes and goes', 'patchy mobile data', 'NEW', 'SOS saved on the phone', [
      'The app opens from the phone’s own copy with no connection, and remembers who is signed in.',
      'An SOS that cannot get through is kept, and sent by itself the moment the connection returns.']],
    ['Signal, but no data', 'texts and calls work', 'NEW', 'SOS by text message', [
      'The app writes the text with the position from GPS: “SOS 9.98160,76.29990 15m”.',
      'A gateway phone passes it to the server; volunteers are texted and reply “YES 57” to accept.']],
    ['Calls only', 'voice works', 'NEW', 'Call 112', [
      'One tap dials India’s emergency number.',
      'Where the service is switched on, an Android phone sends its location with the call.']],
    ['No network', 'the tower is down', 'NOT BUILT', 'Beyond any app', [
      'The government warns every phone in the area by cell broadcast.',
      'Future work: LoRa mesh radios at relief camps, which need no network at all.']],
  ];
  rows.forEach(([has, sub, tag, title, detail], i) => {
    const y = 146 + i * 120, st = STYLE[tag];
    f.box(`p${i}`, 60, y, 320, 104, { fill: C.smsFill, stroke: C.sms, rx: 12 });
    f.text(84, y + 44, has, { size: 17, bold: true, in: `p${i}` });
    f.text(84, y + 68, sub, { size: 14, fill: C.soft, in: `p${i}` });
    f.arrow(384, y + 52, 414, y + 52);
    f.box(`w${i}`, 420, y, 920, 104, { fill: st.fill, stroke: st.stroke, dash: st.dash, rx: 12 });
    f.text(444, y + 32, title, { size: 16, bold: true, in: `w${i}` });
    f.lines(444, y + 58, detail, { size: 14, fill: C.soft, in: `w${i}`, lh: 21 });
    f.tag(1328, y + 12, tag, { fill: st.tag });
  });

  const ly = 784;
  f.swatch(60, ly, 'built in this branch', { fill: C.newFill, stroke: C.newLine });
  f.swatch(290, ly, 'existed, changed in this branch', { fill: C.oldFill, stroke: C.line });
  f.swatch(600, ly, 'not built: outside this project', { fill: C.panel, stroke: C.faint, dash: true });
  return f.svg('When the internet fails: which way an SOS goes');
}

// ------------------------------------------------------------- figure 2 --
function structure() {
  const f = fig(1400, 1068);
  f.text(60, 52, 'SOS by text message — structure', { size: 26, bold: true });
  f.text(60, 82, 'The phones need only an SMS signal. Only the server needs the internet.', { size: 16, fill: C.soft });

  // phones
  for (const [id, x, name, rows] of [
    ['victim', 60, 'Victim’s phone', [
      { title: 'Opens with no connection', detail: ['service worker cache; remembers who is signed in'], tag: 'NEW' },
      { title: 'GPS fix from satellites', detail: ['no data needed; keeps improving for up to 60 s'], tag: 'CHANGED' },
      { step: 1, title: 'SOS by text', detail: ['the offline card fills in the text with the position;', 'a saved SOS also goes out once data returns'], tag: 'NEW' },
    ]],
    ['volunteer', 820, 'Volunteer’s phone', [
      { step: 4, title: 'Alert by text, for critical requests', detail: ['reference, help needed, about how far —', 'never a name or a phone number'], tag: 'NEW' },
      { step: 5, title: 'Reply “YES 57” to accept', detail: ['57 is the request’s number, given in the alert'], tag: 'NEW' },
      { step: 6, title: 'After accepting', detail: ['the victim’s phone number and a map link'], tag: 'NEW' },
    ]],
  ]) {
    f.box(id, x, 110, 520, 262, { rx: 14 });
    f.text(x + 20, 142, name, { size: 19, bold: true, in: id });
    f.text(x + 500, 142, 'no mobile data', { size: 14, fill: C.soft, anchor: 'end', in: id });
    const heights = rows.map(r => 34 + r.detail.length * 19);
    let y = 158;
    rows.forEach((r, i) => { row(f, `${id}-r${i}`, id, x + 20, y, 480, heights[i], r); y += heights[i] + 10; });
  }

  // mobile network band
  f.box('net', 60, 450, 1280, 66, { rx: 33, fill: C.smsFill, stroke: C.sms });
  f.text(700, 478, 'Mobile network', { size: 18, bold: true, anchor: 'middle', in: 'net' });
  f.text(700, 502, 'texts and calls keep working when mobile data fails', { size: 14, fill: C.soft, anchor: 'middle', in: 'net' });
  f.arrow(320, 376, 320, 446, { both: true });
  f.arrow(1080, 376, 1080, 446, { both: true });

  // gateway
  f.box('gw', 240, 576, 520, 86, { fill: C.newFill, stroke: C.newLine, rx: 12 });
  f.badge(262, 597, 2);
  f.text(284, 602, 'SMS gateway — one phone number for SOS texts', { size: 16, bold: true, in: 'gw' });
  f.lines(284, 627, ['Demo: a spare Android phone with SMS Gateway for Android', 'Real use: a bulk SMS provider (DLT registration)'], { size: 14, fill: C.soft, in: 'gw' });
  f.tag(750, 584, 'NEW');
  f.arrow(500, 520, 500, 572, { both: true });

  // server
  f.box('srv', 60, 732, 840, 280, { rx: 14 });
  f.text(80, 764, 'DisasterAid server', { size: 19, bold: true, in: 'srv' });
  f.text(880, 764, 'online', { size: 14, fill: C.soft, anchor: 'end', in: 'srv' });
  f.arrow(500, 666, 500, 728, { both: true, dash: true, color: C.net });
  f.text(512, 702, 'internet (HTTPS)', { size: 13, fill: C.net, in: 'srv-gap' });
  row(f, 's1', 'srv', 80, 780, 400, 80, { step: 2, title: 'Inbound text endpoint', detail: ['POST /api/v1/sms/inbound?key=…', 'reads “SOS …” and “YES 57”'], tag: 'NEW' });
  row(f, 's2', 'srv', 490, 780, 390, 80, { step: 3, title: 'Create request, match', detail: ['as an online SOS does; the same', 'SOS twice in 30 min is kept once'], tag: 'CHANGED' });
  row(f, 's3', 'srv', 80, 870, 400, 80, { step: 4, title: 'Texts sent after the commit', detail: ['lib/sms.ts posts to the gateway;', 'with none set up, they are logged'], tag: 'NEW' });
  row(f, 's4', 'srv', 490, 870, 390, 80, { step: 5, title: 'Atomic claim', detail: ['claim(): exactly one volunteer wins,', 'the others are told who has it'] });
  f.box('db', 80, 960, 800, 34, { in: 'srv', fill: C.panel, stroke: C.faint, rx: 6 });
  f.text(480, 982, 'MySQL — requests (source = SMS), notifications, assignments', { size: 14, anchor: 'middle', in: 'db' });

  // steps panel
  f.box('steps', 940, 576, 400, 436, { rx: 14, fill: C.panel, stroke: '#d1d5db' });
  f.text(960, 608, 'How an SOS travels by text', { size: 18, bold: true, in: 'steps' });
  const steps = [
    ['The victim has no data. The app’s offline', 'card opens a text, already filled in:', '“SOS 9.98160,76.29990 15m”'],
    ['The gateway number receives the text and', 'forwards it to the server over the internet.'],
    ['The server files the request (source = SMS),', 'texts the victim its reference, and matches', 'volunteers as it does for an online SOS.'],
    ['Each matched volunteer gets a text: the', 'reference, the help needed, roughly how', 'far, and the number to reply with.'],
    ['A volunteer replies “YES 57”. The atomic', 'claim gives the request to exactly one.'],
    ['The winner gets the victim’s number and a', 'map link; the victim, “Arun has accepted”.'],
  ];
  let y = 644;
  steps.forEach((lines, i) => {
    f.badge(972, y - 5, i + 1);
    f.lines(996, y, lines, { size: 14, in: 'steps' });
    y += lines.length * 19 + 14;
  });

  const ly = 1048;
  f.swatch(60, ly, 'built in this branch', { fill: C.newFill, stroke: C.newLine });
  f.swatch(290, ly, 'existed before', { fill: '#fff', stroke: C.faint });
  f.out.push(`<line x1="470" y1="${ly - 5}" x2="516" y2="${ly - 5}" stroke="${C.sms}" stroke-width="2.2"/>`);
  f.text(524, ly, 'text messages over the mobile network', { size: 14, fill: C.soft, in: 'legend' });
  f.out.push(`<line x1="800" y1="${ly - 5}" x2="846" y2="${ly - 5}" stroke="${C.net}" stroke-width="2.2" stroke-dasharray="7 6"/>`);
  f.text(854, ly, 'internet', { size: 14, fill: C.soft, in: 'legend' });
  return f.svg('SOS by text message: structure');
}

// ------------------------------------------------------------- figure 3 --
function sequence() {
  const f = fig(1400, 1130);
  f.text(60, 52, 'SOS by text message — step by step', { size: 26, bold: true });
  f.text(60, 82, 'Who sends what when neither the victim nor the volunteer has mobile data', { size: 16, fill: C.soft });

  const X = { victim: 190, gw: 540, srv: 890, vol: 1230 };
  const heads = [
    ['victim', 'Victim’s phone', 'no mobile data', false],
    ['gw', 'SMS gateway', 'Android phone or SMS provider', true],
    ['srv', 'DisasterAid server', 'online', false],
    ['vol', 'Volunteer’s phone', 'no mobile data', false],
  ];
  for (const [k, name, sub, isNew] of heads) {
    const x = X[k];
    f.box(`h-${k}`, x - 125, 110, 250, 60, { fill: isNew ? C.newFill : '#fff', stroke: isNew ? C.newLine : C.line });
    f.text(x, 136, name, { size: 17, bold: true, anchor: 'middle', in: `h-${k}` });
    f.text(x, 158, sub, { size: 13, fill: C.soft, anchor: 'middle', in: `h-${k}` });
    f.out.push(`<line x1="${x}" y1="170" x2="${x}" y2="1080" stroke="${C.faint}" stroke-width="1.5" stroke-dasharray="4 6"/>`);
  }

  const note = (id, cx, y, w, lines, step) => {
    f.box(id, cx - w / 2, y, w, 20 + lines.length * 19, { fill: '#fffbeb', stroke: '#d97706', rx: 6 });
    if (step) f.badge(cx - w / 2 - 20, y + 18, step);
    f.lines(cx - w / 2 + 12, y + 24, lines, { size: 14, in: id });
  };
  // A message: arrow at y, label centred above it, optional step badge at the arrow's tail.
  const msg = (from, to, y, label, o = {}) => {
    const x1 = X[from], x2 = X[to], dir = Math.sign(x2 - x1);
    f.arrow(x1 + dir * 4, y, x2 - dir * 6, y, { dash: o.net, color: o.net ? C.net : C.sms });
    f.text((x1 + x2) / 2, y - 10, label, { size: 14, anchor: 'middle', fill: o.net ? C.net : C.ink, bold: !o.net, in: 'msg', halo: true });
    if (o.step) f.badge(x1 - dir * 22, y, o.step);
  };

  note('n1', X.victim, 196, 280, ['GPS fix from satellites — no data', 'needed; keeps improving up to 60 s'], 1);
  msg('victim', 'gw', 300, 'SOS 9.98160,76.29990 15m');
  msg('gw', 'srv', 360, 'POST /api/v1/sms/inbound?key=…', { net: true, step: 2 });
  note('n2', X.srv, 388, 290, ['file REQ-2026-000123 (source = SMS)', 'match volunteers by skill and radius'], 3);
  msg('srv', 'gw', 500, 'send the texts', { net: true });
  msg('gw', 'victim', 560, 'SOS received, REQ-2026-000123');
  msg('gw', 'vol', 620, 'REQ-2026-000123 Rescue (critical), about 3 km. Reply YES 57', { step: 4 });
  msg('vol', 'gw', 700, 'YES 57', { step: 5 });
  msg('gw', 'srv', 760, 'POST /api/v1/sms/inbound?key=…', { net: true });
  note('n3', X.srv, 788, 290, ['claim(): exactly one volunteer wins;', 'a later YES is told who has it']);
  msg('srv', 'gw', 900, 'send two texts', { net: true });
  msg('gw', 'vol', 960, 'REQ-2026-000123 is yours. Call +91 98470 11234. Map link', { step: 6 });
  msg('gw', 'victim', 1020, 'Arun has accepted your SOS');

  const ly = 1112;
  f.out.push(`<line x1="60" y1="${ly - 5}" x2="106" y2="${ly - 5}" stroke="${C.sms}" stroke-width="2.2"/>`);
  f.text(114, ly, 'text message over the mobile network', { size: 14, fill: C.soft, in: 'legend' });
  f.out.push(`<line x1="400" y1="${ly - 5}" x2="446" y2="${ly - 5}" stroke="${C.net}" stroke-width="2.2" stroke-dasharray="7 6"/>`);
  f.text(454, ly, 'internet, between the gateway and the server', { size: 14, fill: C.soft, in: 'legend' });
  f.out.push(`<circle cx="830" cy="${ly - 5}" r="12" fill="${C.ink}"/><text x="830" y="${ly}" font-size="13" font-weight="700" fill="#fff" text-anchor="middle">n</text>`);
  f.text(850, ly, 'step number, as in the structure figure', { size: 14, fill: C.soft, in: 'legend' });
  return f.svg('SOS by text message: sequence of messages');
}

mkdirSync(OUT, { recursive: true });
const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><title>DisasterAid — offline SOS and volunteer alerts</title>
<style>body{margin:0;padding:24px;background:#f3f4f6;font-family:Arial,Helvetica,sans-serif}
figure{margin:0 auto 32px;max-width:1400px;background:#fff;box-shadow:0 1px 4px rgba(0,0,0,.12)}
svg{display:block;width:100%;height:auto}</style></head>
<body>
<figure id="fig-layers">${layers()}</figure>
<figure id="fig-structure">${structure()}</figure>
<figure id="fig-sequence">${sequence()}</figure>
</body></html>`;
writeFileSync(`${OUT}/offline-sos.html`, html);
console.log('wrote', `${OUT}/offline-sos.html`);
