/**
 * 締め日が月末でない取引先の暦月の額のテスト(npm test)。ダミーの行だけを使う(実データは使わない)。
 * 2026-12-15: Excel(★2607)の実績ＣＳＶの手直しと同じ計算。実データ(四国2026-07の①③)では14人全員がExcelと1円まで一致することを確かめた。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCalendarMonthBilling, calendarMonthLabor, exclusiveTransport } from './calendarMonthBilling';
import { applyInvoiceConsumptionTax } from './invoiceTax';
import { calculateGrossProfit } from './calculator';
import { BillingRow, InvoicePrintRow, PayrollRow } from '../types';

const bill = (o: Partial<BillingRow>): BillingRow =>
  ({ billingNo: '10000001', targetMonth: '2026-07', staffNo: '3698', staffName: 'テスト', clientCode: '702', clientName: '鎌田醤油株式会社', orderNo: '18090202',
    orderName: '', billingAmountExTax: 245565, paymentAmount: 192100, socialInsuranceBilling: 30686, paidLeaveDaysUsed: 0, billingTransport: 0, referralFee: 0,
    workHours: 0, unitPrice: 0, ...o }) as BillingRow;
const inv = (o: Partial<InvoicePrintRow>): InvoicePrintRow =>
  ({ billingNo: '10000001', targetMonth: '2026-07', invoiceIssueDate: '', paymentDueDate: '', printStatus: '印刷済', sentStatus: '送付済', unitPrice: 1710,
    orderNo: '18090202', staffNo: '00003698', transportAmount: 4455, subtotal: 245565, nonTaxableAmount: 0, ...o }) as InvoicePrintRow;
const pay = (o: Partial<PayrollRow>): PayrollRow =>
  ({ targetMonth: '2026-07', staffNo: '3698', paymentAmount: 192100, socialInsurance: 0, regularHours: 156, ...o }) as PayrollRow;

test('区分ごとに切り捨て(①の時間 × 単価)。時間外・深夜内は×1.25、深夜外は×1.5の切り捨て、時間外には休日出を含める', () => {
  // 1,710円: 時間外2,137円・深夜外2,565円。時間内176h・時間外8h10m(8:10 = 490分 → 490×2137/60 = 17,452.1 → 17,452)
  assert.equal(calendarMonthLabor(pay({ regularHours: 176, overtimeHours: 490 / 60 }), 1710), 1710 * 176 + 17452);
  assert.equal(calendarMonthLabor(pay({ regularHours: 0, overtimeHours: 1, holidayWorkHours: 1, nightHours: 1, nightOvertimeHours: 1 }), 1000), 1250 * 3 + 1500);
  assert.equal(exclusiveTransport(9250), 8410);
  assert.equal(exclusiveTransport(11000), 10000);
});

test('鎌田醤油: ②の額(20日締めの期間)を暦月の額(①の時間 × ③の単価 + ③の交通費)にする。消費税は額の10%の切り捨て', () => {
  const r = applyCalendarMonthBilling('shikoku', '2026-07', [pay({})], [bill({})], [inv({})]);
  assert.equal(r.billingRows[0].billingAmountExTax, 1710 * 156 + 4455); // 271,215(★2607の実績ＣＳＶの手直しの額)
  assert.equal(r.billingRows[0].calendarMonthOriginalAmount, 245565);
  assert.equal(r.billingRows[0].consumptionTax, 27121);
  assert.equal(r.adjustedRows.size, 1);
  assert.deepEqual(r.warnings, []);
  // 計算: 税抜の売上は暦月の額、支払は②のまま。請求書ごとの消費税の計算からは外す
  const tax = applyInvoiceConsumptionTax(r.billingRows, [inv({})], 0.1, (b) => r.adjustedRows.has(b));
  assert.equal(tax.billingRows[0].consumptionTax, 27121);
  const [res] = calculateGrossProfit([pay({})], tax.billingRows, [inv({})]);
  assert.equal(res.billingAmountExTax, 271215);
  assert.equal(res.billingAmountIncTax, 271215 + 27121);
  assert.equal(res.paymentAmount, 192100);
});

test('同じスタッフの②が2行(契約の切り替え)なら、支払額のある行に額を置き、ほかの行は0にする', () => {
  const rows = [
    bill({ orderNo: '60110019', billingAmountExTax: 97033, paymentAmount: 0 }),
    bill({ orderNo: '60110020', billingAmountExTax: 157320, paymentAmount: 198200 }),
  ];
  const invs = [inv({ orderNo: '60110019', transportAmount: 1273 }), inv({ orderNo: '60110020', transportAmount: 0 })];
  const r = applyCalendarMonthBilling('shikoku', '2026-07', [pay({ regularHours: 164 })], rows, invs);
  assert.deepEqual(r.billingRows.map((b) => b.billingAmountExTax), [0, 1710 * 164 + 1273]); // 281,713
});

test('三菱電機システム(内税): 交通費は ROUNDUP(÷1.1)。③の非課税(相殺)はExcelの額に入らない', () => {
  const r = applyCalendarMonthBilling(
    'shikoku',
    '2026-07',
    [pay({ regularHours: 162.75 })],
    [bill({ clientCode: '229', clientName: '三菱電機システムサービス', orderNo: '11127010', billingAmountExTax: 305873 })],
    [inv({ orderNo: '11127010', unitPrice: 1850, transportAmount: 5265, nonTaxableAmount: -6000 })]
  );
  assert.equal(r.billingRows[0].billingAmountExTax, Math.floor(162.75 * 1850) + 4787); // 305,874
  assert.equal(r.billingRows[0].nonTaxableAmount, 0);
});

test('暦月にできないときは②の額のまま警告する(ほかの取引先でも請求がある・単価が違う・①に無い・設定の月より前)', () => {
  const other = applyCalendarMonthBilling('shikoku', '2026-08', [pay({ targetMonth: '2026-08' })], [
    bill({ targetMonth: '2026-08' }),
    bill({ targetMonth: '2026-08', clientCode: '513', clientName: '鎌田商事株式会社', orderNo: '11108203', billingAmountExTax: 60269 }),
  ], [inv({ targetMonth: '2026-08' })]);
  assert.equal(other.billingRows[0].billingAmountExTax, 245565);
  assert.ok(other.warnings.some((w) => w.includes('ほかの取引先(鎌田商事株式会社)')));
  const prices = applyCalendarMonthBilling('shikoku', '2026-07', [pay({})], [bill({}), bill({ orderNo: '18090203' })], [inv({}), inv({ orderNo: '18090203', unitPrice: 1800 })]);
  assert.ok(prices.warnings.some((w) => w.includes('単価が行によって違う')));
  assert.equal(prices.adjustedRows.size, 0);
  const noPayroll = applyCalendarMonthBilling('shikoku', '2026-07', [], [bill({})], [inv({})]);
  assert.ok(noPayroll.warnings.some((w) => w.includes('①に行が無い')));
  // 三菱電機システムは2025-11から
  const early = applyCalendarMonthBilling('shikoku', '2025-10', [pay({})], [bill({ clientCode: '229', targetMonth: '2025-10' })], [inv({})]);
  assert.equal(early.adjustedRows.size, 0);
  // 大阪・松山には当てない
  assert.equal(applyCalendarMonthBilling('osaka', '2026-07', [pay({})], [bill({})], [inv({})]).adjustedRows.size, 0);
});

test('締め日が月末でない取引先で、扱いが決まっていないものは警告する(今治造船など決算月だけの4社は警告しない)', () => {
  const rows = [
    bill({ clientCode: '1026', clientName: '全国軽自動車協会連合会', orderNo: '90000001', staffNo: '9001' }),
    bill({ clientCode: '39', clientName: '今治造船', orderNo: '90000002', staffNo: '9002' }),
  ];
  const r = applyCalendarMonthBilling('shikoku', '2026-09', [], rows, [], new Set(['90000001', '90000002']));
  const w = r.warnings.find((x) => x.includes('扱い'));
  assert.ok(w?.includes('全国軽自動車協会連合会(1026)'));
  assert.ok(!w?.includes('今治造船'));
});
