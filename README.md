# BrowseCAM

**同じ Wi-Fi ネットワーク内の端末だけで使える、ブラウザ監視カメラ。**

アプリのインストールは不要です。スマホや PC でページを開くだけで、その端末は自動的にカメラとして参加し、同じネットワークの他の端末から映像を見られるようになります。

[English README](README.en.md)

---

## 目次

- [特長](#特長)
- [動作の仕組み](#動作の仕組み)
- [クイックスタート](#クイックスタート)
- [HTTPS が必要な理由](#https-が必要な理由)
- [使い方](#使い方)
- [設定項目](#設定項目)
- [セキュリティ](#セキュリティ)
- [解析機能の拡張](#解析機能の拡張)
- [開発](#開発)
- [テスト](#テスト)
- [CI / CD](#ci--cd)
- [Docker](#docker)
- [トラブルシューティング](#トラブルシューティング)
- [ライセンス](#ライセンス)

---

## 特長

| | |
|---|---|
| 🎥 **アクセスするだけで参加** | ページを開くと自動でカメラとして参加します（設定で無効化可） |
| 🗂 **タブでカメラ切替** | 全カメラのグリッド表示と、1台ごとの拡大表示をタブで切り替え |
| 🎨 **テーマカラー5種＋ライト/ダーク** | オーシャン / フォレスト / サンセット / バイオレット / モノクロ。端末設定への追従も可能 |
| 📱 **レスポンシブ** | スマホ・タブレット・PC のすべてで最適化。タッチ操作は 44px 以上のターゲット |
| 🌐 **日英対応** | 既定は日本語。ワンタップで英語に切替（設定は端末に保存） |
| 🔒 **ローカルネットワーク限定** | RFC1918 / ループバック / リンクローカル以外からの接続は HTTP も WebSocket も遮断 |
| 🕹 **一般的なカメラ操作** | 一時停止・再開、内外カメラ切替、ライト（トーチ）、解像度、フレームレート、画質、静止画保存、全画面、デジタルズーム、左右反転 |
| 🧠 **解析の拡張ポイント** | 全フレームが Python サーバーを通るため、動体検知や物体検出を後から差し込める |
| ✅ **テスト網羅** | バックエンド 258 件（pytest）／フロントエンド 266 件（Vitest）＋ E2E スモークテスト |

---

## 動作の仕組み

```
 ┌────────────┐   JPEG フレーム    ┌──────────────────┐   JPEG フレーム   ┌────────────┐
 │  カメラ端末  │ ══════════════▶  │  BrowseCAM ハブ    │ ══════════════▶ │  視聴端末    │
 │ (ブラウザ)   │   WebSocket      │  (Python/FastAPI) │   WebSocket     │ (ブラウザ)   │
 └────────────┘                   │                  │                 └────────────┘
        ▲                         │  ┌────────────┐  │
        │      制御メッセージ (JSON)  │  │ 解析パイプ   │  │
        └─────────────────────────│  │ ライン      │  │
                                  │  └────────────┘  │
                                  └──────────────────┘
```

カメラ端末は `getUserMedia` で取得した映像を `<canvas>` 経由で JPEG に変換し、WebSocket でサーバーに送ります。サーバーは各フレームに送信元 ID の 3 バイトヘッダーを付けて視聴者へ中継します。

**なぜ WebRTC ではないのか**: WebRTC は端末間の P2P 通信なので、サーバーは映像の中身を一切見られません。BrowseCAM は「将来的に画面検知・解析機能を入れたい」という要件を満たすため、あえて全フレームがサーバーを通る方式にしています。これにより OpenCV / NumPy / PyTorch などをそのまま解析パイプラインに差し込めます。

### プロトコル

| 種別 | 内容 |
|---|---|
| テキストフレーム | JSON 制御メッセージ（`welcome` / `roster` / `status` / `subscribe` / `command` / `audience` / `analysis` / `ping` / `pong` / `error`） |
| バイナリフレーム | `[0xBC][version][idLen][peerId][JPEG本体]` — オーバーヘッドは 20 バイト前後 |

---

## クイックスタート

### 必要なもの

- Python 3.11 以上
- Node.js 20 以上（Web UI をビルドする場合のみ）

### 1. セットアップ

```bash
git clone https://github.com/your-org/BrowseCAM.git
```

```bash
cd BrowseCAM/frontend && npm ci && npm run build
```

```bash
cd ../backend && pip install -e ".[tls,analysis]"
```

`npm run build` は Web UI を `backend/browsecam/static/` に出力します。Python 側はそこを自動的に配信します。

### 2. 起動

```bash
browsecam --tls --passphrase あなたの合言葉
```

初回起動時に自己署名証明書を `~/.browsecam/` に生成し、アクセス URL を表示します。

```
  BrowseCAM 1.0.0
  ----------------------------------------------
  https://localhost:8443/
  https://192.168.1.20:8443/
  ----------------------------------------------
  LAN filter : 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, ...
  Auth       : passphrase
  TLS        : on
  Analysis   : off
  Limits     : 8 cameras / 24 viewers / 15 fps
```

### 3. 各端末からアクセス

同じ Wi-Fi につながったスマホ・PC のブラウザで `https://192.168.1.20:8443/` を開きます。自己署名証明書のため初回は警告が出ますが、「詳細設定」→「アクセスする」で進めます（端末ごとに一度だけ）。

カメラの使用許可を出すと、その端末は自動的にカメラとして参加します。

---

## HTTPS が必要な理由

ブラウザの `getUserMedia`（カメラ取得 API）は **セキュアコンテキストでしか動きません**。`http://localhost` は例外として許可されますが、`http://192.168.1.20` は許可されません。

つまり **HTTP のままだと、サーバーを動かしている PC 本体からしかカメラを使えません**。スマホをカメラにするには HTTPS が必須です。`--tls` を付けて起動してください。

正式な証明書を使う場合:

```bash
browsecam --cert /path/to/fullchain.pem --key /path/to/privkey.pem
```

[mkcert](https://github.com/FiloSottile/mkcert) を使うと、端末に信頼済みのローカル CA を入れられるため警告画面を回避できます。

---

## 使い方

### 画面構成

- **上部バー** — 接続状態、カメラ台数・視聴者数、言語切替（JA/EN）、設定
- **タブ** — 「すべて」（グリッド表示）＋ カメラごとのタブ。矢印キー / Home / End でも移動できます
- **メイン** — 選択中のカメラ映像、またはグリッド
- **サイドパネル** — 自分のカメラ操作、検知イベントの履歴

### カメラ操作（自分の端末）

| 操作 | 説明 |
|---|---|
| カメラに参加 / 配信を停止 | 配信の開始・終了 |
| 一時停止 / 再開 | 接続は保ったままフレーム送信を止める |
| カメラを切り替え | 内側（インカメラ）と外側（背面カメラ）を切替 |
| ライト | 対応端末でトーチを点灯（`MediaStreamTrack` の capabilities を確認して表示） |
| 使用するカメラ | 複数カメラがある端末で個別に選択 |
| 解像度 / フレームレート / 画質 | 設定パネルから調整。サーバー上限を超える値は選べません |

### 視聴側の操作

| 操作 | 説明 |
|---|---|
| デジタルズーム | 1x / 1.5x / 2x / 3x |
| 左右反転 | 鏡像表示の切替 |
| 静止画を保存 | 表示中のフレームを JPEG でダウンロード |
| 全画面 | 対応ブラウザで全画面表示 |
| リモート一時停止 / 再開 | 相手のカメラを遠隔で制御（`BROWSECAM_ALLOW_REMOTE_CONTROL=false` で無効化可能） |
| リモートライト | 相手のカメラのトーチを遠隔で点灯 |

### テーマと言語

設定パネルからテーマ 5 色、ライト / ダーク / 端末に合わせる、日本語 / English を選べます。選択内容は `localStorage` に保存され、次回以降も維持されます。

---

## 設定項目

環境変数（`BROWSECAM_` 接頭辞）または CLI オプションで設定します。CLI が環境変数より優先されます。詳細は [`.env.example`](.env.example) を参照してください。

### 主な CLI オプション

```
browsecam --help

  --host HOST            バインドアドレス（既定 0.0.0.0）
  --port PORT            ポート（既定 8443）
  --passphrase PASS      合言葉を設定
  --no-auth              合言葉なしで起動（ネットワーク制限は有効のまま）
  --tls                  HTTPS で起動（証明書がなければ自動生成）
  --cert / --key         証明書と秘密鍵のパス
  --analysis {off,size,pixel}   解析モード
  --max-fps N            サーバー側のフレームレート上限
  --static DIR           Web UI のディレクトリ
  --log-level LEVEL      ログレベル
```

### 主な環境変数

| 変数 | 既定値 | 説明 |
|---|---|---|
| `BROWSECAM_PASSPHRASE` | （空） | 合言葉。空ならログイン不要 |
| `BROWSECAM_SECRET_KEY` | ランダム生成 | セッション署名鍵。再起動をまたいでログインを維持したい場合に設定 |
| `BROWSECAM_ALLOWED_CIDRS` | RFC1918 等すべて | 接続を許可するネットワーク。例 `192.168.1.0/24` |
| `BROWSECAM_MAX_FPS` | `15` | サーバー側の受信フレームレート上限 |
| `BROWSECAM_MAX_FRAME_BYTES` | `524288` | 1 フレームの最大サイズ |
| `BROWSECAM_MAX_CAMERAS` | `8` | 同時カメラ数の上限 |
| `BROWSECAM_MAX_VIEWERS` | `24` | 同時視聴者数の上限 |
| `BROWSECAM_MAX_CONNECTIONS_PER_IP` | `6` | 1 端末あたりの接続数上限 |
| `BROWSECAM_ALLOW_REMOTE_CONTROL` | `true` | 視聴者からカメラへの遠隔操作の可否 |
| `BROWSECAM_ANALYSIS` | `off` | 解析モード（`off` / `size` / `pixel`） |
| `BROWSECAM_TRUST_FORWARDED_FOR` | `false` | リバースプロキシ配下でのみ `true` にする |

---

## セキュリティ

BrowseCAM は「家庭内 LAN で気軽に使えること」と「うっかり外部公開しないこと」の両立を目指しています。

### 実装済みの対策

| 対策 | 内容 |
|---|---|
| **ネットワークフィルタ** | クライアント IP がプライベート範囲外なら HTTP も WebSocket も拒否。ASGI 層で処理するため、両方が確実に守られます |
| **`X-Forwarded-For` の非信頼** | 既定では無視します。信頼するとヘッダー偽装だけでフィルタを突破できてしまうためです |
| **オリジンチェック** | WebSocket は CORS の対象外なので、`Origin` と `Host` の一致を独自に検証します。これがないと、利用者が開いた任意の Web ページからカメラハブへ接続できてしまいます |
| **合言葉認証** | HMAC-SHA256 署名付きセッショントークン。Cookie は `HttpOnly` / `SameSite=Strict` / `Secure` |
| **総当たり対策** | ログイン試行を IP ごとにレート制限（既定 5 分間に 10 回） |
| **タイミング攻撃対策** | 合言葉と署名の比較は `hmac.compare_digest` を使用 |
| **セキュリティヘッダー** | CSP（`default-src 'self'`、外部リソース完全禁止）、`X-Frame-Options: DENY`、`nosniff`、`Referrer-Policy: no-referrer`、`Permissions-Policy` |
| **入力検証** | 全メッセージを Pydantic で検証。未知のフィールドは拒否。JPEG マジックナンバーを確認してから中継 |
| **リソース制限** | フレームサイズ・レート、カメラ数、視聴者数、IP ごとの接続数、アイドルタイムアウト（90 秒） |
| **パストラバーサル対策** | 静的ファイル配信は `static_dir` 配下に実体があるファイルのみ |
| **攻撃面の削減** | Swagger UI / ReDoc / OpenAPI スキーマは無効化。CDN 依存ゼロ |
| **非 root 実行** | Docker イメージは UID 10001 の専用ユーザーで動作。`read_only` ルートファイルシステム対応 |

### 運用上の注意

- ⚠️ **ルーターでポートフォワードしないでください。** BrowseCAM はインターネット公開を想定していません。
- 合言葉を設定しない場合、同じ Wi-Fi につながっている人は誰でも映像を見られます。ゲスト Wi-Fi や共用ネットワークでは必ず `--passphrase` を設定してください。
- `BROWSECAM_SECRET_KEY` を設定しないと、再起動のたびに全員がログアウトされます。
- 音声は一切扱いません（`getUserMedia` は `audio: false` で呼び出しています）。

---

## 解析機能の拡張

全フレームがサーバーを通るため、解析処理は差し替えるだけで組み込めます。

### 現在の実装

| モード | 依存 | 内容 |
|---|---|---|
| `off` | — | 解析なし（既定） |
| `size` | なし | JPEG の圧縮後サイズの変動から動きを推定。追加依存ゼロで常に使えます |
| `pixel` | Pillow | 32×32 のグレースケールに縮小してフレーム間差分を取る古典的な動体検知 |

```bash
browsecam --tls --analysis pixel
```

検知されるとサイドパネルの「検知イベント」に時刻・カメラ名・強度が表示されます。

### 独自の検出器を追加する

`FrameAnalyzer` プロトコルを実装し、レジストリに登録するだけです。

```python
# backend/browsecam/analysis/person.py
import cv2
import numpy as np
from .base import AnalysisEvent, BaseAnalyzer


class PersonDetector(BaseAnalyzer):
    name = "person"

    def __init__(self, threshold: float = 0.5) -> None:
        super().__init__()
        self.threshold = threshold
        self.hog = cv2.HOGDescriptor()
        self.hog.setSVMDetector(cv2.HOGDescriptor_getDefaultPeopleDetector())

    def analyze(self, camera_id: str, payload: bytes, *, at: float) -> list[AnalysisEvent]:
        image = cv2.imdecode(np.frombuffer(payload, np.uint8), cv2.IMREAD_COLOR)
        boxes, weights = self.hog.detectMultiScale(image)
        if len(boxes) == 0:
            return []
        return [
            AnalysisEvent(
                camera_id=camera_id,
                kind="person",
                score=float(max(weights)),
                at=at,
                detail={"count": len(boxes), "boxes": boxes.tolist()},
            )
        ]
```

1. `browsecam/analysis/__init__.py` の `ANALYZERS` に登録する
2. `browsecam/analysis/pipeline.py` の `build_analyzer()` に分岐を追加する
3. `browsecam/config.py` の `ANALYSIS_MODES` にモード名を追加する

イベントは自動的に全クライアントへ `analysis` メッセージとして配信され、UI の検知イベント一覧に表示されます。

`AnalysisPipeline` はカメラごとに解析間隔（既定 0.5 秒）とクールダウン（3 秒）を管理するため、重い検出器でも映像中継のレイテンシに影響しません。検出器が例外を投げても映像は止まりません。

---

## 開発

### ディレクトリ構成

```
BrowseCAM/
├── backend/
│   ├── browsecam/
│   │   ├── app.py           # アプリケーションファクトリ
│   │   ├── cli.py           # CLI エントリポイント
│   │   ├── config.py        # 環境変数からの設定読み込み
│   │   ├── security.py      # IP判定・トークン・レート制限・ヘッダー
│   │   ├── middleware.py    # LAN/Origin ガード（ASGI レベル）
│   │   ├── protocol.py      # ワイヤプロトコル（バイナリ＋JSON）
│   │   ├── hub.py           # ピア管理とフレーム中継
│   │   ├── net.py           # ローカル IP 検出
│   │   ├── tls.py           # 自己署名証明書の生成
│   │   ├── routes/          # HTTP API と WebSocket
│   │   └── analysis/        # 解析パイプライン
│   └── tests/               # pytest（258 件）
├── frontend/
│   ├── src/
│   │   ├── lib/             # プロトコル・通信・キャプチャ・保存
│   │   ├── hooks/           # React フック
│   │   ├── components/      # UI コンポーネント
│   │   ├── i18n/            # 日英辞書
│   │   └── theme/           # テーマパレット
│   └── tests/               # Vitest（266 件）
├── scripts/smoke_test.py    # E2E スモークテスト
└── .github/workflows/ci.yml
```

### 開発サーバー

2 つのターミナルで:

```bash
cd backend && python -m browsecam --no-auth --port 8443
```

```bash
cd frontend && npm run dev
```

Vite の開発サーバー（`http://localhost:5173`）が `/api` と `/ws` をバックエンドへプロキシします。バックエンドの向き先は `BROWSECAM_DEV_BACKEND` で変更できます。

---

## テスト

### バックエンド

```bash
cd backend && pytest --cov=browsecam --cov-report=term-missing
```

258 件のテストがカバーする範囲:

- 設定の読み込みと不正値の拒否
- IP 判定、セッショントークンの署名・改ざん・期限切れ、レート制限、フレームスロットル
- バイナリプロトコルのエンコード / デコードと不正入力
- ハブのピア管理、上限、フレーム中継、購読フィルタ、コマンドルーティング
- 解析パイプラインの間引き・クールダウン・例外耐性
- HTTP API（認証、レート制限、セキュリティヘッダー）
- WebSocket（ハンドシェイク、認証、容量制限、映像中継、制御メッセージ、不正入力）
- ミドルウェア（LAN 遮断、Origin 遮断、ヘッダー付与）
- CLI と TLS 証明書生成

### フロントエンド

```bash
cd frontend && npm run coverage
```

266 件のテストがカバーする範囲:

- バイナリプロトコルの往復と異常系
- 辞書の日英キー整合性・プレースホルダー一致・フォールバック
- テーマパレットの適用と CSS 変数生成
- キャプチャ設定のクランプと `getUserMedia` 制約の構築
- WebSocket クライアント（状態遷移、再接続バックオフ、致命的クローズ、ping）
- フレームストア（オブジェクト URL のリーク防止）
- カメラパブリッシャー（開始・停止・トーチ・スナップショット・エラー分類）
- React フック（設定永続化、ハブ接続、カメラ共有、リモートコマンド）
- 各コンポーネントとアプリ全体の統合動作

### E2E

```bash
python scripts/smoke_test.py
```

実サーバーを起動し、カメラ→サーバー→視聴者のフレーム中継を検証します。

---

## CI / CD

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) が以下を実行します。

| ジョブ | 内容 |
|---|---|
| `backend` | Python 3.11 / 3.12（Ubuntu）＋ 3.12（Windows）で ruff / mypy / pytest |
| `frontend` | Node 20 / 22 で型チェック・Vitest・ビルド |
| `integration` | ビルド成果物を使った E2E スモークテスト |
| `security` | `pip-audit` と `npm audit` による依存関係の脆弱性チェック |
| `package` | `main` とタグで Docker イメージをビルドし GHCR へ push |
| `release` | `v*` タグで wheel をビルドし GitHub Release に添付 |

リリースするには:

```bash
git tag v1.0.0 && git push origin v1.0.0
```

---

## Docker

```bash
docker compose up -d
```

`network_mode: host` を使っているのは、ブリッジネットワークだと全クライアントが Docker のゲートウェイ IP に見えてしまい、ネットワークフィルタと IP ごとの接続数制限が意味をなさなくなるためです。

Docker Desktop（macOS / Windows）では host ネットワークが使えないため、`ports` マッピングに切り替えたうえで `BROWSECAM_ALLOWED_CIDRS` に Docker のブリッジ範囲（例 `172.17.0.0/16`）を追加してください。

証明書は事前に生成してマウントします:

```bash
browsecam --tls --no-auth --port 0 || true
```

（`~/.browsecam/` に生成された `.pem` を `./certs/` にコピーしてください）

---

## トラブルシューティング

| 症状 | 原因と対処 |
|---|---|
| **スマホでカメラが起動しない** | HTTP でアクセスしています。`--tls` を付けて `https://` でアクセスしてください |
| **「カメラの使用が許可されていません」** | ブラウザのサイト設定でカメラをブロックしています。サイト設定から許可してください |
| **他の端末からページが開けない** | ファイアウォールがポートを塞いでいます。Windows なら「受信の規則」で TCP 8443 を許可してください |
| **「このネットワークからは接続できません」** | クライアント IP がプライベート範囲外です。VPN を切るか `BROWSECAM_ALLOWED_CIDRS` を調整してください |
| **映像がカクつく** | 設定でフレームレートか解像度を下げてください。Wi-Fi の電波状況も確認を |
| **接続数の上限に達しました** | `BROWSECAM_MAX_CAMERAS` / `BROWSECAM_MAX_VIEWERS` / `BROWSECAM_MAX_CONNECTIONS_PER_IP` を調整してください |
| **再起動するたびにログアウトされる** | `BROWSECAM_SECRET_KEY` を固定値に設定してください |
| **Web UI が表示されない** | `npm run build` を実行していません。`cd frontend && npm run build` を実行してください |

---

## 既知の制限

- **音声には対応していません。** 映像のみを中継します。
- **録画機能はありません。** サーバー側にフレームは保存されません（静止画のダウンロードは可能です）。
- JPEG 中継方式のため、H.264 の WebRTC 配信に比べると同じ画質での帯域効率は劣ります。LAN 内での利用を前提とした割り切りです。

---

## ライセンス

[MIT License](LICENSE)
