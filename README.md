# BrowseCAM

**同じ Wi-Fi の中だけで使える監視カメラ。インストールもサーバーも要りません。**

GitHub Pages のページを開くだけ。PC を「モニター」に、スマホを「カメラ」にして、QR コードを読み取れば映像がつながります。映像は端末同士を直接流れ、どこのサーバーにも届きません。

**➡️ [https://your-org.github.io/BrowseCAM/](https://your-org.github.io/BrowseCAM/)**

[English](#english)

---

## 使い方（3ステップ）

### 1. PC でページを開き、「モニターにする」を選ぶ

### 2. 「カメラを追加」を押すと QR コードが出る

### 3. スマホのカメラアプリでその QR を読み取る

BrowseCAM が開き、カメラが自動で起動します。スマホに返信用の QR が出るので、それを PC のカメラ（内蔵カメラ）に見せれば接続完了です。

```
┌─────────────┐                    ┌─────────────┐
│  PC（モニター） │  ① QRを表示 ────▶  │ スマホ（カメラ）│
│             │                    │             │
│             │  ◀──── ② 応答QR    │             │
│             │                    │             │
│      ◀━━━━━━━━━ 映像（P2P・LAN内）━━━━━━━━━     │
└─────────────┘                    └─────────────┘
```

カメラを増やすときは、別のスマホで同じ手順を繰り返すだけです（最大 8 台）。

> **PC にカメラが無い場合**: 手順3で「カメラが使えない場合は貼り付け」を開き、スマホの「コードをコピー」で得た文字列を貼り付けてください。

---

## なぜサーバーが要らないのか

映像は **WebRTC** で端末同士を直接流れます。問題は「相手をどう見つけるか」（シグナリング）ですが、ブラウザには LAN 上の機器を探す API がありません。そこで BrowseCAM は **QR コードを人間の手で運ぶ通信路として使います**。接続情報を圧縮して QR に載せ、往復させるだけで、仲介サーバーが一切不要になります。

GitHub Pages が配るのは HTML/CSS/JS だけです。ページを開いたあとは、あなたの端末同士で完結します。

---

## ローカル限定である仕組み

「同じ Wi-Fi 内だけ」は設定やお願いではなく、**構造的に**そうなっています。

BrowseCAM はすべての接続を `iceServers: []`（STUN も TURN も無し）で作ります。外部サーバーの助けが無いと、ブラウザは自分の**プライベート IP** か **mDNS 名（`xxxx.local`）**しか相手に伝えられません。どちらもルーターを越えられないため、**インターネット経由の接続は成立しようがありません**。

さらに、受け取った接続情報は使う前に検証します。プライベート IP 以外の候補や、中継（relay / srflx）を含むコードは**その場で拒否**します。細工した QR を読まされても、外部に接続が張られることはありません。

| 対策 | 内容 |
|---|---|
| **STUN/TURN 不使用** | 外に出る経路そのものが作られない |
| **接続情報の検証** | 公開 IP・中継候補を含むコードは拒否（[`src/lib/sdp.ts`](src/lib/sdp.ts)） |
| **セッション ID 照合** | 別のペアリングの古いコードを流用できない |
| **入力の厳格な検証** | 制御メッセージは既知の型・範囲のみ受理（[`src/lib/control.ts`](src/lib/control.ts)） |
| **フラグメント経由** | 接続情報は URL の `#` 以降に載るため、サーバーには送信されない |
| **外部通信ゼロ** | CDN も解析タグも無し。ビルド成果物は自己完結 |
| **音声を扱わない** | `getUserMedia` は常に `audio: false` |
| **コードの有効期限** | ペアリングコードは 10 分で失効。撮影された QR を後日使い回せません |
| **展開爆弾への耐性** | 圧縮コードの展開は 128KB で打ち切り。1バイトも余分にバッファしません |
| **サイズ上限** | コード長・SDP長・候補数・制御メッセージ長をすべて上限付きで処理 |
| **保存値の検証** | localStorage の値は型だけでなく**取りうる値**まで検証。未知のテーマ名などは破棄 |
| **プロトタイプ汚染対策** | `__proto__` 等のキーは自前プロパティ判定で遮断 |
| **競合状態の封じ込め** | カメラ取得・ペアリング・スキャンの多重起動を直列化し、ストリームの取り残しを防止 |

⚠️ 同じ Wi-Fi 上の人に QR を見られると、その人も接続できます。QR は共有相手にだけ見せてください。

---

## 機能

| | |
|---|---|
| 🎥 **開くだけで参加** | QR から開いた端末は自動でカメラとして起動します |
| 🗂 **タブでカメラ切替** | 全カメラのグリッド表示と、1台ごとの拡大表示 |
| 🎨 **テーマ5色＋ライト/ダーク** | オーシャン / フォレスト / サンセット / バイオレット / モノクロ |
| 📱 **レスポンシブ** | スマホ・タブレット・PC 対応。タッチ操作は 44px 以上 |
| 🌐 **日英対応** | 既定は日本語。ワンタップで切替、設定は端末に保存 |
| 🕹 **カメラ操作** | 一時停止/再開、内外カメラ切替、ライト、解像度、フレームレート、画質 |
| 🔭 **視聴側の操作** | デジタルズーム、左右反転、静止画保存、全画面、遠隔操作 |
| 🧠 **動体検知** | ブラウザ内で完結。映像は外に出ません |
| ✅ **テスト 1,299 件** | ファジング・敵対的入力・競合状態・全網羅マトリクスを含む（カバレッジ 95.7%） |

---

## カメラ操作

### 自分の端末（カメラ側）

| 操作 | 説明 |
|---|---|
| カメラを開始 / 停止 | 配信の開始・終了 |
| 一時停止 / 再開 | 接続は保ったまま映像だけ止める（トラックを無効化） |
| カメラを切り替え | 内側（インカメラ）と外側（背面カメラ）を切替。接続は張り直さずトラックだけ差し替えます |
| ライト | 対応端末でトーチを点灯 |
| 使用するカメラ | 複数カメラがある端末で個別に選択 |
| 名前 | モニター側の一覧に表示される名前 |

### モニター側

| 操作 | 説明 |
|---|---|
| デジタルズーム | 1x / 1.5x / 2x / 3x |
| 左右反転 | 鏡像表示の切替 |
| 静止画を保存 | 表示中のフレームを JPEG でダウンロード |
| 全画面 | 対応ブラウザで全画面表示 |
| 遠隔一時停止 / 再開 | 相手のカメラを操作 |
| 遠隔カメラ切替・ライト | 相手の内外カメラ切替、トーチ点灯 |
| カメラを外す | 接続を切って一覧から削除 |

遠隔操作は WebRTC のデータチャネル経由で、映像と同じ P2P 接続の中を通ります。

---

## 動体検知

設定パネルから オン / オフ を切り替えられます（既定はオン）。

各カメラの映像を 0.4 秒ごとに 32×32 のグレースケールに縮小し、前のフレームとの差分を取ります。検知するとサイドパネルに時刻・カメラ名・強度が出ます。**処理はすべてモニター端末のブラウザ内**で、映像はどこにも送られません。

### 独自の検出器を追加する

`FrameAnalyzer` を実装するだけです。フレームは既に縮小済みのグレースケールなので、TensorFlow.js や ONNX Runtime Web に渡す形に reshape するのも一手間です。

```ts
// src/lib/analysis/person.ts
import * as tf from '@tensorflow/tfjs';
import { BaseAnalyzer, makeEvent, type GrayFrame } from './types';
import type { AnalysisEvent } from '../types';

export class PersonDetector extends BaseAnalyzer {
  readonly name = 'person';

  constructor(private model: tf.GraphModel) {
    super();
  }

  analyze(cameraId: string, frame: GrayFrame, at: number): AnalysisEvent[] {
    const input = tf.tensor(Array.from(frame.data), [1, frame.height, frame.width, 1]);
    const score = (this.model.predict(input) as tf.Tensor).dataSync()[0];
    input.dispose();
    return score > 0.6 ? [makeEvent(cameraId, 'person', score, at, { method: this.name })] : [];
  }
}
```

1. [`src/lib/analysis/pipeline.ts`](src/lib/analysis/pipeline.ts) の `buildAnalyzer()` に分岐を追加
2. 同ファイルの `ANALYSIS_MODES` にモード名を追加
3. [`src/i18n/ja.ts`](src/i18n/ja.ts) と [`src/i18n/en.ts`](src/i18n/en.ts) にラベルを追加

`AnalysisPipeline` がカメラごとの実行間隔（0.4秒）とクールダウン（3秒）を管理し、検出器が例外を投げても映像は止まりません。

---

## 自分でホストする

GitHub Pages に置く場合:

1. このリポジトリをフォーク
2. Settings → Pages → Source を **GitHub Actions** に設定
3. `main` に push すると [`.github/workflows/ci.yml`](.github/workflows/ci.yml) が自動でデプロイします

ビルド成果物は完全に静的で、相対パス（`base: './'`）なのでサブディレクトリでも動きます。ローカルの静的サーバーや社内サーバーに置いても構いませんが、**HTTPS が必要**です（カメラ API がセキュアコンテキストを要求するため）。GitHub Pages は自動的に HTTPS です。

---

## 開発

```bash
npm ci
```

```bash
npm run dev
```

`https://localhost:5173` ではなく `http://localhost:5173` で開きます。`localhost` は例外的にセキュアコンテキスト扱いなので、カメラは動きます。ただし別の端末から `http://192.168.x.x:5173` で開くとカメラは使えません（HTTPS が必要）。実機での確認は Pages にデプロイしたものを使うのが簡単です。

### 構成

```
BrowseCAM/
├── src/
│   ├── lib/
│   │   ├── peer.ts        # RTCPeerConnection ラッパー（ローカル限定設定）
│   │   ├── sdp.ts         # 接続情報の検証・圧縮（ローカル限定の要）
│   │   ├── pairing.ts     # QR に載せる封筒の組み立てと検証
│   │   ├── codec.ts       # deflate + base64url
│   │   ├── control.ts     # データチャネルのメッセージ定義
│   │   ├── camera.ts      # getUserMedia とカメラ操作
│   │   ├── qr.ts          # QR の生成と読み取り
│   │   └── analysis/      # 動体検知（拡張ポイント）
│   ├── hooks/
│   │   ├── useMonitor.ts        # モニター側：複数カメラの管理
│   │   ├── useCameraSession.ts  # カメラ側：配信と遠隔操作
│   │   ├── useQrScanner.ts      # QR 読み取り
│   │   └── useMotionWatch.ts    # 検知のサンプリング
│   ├── components/        # UI
│   ├── i18n/              # 日英辞書
│   └── theme/             # テーマパレット
├── tests/                 # Vitest（1,299 件）
│   ├── fuzz.test.ts       # 乱数入力に対するパーサーの不変条件
│   ├── security.test.ts   # README の保証に対する敵対的検証
│   ├── concurrency.test.ts# 多重タップ・途中キャンセルなどの競合
│   └── matrix.test.ts     # 全キー・全テーマ・全プリセットの網羅
└── .github/workflows/ci.yml
```

### テスト

```bash
npm run coverage
```

1,299 件・カバレッジ 95.7%。内訳:

| 種別 | 内容 |
|---|---|
| **ファジング** | シード固定の疑似乱数で全パーサーに乱数入力を投入。「宣言した例外型で失敗するか、正しい形の値を返すか」の不変条件を検証 |
| **敵対的入力** | README の保証ごとに攻撃を試行：公開 IP の混入、中継候補、展開爆弾、有効期限切れ、プロトタイプ汚染、値の偽装 |
| **競合状態** | ボタン多重タップ、途中キャンセル、ハンドシェイク中のアンマウント、stop 中の getUserMedia 完了 |
| **網羅マトリクス** | 全翻訳キー × 2言語、全テーマ × 2スキーム × 全トークン、全解像度、全リモート操作、全エラー種別 |
| **単体** | ペアリング、SDP 検証、圧縮、WebRTC、カメラ制御、QR、動体検知、保存 |
| **UI** | 全コンポーネント、キーボード操作、日英切替、テーマ切替 |
| **E2E** | モニターの招待 → カメラの応答 → 検証まで通しで確認 |

ファジングは xorshift32 の固定シードなので、失敗はテスト名から必ず再現できます。

---

## トラブルシューティング

| 症状 | 原因と対処 |
|---|---|
| **スマホでカメラが起動しない** | HTTPS でないページを開いています。GitHub Pages の URL（`https://`）を使ってください |
| **「カメラの使用が許可されていません」** | ブラウザのサイト設定でカメラをブロックしています。設定から許可してください |
| **QR が読み取れない** | 画面の明るさを上げ、20〜30cm まで近づけてください。設定で解像度を下げると QR も小さくなります |
| **「同じネットワーク外への接続が含まれています」** | VPN が有効だと外部経由の経路が混ざります。VPN を切ってください |
| **接続が「接続中…」のまま** | 2台が別のネットワークにいます（ゲスト Wi-Fi の分離機能など）。同じ SSID・同じセグメントに揃えてください |
| **PC のカメラで応答 QR を読めない** | 「カメラが使えない場合は貼り付け」でコードを直接渡してください |
| **再読み込みしたら切れた** | 仕様です。P2P 接続はページを離れると切れるため、再ペアリングが必要です |

---

## 既知の制限

- **音声には対応していません。** 映像のみです。
- **録画機能はありません。** 静止画のダウンロードのみ可能です。
- **ページを再読み込みすると再ペアリングが必要です。** シグナリングサーバーが無い以上、接続情報を毎回作り直す必要があるためです。
- **モニター1台につきカメラ8台まで。** ブラウザが同時に維持できる接続数の現実的な上限です。
- **同じカメラを2台のモニターで見るには、それぞれとペアリングが必要です。**

---

## English

**Surveillance cameras that work only inside your own Wi-Fi. No install, no server.**

Open the GitHub Pages URL, make a laptop the *monitor* and a phone a *camera*, and scan a QR code. Video flows directly between the devices and never reaches any server.

**➡️ [https://your-org.github.io/BrowseCAM/](https://your-org.github.io/BrowseCAM/)**

### Three steps

1. Open the page on a laptop and choose **Use as monitor**.
2. Press **Add a camera** — a QR code appears.
3. Scan it with the phone's own camera app. BrowseCAM opens, the camera starts, and the phone shows a reply code. Hold that up to the laptop's webcam to finish.

Repeat with another phone to add another camera (up to 8).

> **No webcam on the monitor?** Open "No camera here? Paste instead" and paste the code the phone offers to copy.

### Why there is no server

Video travels peer-to-peer over WebRTC. The hard part is *introducing* the peers, and browsers expose no API for discovering devices on a LAN. BrowseCAM therefore uses **a QR code as the signalling channel** — the connection details are compressed into a code a human carries across, so no broker is needed. GitHub Pages only ever serves static files.

### Why it cannot leave your network

Every connection is created with `iceServers: []` — no STUN, no TURN. Without an external helper, the browser can only offer its **private address** or an **mDNS `.local` name**, neither of which survives a router. A connection across the internet cannot form.

Incoming pairing codes are verified before use: anything containing a public address or a relay/reflexive candidate is **rejected outright**, so a doctored QR cannot open a path off the LAN. See [`src/lib/sdp.ts`](src/lib/sdp.ts).

Codes also expire after ten minutes, decompression is capped at 128 KB so a compression bomb cannot exhaust memory, every length is bounded, and stored preferences are validated by value rather than by type.

⚠️ Anyone on the same Wi-Fi who sees the QR code can connect. Show it only to people you mean to share with.

### Features

Auto-join by scanning · tabbed camera switching · five themes with light/dark · responsive for phone and desktop · Japanese and English · pause/resume, front/back switching, torch, resolution, frame rate and quality · digital zoom, mirroring, stills, fullscreen and remote control · in-browser motion detection · 1,299 tests.

### Camera controls

The camera device can start/stop, pause (which disables the track without dropping the link), flip between front and rear cameras (swapping the track rather than renegotiating), toggle the torch, pick a specific device, and set a display name. The monitor can zoom, mirror, save a still, go fullscreen, and remotely pause, flip or light up any paired camera over the WebRTC data channel.

### Motion detection

Each camera's video is downscaled to a 32×32 grayscale frame every 0.4 seconds and compared against the previous one. Detections appear in the side panel. **Everything runs inside the monitor's browser** — no video is uploaded. To add a real detector, implement `FrameAnalyzer` (see the Japanese section above for a TensorFlow.js sketch) and register it in [`src/lib/analysis/pipeline.ts`](src/lib/analysis/pipeline.ts).

### Hosting it yourself

Fork the repository, set Settings → Pages → Source to **GitHub Actions**, and push to `main`. The build is fully static with relative asset paths, so it also works from a subdirectory or any static host — as long as it serves **HTTPS**, which the camera API requires.

### Development

```bash
npm ci && npm run dev
```

`npm run coverage` runs the 1,299-test suite (95.7% coverage): seeded fuzzing of every parser, adversarial tests for each guarantee the README makes, concurrency tests for double-taps and mid-handshake cancellation, exhaustive matrices over translations/themes/presets, plus unit, component and end-to-end coverage.

### Known limitations

No audio. No recording (stills only). Reloading the page requires re-pairing, because without a signalling server the connection details must be rebuilt. Eight cameras per monitor. Watching one camera from two monitors requires pairing with each.

---

## ライセンス / License

[MIT](LICENSE)
