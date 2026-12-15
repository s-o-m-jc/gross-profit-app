/**
 * CSV取込みの特定の月だけの調整のテスト(npm test)。ダミーの行だけを使う(実データは使わない)。
 * 2026-12-15: 電通プロモーションの2026-07・08、③の非課税の欄に入った内税の交通費を、Excelと同じく税抜にする。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { applyCsvImportAdjustments } from './csvImportAdjustments';
import { INCLUSIVE_TRANSPORT_IN_NON_TAXABLE } from '../config/csvImportAdjustments';
import { BillingRow, InvoicePrintRow } from '../types';

const bill = (o: Partial<BillingRow>): BillingRow =>
  ({ billingNo: '10035858', targetMonth: '2026-07', staffNo: '13623', clientCode: '833', orderNo: '30001402', orderName: '', billingAmountExTax: 374302,
    paymentAmount: 0, socialInsuranceBilling: 0, paidLeaveDaysUsed: 0, billingTransport: 0, referralFee: 0, workHours: 0, unitPrice: 0, ...o }) as BillingRow;
const inv = (o: Partial<InvoicePrintRow>): InvoicePrintRow =>
  ({ billingNo: '10035858', targetMonth: '2026-07', invoiceIssueDate: '', paymentDueDate: '', printStatus: '印刷済', sentStatus: '送付済', unitPrice: 0,
    orderNo: '30001402', staffNo: '00013623', subtotal: 374302, nonTaxableAmount: 8400, ...o }) as InvoicePrintRow;

test('一覧の月・受注・スタッフで③の非課税が一致すれば、内税の消費税分(切り捨て(金額÷11))を税抜の売上から引き、非課税から外す', () => {
  const r = applyCsvImportAdjustments('shikoku', '2026-07', [bill({})], [inv({})], [INCLUSIVE_TRANSPORT_IN_NON_TAXABLE[0]]);
  assert.equal(r.billingRows[0].billingAmountExTax, 374302 - 763);
  assert.equal(r.invoiceRows[0].nonTaxableAmount, 0);
  assert.equal(r.notes.length, 1);
  assert.deepEqual(r.warnings, []);
});

test('③の金額が一覧と違えば当てずに警告する。一覧に無い月(2026-09以降)・拠点には何もしない', () => {
  const off = applyCsvImportAdjustments('shikoku', '2026-07', [bill({})], [inv({ nonTaxableAmount: 8000 })], [INCLUSIVE_TRANSPORT_IN_NON_TAXABLE[0]]);
  assert.equal(off.billingRows[0].billingAmountExTax, 374302);
  assert.ok(off.warnings[0].includes('調整をしませんでした'));
  for (const [co, month] of [['shikoku', '2026-09'], ['osaka', '2026-07']] as const) {
    const r = applyCsvImportAdjustments(co, month, [bill({ targetMonth: month })], [inv({ targetMonth: month })]);
    assert.equal(r.billingRows[0].billingAmountExTax, 374302);
    assert.deepEqual([r.notes, r.warnings], [[], []]);
  }
});

test('一覧は四国の2026-07・08だけ', () => {
  assert.deepEqual([...new Set(INCLUSIVE_TRANSPORT_IN_NON_TAXABLE.map((a) => `${a.companyId}_${a.targetMonth}`))], ['shikoku_2026-07', 'shikoku_2026-08']);
});
