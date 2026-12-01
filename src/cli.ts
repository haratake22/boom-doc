#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, extname } from 'node:path';
import { createRequire } from 'node:module';
import { deflateSync, inflateSync } from 'node:zlib';
import { chromium } from '@playwright/test';
import { marked } from 'marked';
import sanitize from 'sanitize-html';
import toDocx from '@turbodocx/html-to-docx';

const root = dirname(import.meta.dirname);
const require = createRequire(import.meta.url);
const [command, input, output, orderFile] = process.argv.slice(2);
// Word: A4 with 20mm margins is 642px wide, minus the 72px list indent of a step image;
// 605px (160mm) high leaves room for the step text on the same page.
const wordImage = {width:570, height:605};
const style = [
  'body{font-family:"Noto Sans JP","Noto Sans CJK JP","Hiragino Sans","Yu Gothic","Meiryo",sans-serif;line-height:1.7;line-break:strict;overflow-wrap:break-word;max-width:960px;margin:0 auto;padding:0 16px}',
  'a,code{overflow-wrap:anywhere}',
  'img{box-sizing:border-box;max-width:100%;height:auto;border:1px solid #ccc}',
  'table{border-collapse:collapse}th,td{border:1px solid #999;padding:4px 8px}th{white-space:nowrap}',
  '@media print{body{max-width:none;padding:0}img{width:auto;max-height:160mm;break-inside:avoid}h1,h2,h3,li>p:first-child{break-after:avoid}tr{break-inside:avoid}}',
].join('');
// A CJK font often draws a radical and its ideograph (⻑ U+2ED1 and 長 U+9577) with one glyph.
// Chromium then records the radical in the PDF's ToUnicode map, so copied or searched text
// shows radicals. Map them back to the ideographs listed in Unicode's
// EquivalentUnifiedIdeograph.txt; a Kangxi radical (U+2F00-2FD5) equals its NFKC form.
const radicalSupplement = '⺁厂⺂乛⺃乚⺄乙⺅亻⺆冂⺇𠘨⺈刀⺉刂⺊卜⺋㔾⺌小⺍小⺎兀⺏尣⺐尢⺑𡯂⺒巳⺓幺⺔彑⺕𫜹⺖忄⺗心⺘扌⺙攵⺛旡⺜日⺝月⺞歺⺟母⺠民⺡氵⺢氺⺣灬⺤爫⺥爫⺦丬⺧牛⺨犭⺩王⺪𤴔⺫目⺬示⺭礻⺮𥫗⺯糹⺰纟⺱罓⺲罒⺳㓁⺴冗⺵𦉫⺶羊⺷𦍌⺸𦍋⺹耂⺺肀⺻聿⺼肉⺽𦥑⺾艹⺿艹⻀艹⻁虎⻂衤⻃覀⻄西⻅见⻆角⻇𧢲⻈讠⻉贝⻊𧾷⻋车⻌辶⻍辶⻎辶⻏邑⻐钅⻑長⻒镸⻓长⻔门⻕𨸏⻖阝⻗雨⻘青⻙韦⻚页⻛风⻜飞⻝食⻞𩙿⻟飠⻠饣⻡𩠐⻢马⻣骨⻤鬼⻥鱼⻦鸟⻧卤⻨麦⻩黄⻪黾⻫斉⻬齐⻭歯⻮齿⻯竜⻰龙⻱龜⻲亀⻳龟';
const pairs = Array.from(radicalSupplement, c => c.codePointAt(0)!);
const ideographOf = new Map<number, number>();
for (let i = 0; i < pairs.length; i += 2) ideographOf.set(pairs[i], pairs[i + 1]);
for (let c = 0x2F00; c <= 0x2FD5; c++) ideographOf.set(c, String.fromCodePoint(c).normalize('NFKC').codePointAt(0)!);

// Rewrites the ToUnicode maps in an incremental update, so the original objects and offsets stay valid.
// Radicals written in the manual itself keep their mapping.
function fixPdfText(pdf: Buffer, source: string): Buffer {
  const text = pdf.toString('latin1');
  const utf16 = (c: number) => Array.from(String.fromCodePoint(c), u => u.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')).join('');
  const fix = (dst: string, offset = 0) => {
    const c = parseInt(dst, 16) + offset;
    const ideograph = dst.length === 4 && !source.includes(String.fromCodePoint(c)) ? ideographOf.get(c) : undefined;
    return ideograph === undefined ? undefined : utf16(ideograph);
  };
  const objects: Buffer[] = [];
  const xref: string[] = [];
  let offset = pdf.length + 1;
  for (const n of new Set(Array.from(text.matchAll(/\/ToUnicode (\d+) 0 R/g), m => m[1]))) {
    const head = /<<\/Filter \/FlateDecode\n\/Length (\d+)>> stream\n/y;
    head.lastIndex = text.indexOf('\n' + n + ' 0 obj\n') + n.length + 8;
    const match = head.exec(text);
    if (!match) throw Error('Unexpected ToUnicode object in PDF: ' + n);
    const cmap = inflateSync(pdf.subarray(head.lastIndex, head.lastIndex + Number(match[1]))).toString('latin1');
    const fixed = cmap
      .replace(/^<(\w+)> <(\w+)>$/gm, (line, src, dst) => {
        const ideograph = fix(dst);
        return ideograph ? '<' + src + '> <' + ideograph + '>' : line;
      })
      .replace(/^<(\w+)> <(\w+)> <(\w+)>$/gm, (line, lo, hi, dst) => {
        const count = parseInt(hi, 16) - parseInt(lo, 16) + 1;
        if (!Array.from({length:count}, (_, i) => fix(dst, i)).some(Boolean)) return line;
        return '<' + lo + '> <' + hi + '> [' + Array.from({length:count}, (_, i) => '<' + (fix(dst, i) ?? utf16(parseInt(dst, 16) + i)) + '>').join(' ') + ']';
      });
    if (fixed === cmap) continue;
    const body = deflateSync(Buffer.from(fixed, 'latin1'));
    const object = Buffer.concat([Buffer.from(n + ' 0 obj\n<</Filter /FlateDecode\n/Length ' + body.length + '>> stream\n'), body, Buffer.from('\nendstream\nendobj\n')]);
    xref.push(n + ' 1\n' + String(offset).padStart(10, '0') + ' 00000 n\r\n');
    objects.push(object);
    offset += object.length;
  }
  if (!objects.length) return pdf;
  const trailer = /trailer\n<<([^]*?)>>\nstartxref\n(\d+)\n%%EOF\n?$/.exec(text);
  if (!trailer) throw Error('Unexpected PDF trailer');
  const dictionary = trailer[1].replace(/\n?\/Prev \d+/, '') + '\n/Prev ' + trailer[2];
  return Buffer.concat([pdf, Buffer.from('\n'), ...objects,
    Buffer.from('xref\n' + xref.join('') + 'trailer\n<<' + dictionary + '>>\nstartxref\n' + offset + '\n%%EOF\n')]);
}
function run(exe: string, args: string[], cwd: string, env = process.env) {
  const result = spawnSync(exe, args, { cwd, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error(exe + ' failed');
}
function readOrder(path: string): string[] {
  const text = readFileSync(path, 'utf8');
  let order: unknown;
  try { order = JSON.parse(text); }
  catch (cause) { throw Error(`Invalid JSON in order file: ${path}`, {cause}); }
  if (!Array.isArray(order) || !order.every(title => typeof title === 'string'))
    throw Error(`Expected an array of test titles in order file: ${path}`);
  return order;
}
if (command === 'generate' && input && output) {
  const order = orderFile ? readOrder(orderFile) : [];
  const dir = mkdtempSync(join(tmpdir(), 'boom-doc-'));
  try {
    const record = join(dir, 'run.json');
    run(process.execPath, [require.resolve('@playwright/test/cli'), 'test', '--config', resolve(input),
      '--reporter', join(import.meta.dirname, 'reporter' + extname(import.meta.filename))], process.cwd(), {...process.env, BOOM_RECORD: record});
    run('go', ['run', './internal/manual', 'generate', record, resolve(output), ...order], root);
  } finally { rmSync(dir, {recursive:true, force:true}); }
} else if (command === 'export' && input && output) {
  const format = extname(output).toLowerCase();
  if (!['.html', '.pdf', '.docx'].includes(format))
    throw Error(`Unsupported output format: ${output}. Expected .html, .pdf or .docx`);
  // Word does not shrink images to the page, so fit them into the A4 text area here.
  const docx = format === '.docx';
  const source = readFileSync(input, 'utf8');
  const body = sanitize(await marked.parse(source), {
    allowedTags: [...sanitize.defaults.allowedTags, 'img'],
    transformTags: { img: (_, attrs) => {
      if (!/^assets\/[a-f0-9]{64}\.png$/.test(attrs.src ?? '')) throw Error('Expected a generated asset: ' + attrs.src);
      const png = readFileSync(resolve(dirname(input), attrs.src));
      const [width, height] = [png.readUInt32BE(16), png.readUInt32BE(20)];
      const scale = docx ? Math.min(1, wordImage.width / width, wordImage.height / height) : 1;
      return {tagName:'img', attribs:{alt:attrs.alt ?? '', src:'data:image/png;base64,' + png.toString('base64'),
        width:String(Math.round(width * scale)), height:String(Math.round(height * scale))}};
    } }, allowedSchemesByTag: {img:['data']},
  });
  const html = '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>操作マニュアル</title><style>' + style + '</style><body>' + body + '</body></html>';
  switch (format) {
    case '.html': writeFileSync(output, html); break;
    case '.docx': writeFileSync(output, await toDocx(html, null, {pageSize:{width:11906, height:16838},
      margins:{top:1134, right:1134, bottom:1134, left:1134, header:567, footer:567}, font:'Yu Gothic', lang:'ja-JP'})); break;
    case '.pdf': {
      const browser = await chromium.launch({channel:process.env.BOOM_BROWSER_CHANNEL});
      try {
        const page = await browser.newPage({javaScriptEnabled:false});
        await page.setContent(html);
        writeFileSync(output, fixPdfText(await page.pdf({format:'A4', margin:{top:'20mm', right:'20mm', bottom:'20mm', left:'20mm'}}), source));
      }
      finally { await browser.close(); }
      break;
    }
  }
} else { throw Error('generate <playwright.config.ts> <output-dir> [order.json] | export <manual.md> <output-file>'); }
