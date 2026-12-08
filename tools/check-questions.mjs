// 題庫健康檢查 — 把人工查過的慣例固化成可執行檢查,未來加題/加梯次後跑一下就知道有沒有踩坑。
// 用法:node tools/check-questions.mjs   (有「錯誤」會 exit 1;「提醒」只印不擋)
import fs from 'fs';

const q = JSON.parse(fs.readFileSync('questions.json', 'utf8')).questions;
const assets = fs.readdirSync('assets').filter((f) => /\.(webp|png|jpg|jpeg)$/i.test(f));
const errors = [];
const warns = [];

// 1) 結構:選項 3 或 4 個、answer 落在選項範圍內、id 不重複
//    (台灣駕照筆試是三選一,真實題庫不見得遷就 4 選項;既有 890 題全是 4 選,不受影響)
const ids = new Set();
for (const x of q) {
  const nOpt = Array.isArray(x.options) ? x.options.length : 0;
  if (nOpt < 3 || nOpt > 4) errors.push(`${x.id}:options 要 3 或 4 個(現為 ${nOpt || '非陣列'})`);
  if (!(Number.isInteger(x.answer) && x.answer >= 0 && x.answer < nOpt)) errors.push(`${x.id}:answer 不在 0–${Math.max(nOpt - 1, 0)}(${x.answer})`);
  if (ids.has(x.id)) errors.push(`${x.id}:id 重複`);
  ids.add(x.id);
}

// 2) 圖片:壞圖 / 檔名慣例(image 必須 = assets/<id>.png)/ 孤兒圖
const withImg = q.filter((x) => x.image);
const used = new Set();
for (const x of withImg) {
  if (!fs.existsSync(x.image)) errors.push(`${x.id}:image 指到的檔不存在(${x.image})`);
  const want = `assets/${x.id}.webp`;
  if (x.image !== want) errors.push(`${x.id}:image 檔名不符慣例,應為 ${want}(現為 ${x.image})`);
  used.add(x.image.replace(/^assets\//, ''));
}
for (const f of assets) if (!used.has(f)) errors.push(`孤兒圖(沒有題目引用):assets/${f}`);

// 3) 提醒:題幹提到圖、但沒掛 image(可能漏抽圖,如歷史上的 q39);非硬錯,因有少數題沒圖也能答
const refFig = /附圖|如圖|見圖|參考圖|下圖|上圖|右圖|左圖|圖中|圖示|如下圖/;
for (const x of q) if (!x.image && refFig.test(x.question || '')) warns.push(`${x.id}:題幹提到圖卻沒掛 image — 確認是否漏抽圖`);

// 4) 提醒:中文標點 house style 為全形,偵測「中文緊鄰半形 , ; : ? !」或「半形括號夾中文」
const half = /[一-鿿][,;:!?]|[,;:!?][一-鿿]|[一-鿿]\([^()]*[一-鿿]|\([^()]*[一-鿿][^()]*\)/;
let halfCount = 0;
for (const x of q) for (const t of [x.question, x.explanation, ...(x.options || [])]) if (t && half.test(t)) { halfCount++; break; }
if (halfCount) warns.push(`${halfCount} 題有「中文緊鄰半形標點 / 半形括號夾中文」,house style 應全形(夾純英文的括號可維持半形)`);

// 4b) 反向:全形括號（）夾「純 ASCII(含英數)」應改半形()(house style:夾純英文的括號維持半形)
//     內層限定純半形可見字元 [ -~],故含中文或中文標點(如「（A、B）」)不會誤報。
const fullEng = /（[ -~]*[A-Za-z0-9][ -~]*）/;
let fullEngCount = 0;
for (const x of q) for (const t of [x.question, x.explanation, ...(x.options || [])]) if (t && fullEng.test(t)) { fullEngCount++; break; }
if (fullEngCount) warns.push(`${fullEngCount} 題有「全形（）夾純英數」,house style 應半形()(如 （Model）→ (Model))`);

// 5) 錯誤:PDF 頁首/頁尾文字被抽進題幹或選項。
//    pdftotext 會把頁尾當成同一段,於是「第 2 頁,共 15 頁」被插進句子中間,長成
//    「判斷零件表面是否存第 2 頁,共 15 頁在細微刮痕」。題目照樣顯示得出來、人不逐字讀
//    不會發現,但那題已經不能作答,所以列為錯誤而非提醒。2026-09-18 加 115-3 時踩到。
const pdfJunk = [
  [/第\s*\d+\s*頁[，,]\s*共\s*\d+\s*頁/, '頁碼頁尾'],
  [/能力鑑定【?公告試題/, '卷面頁首'],
  [/考試日期[：:]\s*\d/, '卷面頁首的考試日期'],
  [/二、程式題/, '卷面的大題標題'],
  [/回答(後續)?第\s*\d+\s*[～~]\s*\d+\s*題/, '下一個題組的共用情境'],
];
for (const x of q) {
  for (const t of [x.question, x.explanation, ...(x.options || [])]) {
    if (!t) continue;
    for (const [re, name] of pdfJunk) {
      if (re.test(t)) { errors.push(`${x.id}:題目文字裡混進 PDF ${name}(${t.match(re)[0]}) — 抽文字時沒濾乾淨`); break; }
    }
  }
}

console.log(`題數 ${q.length}|帶圖題 ${withImg.length}|assets 圖 ${assets.length}`);
if (warns.length) { console.log('\n提醒:'); warns.forEach((w) => console.log('  - ' + w)); }
if (errors.length) { console.log('\n錯誤:'); errors.forEach((e) => console.log('  ✗ ' + e)); console.log(`\n共 ${errors.length} 個錯誤`); process.exit(1); }
console.log('\n✓ 全部通過');
