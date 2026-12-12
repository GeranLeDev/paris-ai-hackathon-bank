// Runs in a worker thread: reads the text layer of one PDF and posts it back. Kept apart from the
// server so that a slow or hostile file can be stopped without touching anyone else's request.
import { parentPort, workerData } from 'node:worker_threads';

const MAX_PAGES = 30;
try {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await pdfjs.getDocument({
    data: new Uint8Array(workerData.bytes), isEvalSupported: false, disableFontFace: true, useSystemFonts: false,
    stopAtErrors: false, verbosity: 0,
  }).promise;
  const pages = [];
  for (let n = 1; n <= Math.min(doc.numPages, MAX_PAGES); n++) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    // Rebuild lines from the positions of the text pieces: same height = same line, left to right.
    const items = content.items.filter((it) => typeof it.str === 'string' && it.str.length).map((it) => ({ s: it.str, x: it.transform[4], y: it.transform[5], w: it.width || 0, h: Math.abs(it.transform[3]) || it.height || 10 }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const last = lines[lines.length - 1];
      if (last && Math.abs(last.y - it.y) <= Math.max(2, it.h * 0.45)) last.items.push(it);
      else lines.push({ y: it.y, h: it.h, items: [it] });
    }
    const out = [];
    let prev = null;
    for (const line of lines) {
      line.items.sort((a, b) => a.x - b.x);
      let text = '';
      let end = null;
      for (const it of line.items) {
        if (end !== null) {
          const gap = it.x - end;
          const charW = it.s.length ? Math.max(1, it.w / it.s.length) : 5;
          if (gap > charW * 0.3 && !text.endsWith(' ') && !it.s.startsWith(' ')) text += gap > charW * 2.5 ? ' '.repeat(Math.min(40, Math.round(gap / charW))) : ' ';
        }
        text += it.s;
        end = it.x + it.w;
      }
      if (prev && prev.y - line.y > Math.max(prev.h, line.h) * 1.9) out.push(''); // a blank line in the original
      out.push(text.replace(/\s+$/, ''));
      prev = line;
    }
    pages.push(out.join('\n'));
  }
  parentPort.postMessage({ ok: true, text: pages.join('\n\n').replace(/\u0000/g, ''), pages: doc.numPages });
} catch (e) {
  parentPort.postMessage({ ok: false, error: String(e && e.name ? e.name : 'error') });
}
