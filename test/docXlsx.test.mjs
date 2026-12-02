// 見積書・発注書・価格改定の Excel 保存のテスト。
//
// このアプリは単一HTMLのため import できない。写しを置くと本体を直したときにずれるので、
// src/index.html から帳票の関数（印刷の HTML と Excel）をそのまま取り出して動かす。
// 発注書・価格改定は zip を作らず（zipSync を差し替え）、xlsx の中の XML をそのまま調べる。
//
// 御見積書（見積書作成）は 2026-12-02 から、特定福祉用具の「販売見積書」と同じ形の部品 taiyo-estimate.js（window.TaiyoEstimate）で
// 印刷・PDF・Excel にする。アプリが作るのは見積書の中身（buildQuoteEstimateDoc）だけなので、その中身と、部品が書く Excel の答え
// （税抜の合計・消費税・御見積合計）が、これまでの御見積書・画面の計算（数量×単価の合計、消費税はその10%の切り捨て）と同じことを確かめる。

import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import zlib from 'node:zlib'

const src = fs.readFileSync(new URL('../src/index.html', import.meta.url), 'utf8')
const code = src.slice(src.indexOf('const yen = '), src.indexOf('function Segmented('))
const { buildDocXlsx, buildQuoteEstimateDoc, buildPriceRevisionXlsx, buildPriceRevisionHtml } = new Function('zipSync', 'strToU8',
  code + '\nreturn { buildDocXlsx, buildQuoteEstimateDoc, buildPriceRevisionXlsx, buildPriceRevisionHtml }')(
  (files) => files, // zip にせず、パート名 → XML の文字列のまま返す
  (s) => s,
)

// 御見積書の部品（リポジトリ直下の taiyo-estimate.js。ブラウザでは <script src> で読む）を Node で動かす。
// 中の React（紙を描く所）が MessageChannel を開いたままにして node --test が終わらなくなるので、何も持たない代わりを渡す
const kitCode = fs.readFileSync(new URL('../taiyo-estimate.js', import.meta.url), 'utf8')
function NoopChannel() { const port1 = { onmessage: null }; this.port1 = port1; this.port2 = { postMessage: () => setTimeout(() => port1.onmessage && port1.onmessage({}), 0) } }
const TaiyoEstimate = new Function('MessageChannel', kitCode + '\n;return TaiyoEstimate')(NoopChannel)
// xlsx（zip）を開いて、パート名 → XML の文字列に
const unzip = (u8) => {
  const b = Buffer.from(u8)
  const out = {}
  let eocd = b.length - 22
  while (b.readUInt32LE(eocd) !== 0x06054b50) eocd--
  let p = b.readUInt32LE(eocd + 16)
  for (let i = b.readUInt16LE(eocd + 10); i > 0; i--) {
    const method = b.readUInt16LE(p + 10), size = b.readUInt32LE(p + 20), nameLen = b.readUInt16LE(p + 28)
    const off = b.readUInt32LE(p + 42), name = b.toString('utf8', p + 46, p + 46 + nameLen)
    const at = off + 30 + b.readUInt16LE(off + 26) + b.readUInt16LE(off + 28)
    const data = b.subarray(at, at + size)
    out[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8')
    p += 46 + nameLen + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32)
  }
  return out
}
// シートの1つの欄の、値（文字は inlineStr）・式・開いた時点の値
const cellOf = (xml, ref) => {
  const m = new RegExp(`<c r="${ref}"([^>]*?)(?:/>|>([\\s\\S]*?)</c>)`).exec(xml)
  if (!m) return null
  const body = m[2] || ''
  const f = /<f>([^<]*)<\/f>/.exec(body)
  const v = /<v>([^<]*)<\/v>/.exec(body)
  const t = /<t[^>]*>([^<]*)<\/t>/.exec(body)
  return { f: f && f[1], v: v ? Number(v[1]) : null, text: t ? t[1] : null }
}

const items = [
  { name: 'ニトリル手袋 Mサイズ 100枚入', cat: '手袋', qty: 10, unit: '箱', caseSize: '', price: 680 },
  { isSpacer: true },
  { name: 'とろみ調整食品 2.5kg', cat: '食品', qty: 1.5, unit: '袋', caseSize: '', price: 7200 },
  { name: '尿とりパッド 夜用 30枚', cat: '紙おむつ', qty: '', unit: '袋', caseSize: '', price: 1980 },
]
// DocComposer の docModel()（見積書）と同じ形
const quote = (over = {}) => ({
  facilityName: '見本の里', repName: '見本 太郎', items, showPrices: true, showCaseSize: false, showCat: true, showItemNote: false,
  issued: '2026年10月21日', issuedISO: '2026-10-21', note: '・納期：ご注文後、通常2〜3営業日\n・支払条件：月末締め翌月末払い\n・有効期限：お見積日より30日間',
  title: '御　見　積　書', office: '行橋営業所', taxIncluded: false, showTotal: true, quoteNo: 'M-20261021-01', ...over,
})
// これまでの御見積書・画面の計算（小計＝数量×単価の合計、消費税＝小計の10%の切り捨て）
const appTotals = (list) => {
  const sub = list.reduce((s, it) => it.isSpacer ? s : s + (Number(it.qty) || 0) * (it.price || 0), 0)
  const tax = Math.floor(sub * 0.1)
  return { sub, tax, total: sub + tax }
}
const sheetOf = (files) => files['xl/worksheets/sheet1.xml']
const strings = (files) => [...files['xl/sharedStrings.xml'].matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(x => x[1]).join('|')

test('御見積書：宛名・見積番号・日付・会社の欄・お支払条件・有効期限・備考を見積書の中身にする', () => {
  const doc = buildQuoteEstimateDoc(quote({ facilityName: '見本の里\n2階 看護部' }))
  assert.equal(doc.name, '見本の里　2階 看護部') // 2行の宛名は全角の空白でつなぐ
  assert.equal(doc.honorific, '御中')
  assert.equal(doc.quoteNo, 'M-20261021-01')
  assert.equal(doc.date, '2026-10-21')
  assert.equal(doc.subject, undefined) // 表題が初めの「御　見　積　書」のままなら件名は空欄
  assert.equal(doc.payment, '月末締め翌月末払い')
  assert.equal(doc.validity, 'お見積日より30日間')
  assert.deepEqual(doc.notes, ['納期：ご注文後、通常2〜3営業日'])
  assert.deepEqual(doc.issuer, {
    company: '太陽シルバーサービス株式会社', office: '行橋営業所', manager: '久保 匠史', postal: '824-0043', address: '福岡県行橋市大字流末1327番地',
    tel: '0930-26-9640', fax: '0930-26-9641', regNo: 'T1290001044462', staff: '見本 太郎',
  })
  assert.equal(doc.tax, 'totalFloor')
  assert.equal(doc.maxPages, 10)
  assert.equal(doc.showTotal, true) // 画面の「合計」が表示中
  assert.equal(buildQuoteEstimateDoc(quote({ showTotal: false })).showTotal, false)
  // 表題を変えたら件名。備考に見出しのない行は順のまま、「納期：」は1行目へ。支払条件の行がなければ原本の「ご相談のうえ」、有効期限の行がなければいつもの文
  const d2 = buildQuoteEstimateDoc(quote({ title: '介護用品のお見積り', note: '配送料は無料です\n・納期：3営業日\n価格は税抜です' }))
  assert.equal(d2.subject, '介護用品のお見積り')
  assert.deepEqual(d2.notes, ['納期：3営業日', '配送料は無料です', '価格は税抜です'])
  assert.equal(d2.payment, undefined)
  assert.equal(d2.validity, 'お見積日より30日間')
  assert.equal(buildQuoteEstimateDoc(quote({ title: '御見積書' })).subject, undefined)
  // 営業所がなくても作れる
  assert.doesNotThrow(() => buildQuoteEstimateDoc(quote({ office: null, note: '', repName: '' })))
})

test('御見積書：カテゴリは見出しの行、空白は空の行、商品備考は品名の2行目、入数は備考の欄', () => {
  const doc = buildQuoteEstimateDoc(quote())
  assert.deepEqual(doc.items, [
    { lines: ['【手袋】'], heading: true },
    { lines: ['ニトリル手袋 Mサイズ 100枚入'], qty: 10, unit: '箱', price: 680, rate: '10%', note: '' },
    { lines: [''], heading: true },
    { lines: ['【食品】'], heading: true },
    { lines: ['とろみ調整食品 2.5kg'], qty: 1.5, unit: '袋', price: 7200, rate: '10%', note: '' },
    { lines: ['【紙おむつ】'], heading: true },
    { lines: ['尿とりパッド 夜用 30枚'], qty: null, unit: '袋', price: 1980, rate: '10%', note: '' },
  ])
  // 同じカテゴリが続けば見出しは1つ。カテゴリが空なら見出しなし（名前のあるカテゴリのあとは空の行で区切る）。カテゴリ非表示なら見出しなし
  const list = [
    { name: 'A', cat: '手袋', qty: 1, unit: '箱', price: 100, note: '夜用', caseSize: '20' },
    { name: 'B', cat: '手袋', qty: 2, unit: '箱', price: 200, note: '', caseSize: '' },
    { name: 'C', cat: '', qty: 3, unit: '個', price: 300 },
  ]
  const lines = (d) => d.items.map(i => i.lines.join('/'))
  assert.deepEqual(lines(buildQuoteEstimateDoc(quote({ items: list }))), ['【手袋】', 'A', 'B', '', 'C'])
  assert.deepEqual(lines(buildQuoteEstimateDoc(quote({ items: list, showCat: false }))), ['A', 'B', 'C'])
  assert.deepEqual(lines(buildQuoteEstimateDoc(quote({ items: [list[2]] }))), ['C'])
  // 商品備考・入数は、画面で表示中のときだけ
  const on = buildQuoteEstimateDoc(quote({ items: list, showItemNote: true, showCaseSize: true })).items[1]
  assert.deepEqual([on.lines, on.note], [['A', '夜用'], '入数 20'])
  const off = buildQuoteEstimateDoc(quote({ items: list })).items[1]
  assert.deepEqual([off.lines, off.note], [['A'], ''])
})

test('御見積書：税抜の合計・消費税（切り捨て）・御見積合計が、これまでの御見積書・画面の計算と1円も違わない', () => {
  const cases = [
    items,
    [{ name: '見本', qty: 1, unit: '個', price: 1999 }], // 消費税 199.9 → 199
    Array.from({ length: 30 }, (_, k) => ({ name: '見本の紙おむつ ' + (k + 1), cat: k < 15 ? 'おむつ' : '手袋', qty: (k % 4) + 1, unit: 'ケース', price: 1234 + k * 111 })),
  ]
  for (const list of cases) {
    const want = appTotals(list)
    const doc = buildQuoteEstimateDoc(quote({ items: list }))
    const got = TaiyoEstimate.totals(doc)
    assert.deepEqual([got.subtotal, got.taxTotal, got.total], [want.sub, want.tax, want.total])
    // Excel：税抜の合計（C46）・消費税（E46）・御見積合計（E21）は式で、開いた時点の値も同じ
    const xml = sheetOf(unzip(TaiyoEstimate.xlsx(doc)))
    assert.deepEqual([cellOf(xml, 'C46').v, cellOf(xml, 'E46').v, cellOf(xml, 'E21').v], [want.sub, want.tax, want.total])
    assert.equal(cellOf(xml, 'E21').f, 'C46+E46')
    assert.equal(cellOf(xml, 'E47').f, 'ROUNDDOWN(C47*0.1,0)') // 消費税は原本の式（10%の合計の切り捨て）のまま
  }
  assert.deepEqual(appTotals(items), { sub: 17600, tax: 1760, total: 19360 })
})

test('御見積書：Excel に宛名・見積番号・会社の欄・明細・備考が入り、明細が多いと2ページ目以降に続く', () => {
  const files = unzip(TaiyoEstimate.xlsx(buildQuoteEstimateDoc(quote())))
  const xml = sheetOf(files)
  assert.equal(cellOf(xml, 'A6').text, '　見本の里　御中')
  assert.equal(cellOf(xml, 'I4').text, '№　M-20261021-01')
  for (const [ref, t] of [['I9', '行橋営業所　所長　久保 匠史'], ['I15', '登録番号：T1290001044462'], ['I16', '担当：見本 太郎'], ['B17', '月末締め翌月末払い'],
    ['B18', 'お見積日より30日間'], ['A23', '【手袋】'], ['A24', 'ニトリル手袋 Mサイズ 100枚入'], ['G24', '箱'], ['H47', '納期：ご注文後、通常2〜3営業日']]) {
    assert.equal(cellOf(xml, ref).text, t, ref)
  }
  assert.deepEqual([cellOf(xml, 'F24').v, cellOf(xml, 'H24').v, cellOf(xml, 'I24').v], [10, 680, 6800])
  assert.match(files['xl/workbook.xml'], /<sheet name="見積書"/)
  assert.ok(strings(files).includes('太陽シルバーサービス株式会社'))
  // 30品目（見出しつき）は2ページ。印刷の範囲も2ページ目の終わりまで
  const many = buildQuoteEstimateDoc(quote({ items: Array.from({ length: 30 }, (_, k) => ({ name: '見本 ' + (k + 1), cat: k < 15 ? 'おむつ' : '手袋', qty: 1, unit: '袋', price: 100 })) }))
  assert.equal(TaiyoEstimate.pageCount(many), 2)
  assert.equal(TaiyoEstimate.overflow(many), 0)
  assert.match(unzip(TaiyoEstimate.xlsx(many))['xl/workbook.xml'], /見積書!\$A\$1:\$K\$(1[0-9]{2})</)
})

test('御見積書：画面の「合計」が非表示中なら、御見積合計と合計の表の数は空け、明細の金額は出す', () => {
  const xml = sheetOf(unzip(TaiyoEstimate.xlsx(buildQuoteEstimateDoc(quote({ showTotal: false })))))
  for (const ref of ['E21', 'C46', 'E46', 'C47', 'E47']) {
    const c = cellOf(xml, ref)
    assert.ok(!c || (c.f === null && c.v === null && !c.text), ref + ' は空')
  }
  assert.deepEqual([cellOf(xml, 'F24').v, cellOf(xml, 'H24').v, cellOf(xml, 'I24').v], [10, 680, 6800])
  // 表示中なら数が出る
  const on = sheetOf(unzip(TaiyoEstimate.xlsx(buildQuoteEstimateDoc(quote({ showTotal: true })))))
  assert.equal(cellOf(on, 'E21').v, 19360)
})

test('御見積書：備考が5行を超える・明細が10ページに入らないときは数がわかる（画面で知らせる）', () => {
  const note = ['一', '二', '三', '四', '五', '六', '七'].map(s => '備考' + s).join('\n') + '\n・支払条件：月末締め'
  const doc = buildQuoteEstimateDoc(quote({ note }))
  assert.equal(doc.notes.length, 7) // 支払条件の行は数えない
  assert.equal(TaiyoEstimate.noteOverflow(doc), 2)
  const huge = buildQuoteEstimateDoc(quote({ items: Array.from({ length: 450 }, (_, k) => ({ name: '見本 ' + k, cat: '', qty: 1, unit: '袋', price: 10 })) }))
  assert.ok(TaiyoEstimate.overflow(huge) > 0)
})

test('御見積書：部品の taiyo-estimate.js を読み込み、ビルドした index.html にも残っている', () => {
  // ?v= は部品を入れ替えたときのキャッシュよけ（版ごとに変える）
  const tag = /<script src="taiyo-estimate\.js(\?v=[\w.-]+)?"><\/script>/
  assert.match(src, tag)
  assert.match(fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'), tag)
  assert.equal(typeof TaiyoEstimate.openPrint, 'function')
  assert.equal(typeof TaiyoEstimate.pdf, 'function')
  assert.equal(typeof TaiyoEstimate.saveXlsx, 'function')
})

test('発注書：数量は空欄（手書き欄）、A4 1枚に収める、営業所が無くても作れる', () => {
  const order = { ...quote(), title: '発　注　書', showPrices: false, items: items.map(it => ({ ...it, qty: '' })) }
  const files = buildDocXlsx('order', order)
  const xml = sheetOf(files)
  assert.match(xml, /fitToWidth="1" fitToHeight="1"/)
  assert.doesNotMatch(xml, /<f>/) // 金額を出さない発注書には計算式がない
  const s = strings(files)
  for (const t of ['太陽シルバーサービス株式会社　行橋営業所 ', '発注元', '見本の里', 'ご担当者：', '商品名']) assert.ok(s.includes(t), t)
  assert.doesNotThrow(() => buildDocXlsx('order', { ...order, office: null }))
  assert.doesNotThrow(() => buildDocXlsx('quote', quote({ office: null })))
})

// ---- 価格改定のご案内 ----
const revItems = [
  { name: 'ニトリル手袋 Mサイズ 100枚入', cat: '手袋', unit: '箱', caseSize: '20', currentPrice: 680, newPrice: 720 },  // 上げ
  { name: 'とろみ調整食品 2.5kg', cat: '食品', unit: '袋', caseSize: '', currentPrice: 7200, newPrice: 6900 },        // 下げ
  { name: '尿とりパッド 夜用 30枚', cat: '紙おむつ', unit: '袋', caseSize: '', currentPrice: 1980, newPrice: 1980 },   // 据え置き
  { name: '新規取扱の見本', cat: 'その他', unit: '個', caseSize: '', currentPrice: 0, newPrice: 500 },                 // 現状価格なし
]
const rev = (over = {}) => ({
  facilityName: '見本の里', title: '価格改定のご案内', issued: '2026年10月28日', note: '2026年11月1日〜の改定価格となります。\n・見本の備考',
  items: revItems, office: '行橋営業所', repName: '見本 太郎',
  showCaseSize: false, showAmounts: true, showRate: true, showCat: true, showDiff: true, ...over,
})

test('価格改定：価格差・変動率は計算式で、値は印刷と同じ。現状価格0の変動率は「―」', () => {
  const m = rev()
  const html = buildPriceRevisionHtml(m)
  for (const t of ['+¥40', '−¥300', '+5.9%', '−4.2%']) assert.ok(html.includes(t), '印刷 ' + t)
  const files = buildPriceRevisionXlsx(m)
  const xml = sheetOf(files)
  assert.match(xml, /<f>[A-Z]+\d+-[A-Z]+\d+<\/f><v>40<\/v>/)
  assert.match(xml, /<f>[A-Z]+\d+-[A-Z]+\d+<\/f><v>-300<\/v>/)
  assert.match(xml, /<f>[A-Z]+\d+-[A-Z]+\d+<\/f><v>0<\/v>/)
  const rate = [...xml.matchAll(/<f>\(([A-Z]+\d+)-([A-Z]+\d+)\)\/([A-Z]+\d+)<\/f><v>([^<]+)<\/v>/g)]
  assert.equal(rate.length, 3) // 現状価格0の行は計算式にしない
  assert.equal(Math.round(Number(rate[0][4]) * 1000) / 10, 5.9)
  assert.equal(Math.round(Number(rate[1][4]) * 1000) / 10, -4.2)
  assert.equal(rate[0][2], rate[0][3]) // 分母は現状価格のセル
  assert.ok(strings(files).includes('―'))
  // 上げ・下げ・差なしの表示形式（+／−／―）が登録されている
  assert.ok(files['xl/styles.xml'].includes('formatCode="&quot;+¥&quot;#,##0;&quot;−¥&quot;#,##0;&quot;―&quot;"'))
  assert.ok(files['xl/styles.xml'].includes('formatCode="&quot;+&quot;0.0%;&quot;−&quot;0.0%;&quot;―&quot;"'))
})

test('価格改定：宛名・発行元・備考・見出しが入り、A4 縦で2ページ目以降にも表の見出しが出る', () => {
  const files = buildPriceRevisionXlsx(rev())
  const s = strings(files)
  for (const t of ['見本の里 ', '御中', '発行日：2026年10月28日', '行橋営業所', '担当：見本 太郎', '【備考】', '・見本の備考',
    'No.', 'カテゴリ', '商品名', '現状価格\n（税抜）', '改定価格\n（税抜）', '価格差', '変動率', '下記のとおり価格を改定いたしますので、ご案内申し上げます。']) {
    assert.ok(s.includes(t), t)
  }
  assert.ok(!s.includes('入数')) // 入数は既定で出さない（印刷と同じ）
  assert.match(files['xl/workbook.xml'], /<sheet name="価格改定"/)
  assert.match(files['xl/workbook.xml'], /_xlnm\.Print_Titles/)
  assert.match(sheetOf(files), /paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/)
})

test('価格改定：金額を出さない設定では価格の列も計算式もない。宛先・営業所・備考が空でも作れる', () => {
  const files = buildPriceRevisionXlsx(rev({ showAmounts: false, showCaseSize: true, showCat: false }))
  const s = strings(files)
  assert.doesNotMatch(sheetOf(files), /<f>/)
  for (const t of ['現状価格\n（税抜）', '改定価格\n（税抜）', '価格差', '変動率', 'カテゴリ']) assert.ok(!s.includes(t), t)
  assert.ok(s.includes('入数'))
  assert.doesNotThrow(() => buildPriceRevisionXlsx(rev({ facilityName: '', office: null, note: '', repName: '' })))
  // 価格差だけ消す・変動率だけ消す
  assert.ok(!strings(buildPriceRevisionXlsx(rev({ showDiff: false }))).includes('価格差'))
  assert.ok(!strings(buildPriceRevisionXlsx(rev({ showRate: false }))).includes('変動率'))
})

// ユーザーの指示「提案書・価格改定は色合いを変えてください。」（2026-12-02）：御見積書（販売見積書の原本）と同じ色合い。値上げ＝赤・値下げ＝緑は残す
test('価格改定：印刷と Excel の色合いは御見積書と同じ（題は紺・薄い水色の帯・二重線、見出しは薄い水色、字と罫線は黒）', () => {
  const html = buildPriceRevisionHtml(rev())
  for (const t of ['color:#1F3864;background:#DDEEF9;border-bottom:3px double #1F3864;', 'background:#DDEEF9;color:#000000;', 'border:2px solid #000000;',
    'background:#FEF2F2;color:#B91C1C;', 'background:#F0FDF4;color:#15803D;']) assert.ok(html.includes(t), '印刷 ' + t)
  // 飾りの青（字・地・罫線）としま模様はもう使わない
  assert.doesNotMatch(html.replace(/<style>[\s\S]*?<\/style>/, ''), /#(1e3a8a|2563eb|3b82f6|60a5fa|93c5fd|bfdbfe|dbeafe|eff6ff|f0f7ff|f8fbff|1f2937|4b5563)\b/i)
  const styles = buildPriceRevisionXlsx(rev())['xl/styles.xml']
  const colors = new Set([...styles.matchAll(/rgb="FF([0-9A-F]{6})"/g)].map(x => x[1]))
  assert.deepEqual([...colors].sort(), ['000000', '15803D', '1F3864', 'B91C1C', 'DDEEF9', 'F0FDF4', 'FEF2F2'])
  assert.match(styles, /<bottom style="double"><color rgb="FF1F3864"\/>/) // 題の下の二重線
  assert.match(styles, /style="medium"><color rgb="FF000000"\/>/)           // 表の外枠・見出しの下は太め
})
