#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, extname } from 'node:path';
import { createRequire } from 'node:module';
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
  const body = sanitize(await marked.parse(readFileSync(input, 'utf8')), {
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
      try { const page = await browser.newPage({javaScriptEnabled:false}); await page.setContent(html); await page.pdf({path:output, format:'A4', margin:{top:'20mm', right:'20mm', bottom:'20mm', left:'20mm'}}); }
      finally { await browser.close(); }
      break;
    }
  }
} else { throw Error('generate <playwright.config.ts> <output-dir> [order.json] | export <manual.md> <output-file>'); }
