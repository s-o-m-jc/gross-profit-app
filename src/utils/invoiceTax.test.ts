/**
 * CSV取込みの消費税(③の請求書ごと)のテスト(npm test)。ダミーの行だけを使う(実データは使わない)。
 * 2026-12-15(はまさんの決定): ④請求一覧CSVは使わず、③の請求書ごとに「(小計 − 非課税) × 10%の切り捨て」を行に分ける。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyInvoiceConsumptionTax, invoiceConsumptionTax } from './invoiceTax';
import { calculateGrossProfit } from './calculator';
import { BillingRow, InvoicePrintRow, PayrollRow } from '../types';

const bill = (o: Partial<BillingRow>): BillingRow =>
  ({
    billingNo: '10000001',
    targetMonth: '2026-07',
    staffNo: '1001',
    staffName: 'テスト',
    clientCode: '10',
    clientName: 'テスト社',
    orderNo: '11000001',
    orderName: '事務',
    billingAmountExTax: 0,
    paymentAmount: 0,
    socialInsuranceBilling: 0,
    paidLeaveDaysUsed: 0,
    billingTransport: 0,
    referralFee: 0,
    workHours: 0,
    unitPrice: 0,
    ...o,
  }) as BillingRow;
const inv = (o: Partial<InvoicePrintRow>): InvoicePrintRow =>
  ({ billingNo: '10000001', targetMonth: '2026-07', invoiceIssueDate: '', paymentDueDate: '', printStatus: '印刷済', sentStatus: '送付済', unitPrice: 1900, ...o }) as InvoicePrintRow;
const pay = (o: Partial<PayrollRow>): PayrollRow => ({ targetMonth: '2026-07', staffNo: '1001', paymentAmount: 0, socialInsurance: 0, ...o }) as PayrollRow;

test('課税額 × 10% の切り捨て(マイナスの請求書は0の側へ)', () => {
  assert.equal(invoiceConsumptionTax(353973, 0.1), 35397);
  assert.equal(invoiceConsumptionTax(1234567, 0.1), 123456);
  assert.equal(invoiceConsumptionTax(-1005, 0.1), -100);
  assert.equal(invoiceConsumptionTax(9, 0.1), 0);
});

test('請求書ごとの消費税を、課税額の比で行に分ける(端数は課税額が一番大きい行)', () => {
  const billings = [
    bill({ staffNo: '1001', orderNo: '11000001', billingAmountExTax: 100001 }),
    bill({ staffNo: '1002', orderNo: '11000002', billingAmountExTax: 200002 }),
    bill({ staffNo: '1003', orderNo: '11000003', billingAmountExTax: 50000 }),
  ];
  const invoices = [
    inv({ orderNo: '11000001', subtotal: 100001, nonTaxableAmount: 0 }),
    inv({ orderNo: '11000002', subtotal: 200002, nonTaxableAmount: -3970 }),
    inv({ orderNo: '11000003', subtotal: 50000, nonTaxableAmount: 0 }),
  ];
  // 課税額(小計−非課税): 100,001 / 203,972 / 50,000(合計353,973)→ 消費税35,397
  const r = applyInvoiceConsumptionTax(billings, invoices);
  const taxes = r.billingRows.map((b) => b.consumptionTax ?? 0);
  assert.equal(taxes.reduce((s, v) => s + v, 0), 35397);
  const floors = [100001, 203972, 50000].map((t) => Math.floor((35397 * t) / 353973));
  assert.deepEqual(taxes, [floors[0], 35397 - floors[0] - floors[2], floors[2]]);
  assert.deepEqual([r.invoiceCount, r.totalTax, r.missingBillingNos], [1, 35397, []]);
  // 計算(calculator.ts)は 税込額 = 請求額 + 分けた消費税。相殺(非課税のマイナス)には税を掛けない
  const results = calculateGrossProfit([], r.billingRows, invoices);
  assert.equal(results.reduce((s, x) => s + x.billingAmountIncTax, 0), 350003 + 35397);
});

test('請求書ごとに別々に計算する。③に請求書が無い請求Noは行ごとの換算のまま', () => {
  const billings = [
    bill({ billingNo: '10000001', billingAmountExTax: 1009 }),
    bill({ billingNo: '10000002', staffNo: '1002', orderNo: '11000002', billingAmountExTax: 1009 }),
    bill({ billingNo: '10000003', staffNo: '1003', orderNo: '11000003', billingAmountExTax: 5000 }),
  ];
  const invoices = [inv({ billingNo: '10000001', subtotal: 1009 }), inv({ billingNo: '10000002', orderNo: '11000002', subtotal: 1009 })];
  const r = applyInvoiceConsumptionTax(billings, invoices);
  assert.deepEqual(r.billingRows.map((b) => b.consumptionTax), [100, 100, undefined]);
  assert.deepEqual(r.missingBillingNos, ['10000003']);
  const results = calculateGrossProfit([], r.billingRows, invoices);
  assert.deepEqual(results.map((x) => x.billingAmountIncTax), [1109, 1109, 5500]);
});

test('立替金のある行の税込額は、立替金を除いた額 + 消費税(立替金には税を掛けない)', () => {
  const invoices = [inv({ subtotal: 105000, nonTaxableAmount: 5000, reimbursementAmount: 5000 })];
  const r = applyInvoiceConsumptionTax([bill({ billingAmountExTax: 105000, paymentAmount: 85000 })], invoices);
  assert.equal(r.billingRows[0].consumptionTax, 10000);
  const [res] = calculateGrossProfit([pay({ paymentAmount: 85000 })], r.billingRows, invoices);
  assert.equal(res.billingAmountExTax, 100000);
  assert.equal(res.billingAmountIncTax, 110000);
  assert.equal(res.paymentAmount, 80000);
  // 税抜の粗利は消費税の付け方で変わらない
  const [plain] = calculateGrossProfit([pay({ paymentAmount: 85000 })], [bill({ billingAmountExTax: 105000, paymentAmount: 85000 })], invoices);
  assert.equal(res.grossProfitExTax, plain.grossProfitExTax);
});

test('計算: 同じ契約の重複行をまとめるとき、消費税も合計する。消費税の無い行(Excelで取り込んだ月)は今までどおり', () => {
  const rows = [
    bill({ orderNo: '11000001', billingAmountExTax: 1000, consumptionTax: 99 }),
    bill({ orderNo: '11000002', billingAmountExTax: 2000, consumptionTax: 199 }),
  ];
  assert.equal(calculateGrossProfit([], rows)[0].billingAmountIncTax, 3298);
  const plain = rows.map(({ consumptionTax: _x, ...r }) => r as BillingRow);
  assert.equal(calculateGrossProfit([], plain)[0].billingAmountIncTax, 3300);
  // 2026-11-26〜12-15に④で付けた税込額(保存済みの行)も今までどおり使う
  const legacy = plain.map((r, i) => ({ ...r, billingAmountIncTax: i === 0 ? 1099 : 2199 }));
  assert.equal(calculateGrossProfit([], legacy)[0].billingAmountIncTax, 3298);
});

test('★2026-12-15 案A: 消費税は②の請求額(−③の非課税)を元にする。③の小計に税込で入った内税の交通費に、もう一度税を掛けない', () => {
  // 四国2026-07 請求No …5697 の形: ③の小計は内税の交通費の消費税分だけ②より多い。スタナビの請求一覧の消費税は②を元にした額
  const billings = [bill({ billingAmountExTax: 1648481 })];
  const invoices = [inv({ subtotal: 1650581, nonTaxableAmount: -300 })];
  const r = applyInvoiceConsumptionTax(billings, invoices);
  assert.equal(r.billingRows[0].consumptionTax, 164878);
});
