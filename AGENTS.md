# AGENTS.md — 給 AI 代理 / 貢獻者的修改指南

這份是讓「你(或你的 AI agent)clone 本 repo 後,能安全地擴充、改題、改功能」的說明。
本站是**純靜態前端**(無框架、無 build),題庫是 JSON,後端只有一個選用的 Cloudflare Worker。

## 檔案地圖

| 檔案 | 作用 | 改它要注意 |
|---|---|---|
| `index.html` | 版面 + 全部 CSS(inline `<style>`)+ PWA head | 改到快取檔請 bump `sw.js` 版號 |
| `app.js` | 全部前端邏輯(ES module,vanilla JS) | DOM 操作集中在這 |
| `core.js` | 純邏輯(Leitner、計分、統計、出題優先序),**有單元測試** | 改完跑 `node core.test.mjs` |
| `core.test.mjs` | `core.js` 的測試 | 改邏輯要同步更新斷言 |
| `questions.json` | **題庫**(主要要改的就是這個) | 見下方 schema |
| `concepts.json` | 每日 AI 觀念卡池 | `{ "cards": [...] }` |
| `sw.js` | Service Worker(離線快取 + 推播顯示) | 改任何快取檔就把 `CACHE` 版號 +1 |
| `manifest.json` | PWA 安裝資訊 | |
| `assets/*.png` | 帶圖題的圖 | |
| `tools/sources.json` `tools/extract.sh` | 官方試題來源清單 + 抽文字腳本 | 加新梯次用 |
| `worker/` | Cloudflare Worker:同步 + 推播 + cron | 要自架後端才需動 |

## 題庫 schema(`questions.json`)

```jsonc
{
  "meta": {
    "title": "...",
    "note": "...",
    "defaultTimeLimitMin": 90,
    "guides": { "科目1:人工智慧基礎概論": "<學習指引PDF網址>", ... }
  },
  "questions": [
    {
      "id": "115-1-b-s1-q3",        // 唯一;慣例 <梯次>-<b初級/m中級>-s<科>-q<N>;帶圖題用 -f<N>
      "level": "初級",              // 初級 / 中級
      "round": "115年第一次",
      "subject": "科目1:人工智慧基礎概論",
      "chapter": "機器學習",         // 練習「範圍」依此分組;沒填會退回用 subject
      "topic": "監督式學習",         // 細標籤(自由),關鍵字搜尋會吃到
      "question": "題幹…",
      "options": ["A選項", "B選項", "C選項", "D選項"],  // 3 或 4 個(台灣駕照筆試那類三選一也收)
      "answer": 2,                  // 正解的 0-based 索引,要落在選項範圍內:A=0 B=1 C=2 D=3
      "explanation": "詳解…",        // 為何對 + 為何其他錯 + 概念
      "image": "assets/<id>.webp",  // 選填:帶圖題才有,檔名一律 = 題目 id(WebP lossless)
      "source": "學習指引"           // 選填:來源。缺省=歷屆考古題;"學習指引"=官方學習指引範例題(id 以 lg- 開頭、答案與解析皆官方)
    }
  ]
}
```

**加題目最小步驟**:把新物件 append 進 `questions.questions`,確認 `options` 有 3 或 4 個、`answer` 落在選項範圍內、`id` 不重複,然後:
```bash
node -e "JSON.parse(require('fs').readFileSync('questions.json'))"   # 驗 JSON 合法
node core.test.mjs                                                   # 驗邏輯沒壞
python3 -m http.server 8000                                          # 開 http://localhost:8000 看
```
- `chapter` 請沿用既有的(統計頁/範圍選單會自動多出該組);不填則以 `subject` 當範圍。
- 帶圖題:圖放 `assets/`,**檔名一律命名為 `<題目 id>.webp`**(WebP lossless,例如 `assets/114-2-m-s3-f1.webp`),`image` 欄填 `assets/<id>.webp`。看 id 就知道圖、看圖就知道哪題,別沿用原始 PDF 的圖片序號(早期 114-2 沒這樣做,踩過坑)。**不要把含「答案欄」的整頁截圖放進去**(會洩答案)——只放圖本身。
- **題幹若寫「附圖/如圖/下圖」就一定要有 `image`**(歷史教訓:q39 抽圖時漏掛,題目變成無法判讀)。加完用 `node tools/check-questions.mjs` 驗。

### 用 CLI 批次加題(推薦,別手改大 JSON)

看到別人分享一批題目時,把它們整成一個陣列檔(寬鬆格式),用內建 CLI 加入——會**自動驗證 + 配 id + 去重**:

```bash
node tools/add-questions.mjs new.json --dry-run   # 先試跑(只檢查不寫入)
node tools/add-questions.mjs new.json             # 確認沒錯再真的加
```

`new.json` 範例(`answer` 可填數字或 A/B/C/D;`id` 不用給,會自動配):
```json
[
  {
    "level": "初級", "round": "115年第二次", "subject": "科目1:人工智慧基礎概論",
    "chapter": "機器學習", "topic": "過擬合",
    "question": "下列何者最能描述過擬合?",
    "options": ["訓練與測試都差", "訓練好、測試差", "資料太少", "學習率太高"],
    "answer": "B",
    "explanation": "過擬合=過度記憶訓練資料、泛化差…"
  }
]
```
CLI 會擋掉:選項不是 3 或 4 個、answer 超出選項範圍、缺必填、題幹重複、id 撞號。全部 OK 才寫入。
**給 AI 的提示**:產 `new.json` 時,字串內不要用半形雙引號 `"`(用「」),且 `answer` 要對應官方正解。

## 常見修改

- **加一個新梯次的真題**:照 `.claude/skills/add-exam`(Claude Code 可用 `/add-exam`)的流程。**抽題請用 `tools/extract-exam.mjs`,不要自己拿 `pdftotext` 硬幹**:

  ```bash
  node tools/extract-exam.mjs '<PDF網址或檔案>' --level 初級 --round 115年第三次 \
    --subject "科目1：人工智慧基礎概論" -o new.json
  ```

  它會把三件事做完:答案取自 PDF 最左欄並用**兩支互相獨立的解析器**對過(欄位式與座標式)、題幹用原始閱讀順序重建、頁首頁尾濾乾淨。輸出的 `chapter` / `topic` / `explanation` 是空的,由你填。**對不上就直接中止,不會給你半成品。**

  **這支工具存在的理由是兩個會「靜默毀題」的坑**——都不會讓程式出錯,只會讓題目變成不能作答的樣子:

  | 坑 | 長相 | 對策 |
  |---|---|---|
  | `-layout` 行序會亂 | 題幹段落被丟到深縮排、順序跑掉,重建出來的句子似通非通 | 題幹改用**不加 `-layout`** 的原始閱讀順序;`-layout` 那份只拿最左欄答案 |
  | 頁尾插進句子中間 | 「判斷零件表面是否存**第 2 頁,共 15 頁**在細微刮痕」 | 解析階段濾掉;`check-questions.mjs` 有一條硬檢查會擋 |

  答案本身用三重驗證:欄位式(`-layout` 最左欄)、座標式(`-bbox-layout` 的 x 最左帶)、以及「段內孤立字母不是本題答案就必是下一題答案」。**`-bbox-layout` 的 y 是每頁重新算的,跨頁比 y 會假報大量不一致**(2026-09-18 為此追過一次,19 題不符全是檢查器自己的 bug)。

  **抽完仍要人工處理的三件事**(2026-12-08 加 115-2 中級時踩到):

  | 坑 | 長相 | 對策 |
  |---|---|---|
  | 題組共用情境、大題標題併進前一題的 (D) | 「[101, 102]某訂閱制服務…回答第 42～44 題」 | 切掉,情境補到該組每一題的題幹開頭(出題順序會打亂);`check-questions.mjs` 會擋 |
  | 題幹不保留換行 | 程式碼、資料表黏成一行,不能作答 | 整塊裁成圖掛 `image`;一題多張就直向拼成一張 |
  | 公式是小圖 | 「點積分數除以,再…」少了 √dₖ | `pdfimages -list` 看到很小的圖就回頭對原卷補字 |

  版面左右偏移、題號與題幹同行曾讓 `extract-exam.mjs` 漏題而不報錯,現在題數與答案欄不符會直接中止。

  帶圖題用 `pdfimages -png` 取乾淨內嵌圖;**先看尺寸分佈**,每頁尺寸都一樣的是頁首裝飾不是題目用圖(115-3 那兩份 30 張全是 1084x454 的裝飾,實際零張帶圖題)。
- **加每日觀念卡**:整理成陣列檔後 `node tools/add-concepts.mjs new.json`(自動驗證+去重);或直接 append 進 `concepts.json` 的 `cards`,每張 `{level, subject, chapter, title, body}`。

### 內建工具一覽

| 指令 / skill | 做什麼 |
|---|---|
| `node tools/add-questions.mjs <f.json> [--dry-run]` | 批次加題(驗證+配id+去重) |
| `node tools/add-concepts.mjs <f.json> [--dry-run]` | 批次加觀念卡(驗證+去重) |
| `tools/extract.sh '<pdf>' out.txt` | 官方試題 PDF 抽文字 |
| `node tools/check-resources.mjs [--write]` | 比對官方學習資源頁(試題/指引)與考試資訊頁(簡章)的 PDF 快照,有變動就產 issue 內容(GitHub Actions 每日跑);新簡章要把日期抄進 `exam-dates.json` 的 `exams` / `after` / `brochure` |
| `node tools/extract-exam.mjs <pdf> --level --round --subject -o new.json` | 官方試題 PDF 抽成題目骨架(答案雙解析器交叉驗證 + 濾頁首頁尾) |
| `node tools/check-questions.mjs` | 題庫健康檢查(圖/檔名慣例/附圖漏掛/結構/標點/**PDF 頁首頁尾殘留**),加題後跑 |
| `/add-questions`(skill) | 引導加題流程 |
| `/add-exam`(skill) | 引導加新梯次流程 |
- **改學習邏輯**:在 `core.js`——`MASTER_BOX`(連對幾次算掌握)、`nextBox`(Leitner)、`reviewPriority`(智慧複習出題優先序)。改完務必更新並跑 `core.test.mjs`。
- **改練習範圍維度**:`app.js` 的 `rangeKey()`(目前 = `chapter || subject`)。
- **自架同步/推播後端**(fork 自己用):需要自己的 Cloudflare Worker + D1 + VAPID 金鑰。
  1. `cd worker && npm i`,`wrangler d1 create ipas-quiz-sync` 把 database_id 填進 `wrangler.toml`,`wrangler d1 execute ipas-quiz-sync --remote --file schema.sql` 建表。
  2. `npx web-push generate-vapid-keys` → 公鑰填 `wrangler.toml [vars] VAPID_PUBLIC` 與 `app.js` 的 `VAPID_PUBLIC`;私鑰 `wrangler secret put VAPID_PRIVATE`。
  3. `wrangler deploy`,把 worker 網址填進 `app.js` 的 `SYNC_URL`。
  - `SYNC_URL` 留空 = 純本機(同步/推播自動停用,站仍可用)。

## 驗證(改完都跑一下)

```bash
node core.test.mjs                 # 核心邏輯
node tools/check-questions.mjs     # 題庫健康:壞圖/孤兒圖/圖檔名慣例/附圖漏掛/選項數/answer/重複id/標點全形
node -e "JSON.parse(require('fs').readFileSync('questions.json'))"   # JSON 合法
python3 -m http.server 8000        # 本機開站(fetch 需要 http,不能 file://)
```

開 PR 前讀 `.github/pull_request_template.md`,逐項自查;PR 描述照該範本填(human 走網頁會自動帶出,agent 要自己讀)。

### 慣例(加題/加梯次務必遵守,`check-questions.mjs` 會擋)

- **不要讓 PDF 的頁首頁尾混進題目文字**:`check-questions.mjs` 會把它當**錯誤**擋下來(不是提醒),因為那種題目顯示得出來卻不能作答。
- **選項數 3 或 4 個都可以**,同一份題庫可以混。既有 990 題全是 4 選;**台灣駕照筆試那類是三選一**,真實題庫不見得遷就你的 schema。`answer` 一律以選項數為準,不是寫死 0-3。
- **中文標點全形**:`,;:?` 在中文語境用全形 `,;:?`,中文外層括號用全形 `（ ）`;**夾純英文的括號維持半形**(如 `(LSTM)`、`(B)`、`P(y|x)`)。
- **圖檔名 = 題目 id**:`assets/<id>.webp`(WebP lossless,SW 會自動預載供離線),不沿用原始 PDF 圖號。
- **題幹提到圖就要有 `image`**。

## 收工前:把這次踩到的坑寫回來

**這條不是可有可無。**任務做完、測試過了,你會覺得收工了;但這次踩到而文件沒寫的坑,只要沒寫回 repo,下一個接手的 agent 會再踩一次。記在你自己的 memory 或對話裡沒有用,別人 clone 下來的 agent 讀不到。

回報完成之前,逐項問自己:

1. 這次有沒有哪一步第一次做錯、要改才過?有 → 寫進本檔對應段落(症狀長怎樣、對策是什麼)。
2. 那個錯會不會**靜默**發生(程式不報錯、只是結果不對)?會 → 加一條硬檢查進 `tools/check-questions.mjs` 或 `core.test.mjs`,並做負控制:故意注入那個錯,確認它真的擋得下來。
3. 那個步驟會不會重複做(例如每一梯次都要抽 PDF)?會 → 固化成 `tools/` 裡的腳本,本檔改成「用這支,不要自己硬幹」。

三項都是「沒有」就不用寫。寫了的話,在 PR 描述或回報裡列出補了哪幾條。

實例:9/18 加 115-3 梯次(#43)時踩到 PDF 頁尾混進題幹、`-layout` 行序錯亂,當下修好卻沒寫回;三天後才另開 #44 固化成 `extract-exam.mjs` 與 `check-questions.mjs` 第 5 項。這條規則就是要讓那一步在同一次做完。

## 禁區 / 注意

- **別 commit**:`worker/node_modules/`、`worker/.wrangler/`、任何金鑰私鑰(私鑰只放 `wrangler secret`)。
- **改到被快取的檔**(index/app/core/questions/concepts/icon…)就把 `sw.js` 的 `CACHE` 版號 +1,否則使用者拿到舊版。
- **答案以官方為準**:`answer` 取自官方公告試題答案,不要憑感覺改。`explanation` 是本站原創。
- **版權**:題幹是 iPAS 官方公告試題(著作權屬官方);程式碼 MIT。對外散布前自行確認。
- AI 寫 JSON 時**別在字串裡用半形雙引號 `"`**,要引用改用「」,否則破壞 JSON。
