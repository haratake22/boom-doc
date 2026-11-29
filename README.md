# boom-doc

Playwrightテストから画像付きの操作マニュアルをMarkdownで生成します。編集した本文に次回の変更を反映し、HTML・PDF・Wordに出力できます。

## 導入

Node.js 24以降、Go 1.22以降、GitをPATHに用意します。ソースを取得したboom-docディレクトリで配布ファイルを作成します。

```sh
npm ci
npm pack
```

利用するPlaywrightプロジェクトで、作成したファイルをインストールします。

```sh
npm install -D ../boom-doc/boom-doc-0.1.0.tgz
npx playwright install chromium
```

ES Modulesのテストプロジェクト（package.json に `"type": "module"`）で、テストを次のように記述します。各操作の完了後に画面を撮影します。

```ts
import { test } from 'boom-doc/fixture';

test('設定の保存', async ({ page, manualStep }) => {
  await page.setContent('<button>保存</button>');
  await manualStep('保存をクリックします。', () =>
    page.getByRole('button', { name: '保存' }).click()
  );
});
```

スクリーンショットは画面全体をそのまま保存し、`assets/` からマニュアルやHTML・PDF・Wordに入ります。テストには実在の個人情報やパスワードを使わないでください。表示が避けられない要素は、第3引数の `mask` で塗りつぶしてから撮影できます。

```ts
await manualStep('ログインします。', () => page.getByRole('button', { name: 'ログイン' }).click(), {
  mask: [page.getByLabel('メールアドレス')],
});
```

テスト名と手順名に含まれる改行などの制御文字は、空白に置き換えてMarkdownに出力します。

## 生成と更新

```sh
npx boom-doc generate playwright.config.ts ./manual
```

章はテスト開始順です。順序を指定する場合は、第3引数にテスト名を順番に並べたJSON配列のファイルを渡します。
生成された `manual/manual.md` を編集し、画像の `assets/` と比較用の `.boom-base.md` を一緒に管理します。同じコマンドを再実行すると差分を反映します。手動編集と自動更新を統合できない場合はエラーで終了します。出力先ごとに一度に1回ずつ実行してください。

### 画像と差分の扱い

各手順の操作が終わった時点で撮影し、PNGのSHA-256をファイル名として `assets/` に保存します。同じ内容の画像は共有します。画像の計算は並列ですが、本文の手順は記録順です。章の開始時刻が同じ場合は章名順になります。明示的に並べる場合は、記録対象のテスト名を重複なくすべて順序ファイルに列挙してください。

前回の生成文は `.boom-base.md`、利用者が編集する本文は `manual.md` です。末尾の追記は新しい生成文に引き継ぎ、それ以外の編集は前回の生成文を基準に統合します。競合した場合や一方のファイルだけが欠けている場合は、本文を上書きせずに終了します。

## 配布用ファイルの出力

```sh
npx boom-doc export manual/manual.md manual/guide.html
npx boom-doc export manual/manual.md manual/guide.pdf
npx boom-doc export manual/manual.md manual/guide.docx
```

変換時に埋め込める画像は生成されたPNGです。PDF出力にMicrosoft Edgeを使う場合は環境変数 `BOOM_BROWSER_CHANNEL` を `msedge` に設定します。

## 開発・ライセンス

TypeScriptのCLIとPlaywright連携は `src/`、Goの生成・更新処理と単体テストは `internal/manual/` にあります。TypeScriptのテストは `tests/` に置きます。`npm pack` は `scripts/build.mjs` で配布用JavaScriptを `dist/` に生成します。

GitHub Flowを採用します。最新の `main` から変更ごとに作業ブランチを作り、`main` 宛てのプルリクエストでCIの成功を確認してマージします。マージ後は作業ブランチを削除します。

ブランチ名は `<種類>/<変更内容>` とし、変更内容は英小文字と数字を使い、単語をハイフンで区切ります。種類は変更の主目的で選びます。

| 種類 | 用途 | 例 |
|---|---|---|
| `feat` | 機能追加 | `feat/parallel-image-hashing` |
| `fix` | 不具合修正 | `fix/preserve-manual-notes` |
| `docs` | ドキュメント | `docs/branch-naming` |
| `test` | テストの追加・修正 | `test/chapter-order` |
| `refactor` | 動作を保つ実装修正 | `refactor/markdown-merge` |
| `chore` | 依存関係・CI・リリース準備 | `chore/update-playwright` |

コミットメッセージは [Conventional Commits](https://www.conventionalcommits.org/ja/v1.0.0/) に従い、1行目を `<種類>(<対象>): <要約>` とします。種類はブランチ名と同じ6種類から、そのコミットの主目的で選びます。対象は `cli`・`manual`・`export`・`reporter` など変更箇所を示す名前で、省略する場合は `<種類>: <要約>` とします。要約は英語の命令形で書き始め、末尾にピリオドを付けません。詳しい説明が必要な場合は、1行空けて本文を書きます。

```text
fix(cli): validate the order file before running tests
test(export): verify Japanese text and screenshots in exported manuals
refactor: separate TypeScript sources from the Go manual generator
docs: document the commit message convention
```

boom-docディレクトリで `npm ci`、`npx playwright install chromium`、`npm test` を順に実行すると、配布ファイルを別プロジェクトに導入して生成・更新・出力を検証します。

生成・更新処理の性能は `go test -run '^$' -bench BenchmarkGenerateUpdate ./internal/manual` で測定します。画像10・200・1000枚の手動編集済みマニュアルに対し、変更なし・画像1枚の変更・全画像の変更の3通りについて、実行記録の読み込みからMarkdownの保存までの時間とGoのピークヒープ（`peak-heap-MiB`）を表示します。Playwrightの実行時間は含みません。

[MIT License](LICENSE)
