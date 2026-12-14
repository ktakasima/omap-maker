# NOTICE — 第三者ソフトウェア・データの帰属

O-MAPメーカー本体のソースコードのライセンスは、**MIT License で確定**
しました（2026-12-14 決定。正文は `LICENSE`）。ただし、以下の第三者
ソフトウェア・データについては、それぞれのライセンス・利用条件が
適用されます。

## 1. Electron

- 本アプリは [Electron](https://www.electronjs.org/) を土台としており、
  Electron は MIT License です。
- Electron が内包する Chromium、Node.js 等のコンポーネントには、それぞれの
  ライセンスが適用されます。これらのライセンス文は、Electron の配布物
  （実行ファイル内の `LICENSE` / `LICENSES.chromium.html` 等）に含まれます。
- ビルドには electron-builder（MIT License）を使用しています。

## 2. 記号セットの土台（assets/ISOM2017-2_10000.omap）

- `assets/ISOM2017-2_10000.omap` は、OpenOrienteering Mapper プロジェクト
  の成果物である ISOM 2017-2 記号セットのファイルです。本アプリでは、
  このファイルを **GPLv3（GNU General Public License version 3）の条件で
  利用します**（2026-12-14 決定）。
- GPLv3 の全文は `LICENSES/GPL-3.0.txt` に同梱します。
- 生成される .omap ファイルには、この記号セットの記号定義が埋め込まれ
  ます。その記号定義部分についても GPLv3 の条件が適用されます。
  なお、本アプリ本体のソースコード（MIT License）の扱いはこれによって
  変わりません。

## 3. 偏角データ（data/declination-gsi-2020.txt）

- `data/declination-gsi-2020.txt` は、国土地理院「磁気図2020.0年値」の
  偏角一覧の数値データをもとに作成したものです。
- 出典：国土地理院「磁気図2020.0年値」偏角一覧
- 利用条件は国土地理院コンテンツ利用規約によります（出典明示）。
- なお、アプリが実行時に取得する基盤地図情報・DEM・地理院タイルは、
  利用者自身のアカウント・利用条件のもとで国土地理院から直接取得される
  ものであり、本リポジトリには含まれません。
