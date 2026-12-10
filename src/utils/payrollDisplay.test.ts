/**
 * 大阪の①の46列目(交通費2の枠)を「その他の非課税の支給」に読み替える表示のテスト(npm test)。ダミーのデータだけを使う。
 * 2026-12-07 はまさんの決定: 大阪の46列目は健診代などの実費で、交通費ではない。粗利は変えない。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { calculateGrossProfit } from './calculator';
import { toDisplayPayrollRows } from './payrollDisplay';
import type { BillingRow, PayrollRow } from '../types';

const M = '2026-10';
const payroll = (p: Partial<PayrollRow> = {}): PayrollRow =>
  ({ targetMonth: M, staffNo: '20000201', staffName: 'テスト', paymentAmount: 0, socialInsurance: 0, employmentInsurance: 0, parkingFee: 0, salaryTransport: 0, ...p }) as PayrollRow;
const billing = (p: Partial<BillingRow> = {}): BillingRow => ({
  billingNo: '20009001',
  targetMonth: M,
  staffNo: '20000201',
  staffName: 'テスト',
  clientCode: '22000001',
  clientName: '派遣先',
  orderNo: '22100001',
  orderName: '事務',
  billingAmountExTax: 300000,
  paymentAmount: 235280,
  socialInsuranceBilling: 31984,
  paidLeaveDaysUsed: 0,
  billingTransport: 0,
  referralFee: 0,
  workHours: 0,
  unitPrice: 0,
  ...p,
});

test('大阪: 46列目の額を交通費から除き「その他の非課税の支給」にする(元の行は変えない)。松山・四国はそのまま', () => {
  const raw = payroll({ paymentAmount: 235280, salaryTransport: 5380, paidTransport: 5380, transport2Amount: 5380 });
  const [osaka] = toDisplayPayrollRows('osaka', [raw]);
  assert.equal(osaka.salaryTransport, 0);
  assert.equal(osaka.paidTransport, 0);
  assert.equal(osaka.otherNonTaxablePayment, 5380);
  assert.equal(raw.salaryTransport, 5380); // 保存するデータは変えない
  assert.equal(raw.otherNonTaxablePayment, undefined);
  assert.equal(toDisplayPayrollRows('matsuyama', [raw])[0], raw);
  assert.equal(toDisplayPayrollRows('shikoku', [raw])[0], raw);
  // 2026-11-13より前に取り込んだ行(transport2Amountなし)はそのまま
  const old = payroll({ salaryTransport: 8000 });
  assert.equal(toDisplayPayrollRows('osaka', [old])[0], old);
});

test('大阪: 読み替えても粗利は変わらず、交通費(自社負担)から実費が抜けて給与総額の側に入る', () => {
  const raw = payroll({ paymentAmount: 235280, salaryTransport: 5380, transport2Amount: 5380 });
  const [before] = calculateGrossProfit([raw], [billing()]);
  const [after] = calculateGrossProfit(toDisplayPayrollRows('osaka', [raw]), [billing()]);
  assert.equal(after.grossProfitExTax, before.grossProfitExTax);
  assert.equal(after.grossProfitIncTax, before.grossProfitIncTax);
  assert.equal(before.salaryTransport, 5380);
  assert.equal(after.salaryTransport, 0);
});

test('大阪: 交通費2の枠で払った立替金(土井さんの形)を、読み替え後に交通費から二重に除かない', () => {
  const raw = payroll({ staffNo: '20011478', paymentAmount: 322954, salaryTransport: 50454, transport2Amount: 29374 });
  const b = billing({ staffNo: '20011478', billingAmountExTax: 351451, paymentAmount: 322954, socialInsuranceBilling: 38000, billingTransport: 19164, nonTaxableAmount: 29374, reimbursementAmount: 29374 });
  const [r] = calculateGrossProfit(toDisplayPayrollRows('osaka', [raw]), [b]);
  assert.equal(r.salaryTransport, 21080); // 本当の交通費だけ(読み替え前と同じ)
  assert.equal(r.paymentAmount - r.salaryTransport - r.parkingFee, 272500);
});

// ★2026-12-10: 社保差異アラートの式を取り込み方で分ける。CSVの確認画面から取り込んだ月(請求行に印)は確認画面の検算と同じ式
test('社保差異: CSVで取り込んだ月は労災・拠出金を見込み(アラートなし)、印の無い月(Excel)は今までの式(アラートあり)', () => {
  // 2026-10の実データの形(下元さん): 46列目に実費5,380円。②の社保負担額31,984 = 10,360+18,300+1,954+690+680
  const raw = payroll({
    paymentAmount: 235280,
    salaryTransport: 5380,
    transport2Amount: 5380,
    employmentInsuranceBase: 229900,
    healthInsurance: 10360,
    pensionInsurance: 18300,
    employmentInsurance: 1149,
    socialInsurance: 29809,
  });
  const rows = toDisplayPayrollRows('osaka', [raw]);
  const social = (b: BillingRow, companyId?: 'osaka') =>
    calculateGrossProfit(rows, [b], [], [], 0.1, [], [], [], [], [], 'billing', [], companyId)[0].alerts.filter(
      (a) => a.type === 'SOCIAL_INSURANCE_MISMATCH'
    );
  assert.equal(social(billing({ importSource: 'csv' }), 'osaka').length, 0);
  assert.equal(social(billing(), 'osaka').length, 1); // 印が無ければExcelとみなし今までの式(差額1,370円)
  assert.equal(social(billing({ importSource: 'csv' })).length, 1); // 会社の指定が無ければ今までの式
});
