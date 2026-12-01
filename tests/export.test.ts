import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import JSZip from 'jszip';
import { chromium } from '@playwright/test';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';

const mm = 72 / 25.4;
const emuPerPixel = 9525;

test('exported pages keep long Japanese text, long links and tall screenshots inside the page', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'boom-layout-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  mkdirSync(join(dir, 'assets'));
  const browser = await chromium.launch({channel:process.env.BOOM_BROWSER_CHANNEL});
  t.after(() => browser.close());
  const images: string[] = [];
  for (const [width, height] of [[1920, 1080], [390, 2400]]) {
    const page = await browser.newPage({viewport:{width, height}});
    await page.setContent('<body style="margin:0;height:100vh;background:#4a90d9"></body>');
    const png = await page.screenshot();
    const name = 'assets/' + createHash('sha256').update(png).digest('hex') + '.png';
    writeFileSync(join(dir, name), png);
    images.push(name);
    await page.close();
  }
  const sentence = '管理画面の設定メニューから通知の受信条件を変更し、内容を確認して保存します。'.repeat(4);
  const link = 'https://example.com/' + 'abcdefghij'.repeat(20);
  let markdown = '# 操作マニュアル\n\n## 通知設定を変更して保存し、管理者へ承認を依頼するまでの手順\n';
  for (const image of [...images, ...images]) markdown += `\n1. ${sentence}\n\n   ![操作後の画面](${image})\n`;
  markdown += `\n詳細は ${link} を参照してください。\n`;
  writeFileSync(join(dir, 'manual.md'), markdown);
  for (const ext of ['html', 'pdf', 'docx'])
    execFileSync(process.execPath, ['src/cli.ts', 'export', join(dir, 'manual.md'), join(dir, 'out.' + ext)], {stdio:'pipe'});

  // HTML: nothing scrolls sideways on a phone and images keep their aspect ratio.
  const page = await browser.newPage({viewport:{width:390, height:800}});
  await page.setContent(readFileSync(join(dir, 'out.html'), 'utf8'));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
  for (const ratio of await page.locator('img').evaluateAll(imgs => imgs.map(img => {
    const box = img.getBoundingClientRect();
    return box.width / box.height / ((img as HTMLImageElement).naturalWidth / (img as HTMLImageElement).naturalHeight);
  }))) assert.ok(Math.abs(ratio - 1) < 0.02, 'image ratio ' + ratio);

  // PDF: A4 pages, and every screenshot is drawn whole inside the 20mm margins.
  const loading = getDocument({data:new Uint8Array(readFileSync(join(dir, 'out.pdf')))});
  t.after(() => loading.destroy());
  const pdf = await loading.promise;
  let drawn = 0;
  for (let number = 1; number <= pdf.numPages; number++) {
    const pdfPage = await pdf.getPage(number);
    const [, , width, height] = pdfPage.view;
    assert.ok(Math.abs(width - 210 * mm) < 1 && Math.abs(height - 297 * mm) < 1, 'A4 page');
    const {fnArray, argsArray} = await pdfPage.getOperatorList();
    const stack: number[][] = [];
    let ctm = [1, 0, 0, 1, 0, 0];
    fnArray.forEach((fn, i) => {
      if (fn === OPS.save) stack.push(ctm);
      else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
      else if (fn === OPS.transform) {
        const [a, b, c, d, e, f] = argsArray[i] as number[];
        const [A, B, C, D, E, F] = ctm;
        ctm = [a * A + b * C, a * B + b * D, c * A + d * C, c * B + d * D, e * A + f * C + E, e * B + f * D + F];
      } else if (fn === OPS.paintImageXObject) {
        drawn++;
        const xs = [ctm[4], ctm[4] + ctm[0] + ctm[2]], ys = [ctm[5], ctm[5] + ctm[1] + ctm[3]];
        const edge = 20 * mm - 1;
        assert.ok(Math.min(...xs) >= edge && Math.max(...xs) <= width - edge, `image x ${xs} on page ${number}`);
        assert.ok(Math.min(...ys) >= edge && Math.max(...ys) <= height - edge, `image y ${ys} on page ${number}`);
      }
    });
    const lines = new Map<number, string>();
    for (const item of (await pdfPage.getTextContent()).items) if ('str' in item) {
      const y = Math.round(item.transform[5]);
      lines.set(y, (lines.get(y) ?? '') + item.str);
    }
    for (const line of lines.values()) assert.ok(!/^[、。）」]/.test(line), 'a line starts with closing punctuation: ' + line);
  }
  assert.equal(drawn, 4, 'every screenshot is drawn once');

  // Word: A4 with a Japanese font, and images fit the text area beside the list indent.
  const docx = await JSZip.loadAsync(readFileSync(join(dir, 'out.docx')));
  const body = await docx.file('word/document.xml')!.async('string');
  const styles = await docx.file('word/styles.xml')!.async('string');
  assert.match(body, /<w:pgSz w:w="11906" w:h="16838"/);
  assert.match(styles, /<w:lang w:val="ja-JP" w:eastAsia="ja-JP"/);
  const extents = [...body.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"/g)].map(([, cx, cy]) => [Number(cx), Number(cy)]);
  assert.equal(extents.length, 4);
  for (const [cx, cy] of extents) assert.ok(cx <= 570 * emuPerPixel && cy <= 605 * emuPerPixel, `Word image ${cx}x${cy}`);
  assert.ok(Math.abs(extents[1][0] / extents[1][1] - 390 / 2400) < 0.01, 'tall image keeps its ratio');
});

test('PDF text copies as the written kanji, not as look-alike radicals', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'boom-pdf-text-'));
  t.after(() => rmSync(dir, {recursive:true, force:true}));
  // A CJK font draws 長 and the radical ⻑ with one glyph; the source also writes the radical ⽊ itself.
  const sentence = '長い用語を使用します。見る、言う、走る、金、門、食べる、高い、黒い、黄色、龍、鬼、骨、鳥。部首⽊。';
  writeFileSync(join(dir, 'manual.md'), '# 操作マニュアル\n\n' + sentence + '\n');
  execFileSync(process.execPath, ['src/cli.ts', 'export', join(dir, 'manual.md'), join(dir, 'out.pdf')], {stdio:'pipe'});
  const bytes = readFileSync(join(dir, 'out.pdf'));

  // The fix is an incremental update: every new cross-reference entry points at its object.
  const text = bytes.toString('latin1');
  const start = Number(/startxref\n(\d+)\n%%EOF\n$/.exec(text)?.[1]);
  assert.equal(text.slice(start, start + 5), 'xref\n');
  const entries = [...text.slice(start, text.indexOf('trailer', start)).matchAll(/(\d+) 1\n(\d{10}) 00000 n\r\n/g)];
  assert.ok(entries.length > 0, 'no radical was rewritten: install a CJK font such as Noto Sans CJK JP');
  for (const [, number, offset] of entries)
    assert.equal(text.slice(Number(offset), Number(offset) + number.length + 6), number + ' 0 obj');

  const loading = getDocument({data:new Uint8Array(bytes)});
  t.after(() => loading.destroy());
  const page = await (await loading.promise).getPage(1);
  const extracted = (await page.getTextContent()).items.map(item => 'str' in item ? item.str : '').join('');
  assert.ok(extracted.includes(sentence), 'PDF text: ' + extracted);
});
