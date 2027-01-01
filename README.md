# 湖釣りマップ

iPhone・iPadで使う、湖釣り用のオフラインGPSマップです。

- 地図データの出典: [国土地理院 地理院タイル](https://maps.gsi.go.jp/development/ichiran.html)（道路地図は、国土地理院のベクトルタイル提供実験のデータを加工して作成）
- 天気: [Open-Meteo](https://open-meteo.com/)（CC BY 4.0、加工して表示）、[気象庁ホームページ「雨雲の動き」](https://www.jma.go.jp/bosai/nowc/)（加工して表示）
- 海の広域等深線は GEBCO Compilation Group (2026) GEBCO 2026 Grid (doi:10.5285/4f68d5c7-45eb-f999-e063-7086abc036fa) を加工して作成しています。約450m間隔のデータで、航海には使えません。
- 東京湾・相模湾の等深線と水深は「内閣府 首都直下地震モデル・被害想定手法検討会」の地形データを合成・平滑化・加工して作成したもので、元データではありません。
- 水深は測量当時の基準水面からの深さです。航行の安全確認には使えません。
- 地図表示に [Leaflet](https://leafletjs.com/)（BSD-2-Clause、`vendor/LICENSE`）を使用しています。
- ファイルを更新したら `sw.js` の `VERSION` を上げてください。

## ポイントの共有
- `sync.js` が Firebase（Authentication のメール/パスワードと Firestore）の REST API で同期します。設定は `config.js`、アクセス制限は `firestore.rules` です。`firestore.rules` は Firebase コンソールに貼り付けて公開します。
- QRコード: qrcode-generator（Kazuhiko Arase、MIT License）
