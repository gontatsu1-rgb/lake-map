# 湖釣りマップ

iPhone・iPadで使う、湖釣り用のオフラインGPSマップです。

- 地図データの出典: [国土地理院 地理院タイル](https://maps.gsi.go.jp/development/ichiran.html)
- 海の広域等深線は GEBCO Compilation Group (2026) GEBCO 2026 Grid (doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa) を加工して作成しています。約450m間隔のデータで、航海には使えません。
- 水深は測量当時の基準水面からの深さです。航行の安全確認には使えません。
- 地図表示に [Leaflet](https://leafletjs.com/)（BSD-2-Clause、`vendor/LICENSE`）を使用しています。
- ファイルを更新したら `sw.js` の `VERSION` を上げてください。
