/**
 * 四国のCSV取込みの規則(紹介手数料・立替金)のテスト(npm test)。ダミーのCSVだけを使う(実データは使わない)。
 * 2026-12-10 はまさんの決定。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractCsvReferralFees, markReimbursementsByPayroll, staffKey } from './csvImportRules';
import { buildCsvImportPreview, PendingCsvFile } from './csvImportCheck';
import { calculateGrossProfit } from './calculator';
import type { InvoicePrintRow, PayrollRow, ReferralFeeRow } from '../types';

const HEAD = '請求No,クライアント番号,クライアント名称,請求先部署番号,請求先部署名称,スタッフNo,スタッフ氏名,受注番号,受注名称,請求額,支払額,社保負担額,担当者';
const billingCsv = (extra: string[]) =>
  [
    HEAD,
    '10030001,100,テスト社,1,総務部,12001,派遣 一郎,22800001,事務,300000,200000,30000,担当',
    '10030002,101,テスト社2,1,総務部,12002,派遣 二郎,22800002,事務,200000,150000,20000,担当',
    ...extra,
  ].join('\n');
// ②の紹介手数料の行の「スタッフ氏名」欄は「その他商品合計」。氏名は③の商品の行の備考(「◯◯分」)にある
const REF_A = ',811,紹介先A,2,紹介手数料,,その他商品合計,,,450000,0,0,担当';
const REF_B = ',98,紹介先B,3,ひまわり　紹介手数料,,その他商品合計,,,189000,0,0,担当';
const PRIZE = ',839,副賞の会社,1,副賞金,,その他商品合計,,,3000,0,0,担当';
const GOODS = [
  'クライアント番号,受注番号,スタッフ番号,小計,商品－金額,商品－備考,請求番号',
  '811,,00000002,450000,450000,紹介花子分,10035604',
  '98,,00000002,189000,189000,昔　派遣子分,10035903',
  '839,,00000017,3000,3000,副賞太郎分,10036254',
].join('\n');

test('紹介手数料: 請求先部署名に「紹介」を含み、スタッフ番号・請求Noが空の行を紹介手数料にする。氏名で引けなければ取引先番号で記録して警告', () => {
  const r = extractCsvReferralFees(billingCsv([REF_A, REF_B, PRIZE]), [GOODS], '2026-08', [{ staffNo: '11500', staffName: '昔　派遣子' }]);
  assert.deepEqual(
    r.rows.map((x) => [x.id, x.targetMonth, x.staffNo, x.amount, x.importSource]),
    [
      ['CSVREF_2026-08_1', '2026-08', '紹介-811', 450000, 'csv'],
      ['CSVREF_2026-08_2', '2026-08', '11500', 189000, 'csv'], // 登録済みの月にいる同じ氏名(空白の違いは無視)
    ]
  );
  assert.ok(r.warnings.some((w) => w.includes('氏名で特定できませんでした') && w.includes('取引先811') && w.includes('紹介花子') && w.includes('紹介-811')));
  assert.ok(r.rows[1].memo?.includes('③請求番号10035903'));
  // 紹介手数料ではない、スタッフ番号・請求Noが空の行は取り込まれないことを知らせる
  assert.ok(r.warnings.some((w) => w.includes('取り込まれないもの') && w.includes('取引先839')));
  assert.ok(r.notes[0].includes('2件(計639,000円)'));
});

test('紹介手数料: 同じ氏名の人が複数いれば特定しない。同じ取引先が2件あれば番号を分ける', () => {
  const twin = [{ staffNo: '1', staffName: '紹介 花子' }, { staffNo: '2', staffName: '紹介花子' }];
  const r = extractCsvReferralFees(billingCsv([REF_A, REF_A.replace('450000', '300000')]), [GOODS], '2026-08', twin);
  assert.deepEqual(r.rows.map((x) => x.staffNo), ['紹介-811', '紹介-811-2']);
  assert.ok(r.warnings[0].includes('同じ氏名の人が2人います'));
  // 2件目(300,000円)は③に同じ金額の商品の行が無いので氏名が分からない
  assert.ok(r.warnings[0].includes('③に氏名(商品の備考)が見つかりません'));
});

test('紹介手数料: 手入力で登録済み(同じ金額・同じ氏名)なら登録しない。CSVで登録したものは比べない(取り込み直しで置き換える)', () => {
  const manual: ReferralFeeRow = { id: 'm1', targetMonth: '2026-08', staffNo: '紹介 花子', amount: 450000 };
  const byCsv: ReferralFeeRow = { id: 'CSVREF_2026-08_1', targetMonth: '2026-08', staffNo: '紹介-811', amount: 450000, importSource: 'csv' };
  assert.equal(extractCsvReferralFees(billingCsv([REF_A]), [GOODS], '2026-08', [], [manual]).rows.length, 0);
  assert.equal(extractCsvReferralFees(billingCsv([REF_A]), [GOODS], '2026-08', [], [byCsv]).rows.length, 1);
  assert.equal(extractCsvReferralFees(billingCsv([]), [GOODS], '2026-08', []).rows.length, 0);
});

test('立替金: ①の立替金と同じ額が同じ人の③の非課税にあれば立替金。③のスタッフ番号の先頭の0は無視。額が違えば・備考で判定済みならそのまま', () => {
  assert.equal(staffKey('00012226'), '12226');
  const inv = (staffNo: string, nonTaxableAmount: number, reimbursementAmount?: number): InvoicePrintRow =>
    ({ billingNo: 'B', targetMonth: '2026-07', invoiceIssueDate: '', paymentDueDate: '', printStatus: '印刷済', sentStatus: '送付済', unitPrice: 0, staffNo, nonTaxableAmount, reimbursementAmount }) as InvoicePrintRow;
  const pay = (staffNo: string, reimbursement: number) => ({ targetMonth: '2026-07', staffNo, reimbursement }) as PayrollRow;
  const r = markReimbursementsByPayroll(
    [inv('00012226', 64727), inv('00013738', 44800), inv('00012141', 23380, 23380), inv('00013279', -6000)],
    [pay('12226', 64727), pay('13738', 8000), pay('12141', 23380), pay('13279', 5000)]
  );
  assert.deepEqual(r.invoiceRows.map((i) => i.reimbursementAmount), [64727, undefined, 23380, undefined]);
  assert.deepEqual(r.marked, [{ staffNo: '12226', amount: 64727 }]);
});

// 確認画面に通したとき(四国の形: スタッフ番号5桁、請求No 1始まり8桁、③のスタッフ番号は8桁)
const payrollCsv = [
  'スタッフ番号,スタッフ氏名,出勤日数,総支給額,社保合計額,課税対象額,立替金,差引支給額,支払日',
  '12001,派遣 一郎,20,264727,20000,180000,64727,200000,2026/08/14',
  '12002,派遣 二郎,20,150000,15000,135000,0,120000,2026/08/14',
].join('\n');
const invoiceCsv = [
  'クライアント番号,受注番号,スタッフ番号,時間内－単価,交通費－金額,非課税１－金額,小計,備考１,請求番号',
  '100,22800001,00012001,1900,0,64727,364727,,10030001',
  '101,22800002,00012002,1900,0,0,200000,,10030002',
].join('\n');
const f = (card: PendingCsvFile['card'], fileName: string, text: string): PendingCsvFile => ({ card, fileName, text });

test('確認画面(四国): 紹介手数料を登録し(派遣売上に入れない)、①の立替金と同じ額の③の非課税を立替金にする。粗利は変わらない', () => {
  const billing = billingCsv([REF_A]).replace('300000,200000,30000', '364727,264727,30000');
  const p = buildCsvImportPreview(
    [f('payroll', 'a.csv', payrollCsv), f('billing', 'b.csv', billing), f('invoice', 'c_末締.csv', invoiceCsv)],
    'shikoku',
    () => undefined
  );
  assert.deepEqual(p.blockers, []);
  assert.equal(p.targetMonth, '2026-07');
  assert.deepEqual(p.rows.referralFeeRows?.map((r) => [r.targetMonth, r.staffNo, r.amount]), [['2026-07', '紹介-811', 450000]]);
  assert.equal(p.rows.targetMonth, '2026-07');
  assert.ok(p.notes.some((n) => n.includes('立替金とみなし') && n.includes('64,727')));
  assert.equal(p.rows.billingRows?.length, 2); // 紹介手数料の行は請求行にしない
  const results = calculateGrossProfit(p.rows.payrollRows!, p.rows.billingRows!, p.rows.invoiceRows!, [], 0.1, [], [], [], [], p.rows.referralFeeRows!, 'payroll');
  const ichiro = results.find((r) => r.staffNo === '12001')!;
  assert.equal(ichiro.billingAmountExTax, 300000); // 立替金を除いた売上
  assert.equal(ichiro.paymentAmount, 200000); // 立替金を除いた支払
  assert.equal(ichiro.grossProfitExTax, 364727 - 264727 - 30000);
  const sales = results.reduce((s, r) => s + r.billingAmountExTax, 0);
  const referral = results.reduce((s, r) => s + r.referralFee, 0);
  assert.equal(sales, 500000);
  assert.equal(referral, 450000);
});

test('確認画面(大阪・松山): 紹介手数料の登録と、①の立替金による立替金の判定は四国だけ(松山は今までの規則)', () => {
  const osakaBilling = billingCsv([REF_A]).replace(/1003000/g, '2000700').replace(/1200/g, '2000').replace(/2280000/g, '2100000').replace(/,100,|,101,/g, ',20000010,');
  const osakaPayroll = payrollCsv.replace(/1200/g, '2000');
  const p = buildCsvImportPreview([f('payroll', 'a.csv', osakaPayroll), f('billing', 'b.csv', osakaBilling)], 'osaka', () => undefined);
  assert.equal(p.rows.referralFeeRows, undefined);
});
