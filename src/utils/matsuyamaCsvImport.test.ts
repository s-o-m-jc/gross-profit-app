/**
 * 松山のCSV直接取込みの規則のテスト(npm test)。ダミーのCSV・行だけを使う(実データは使わない)。
 * 2026-11-26: ①の交通費の列(拠点ごと)、③の交通費+課税１、受注が分かれた契約のまとめ、立替金。
 * (④の請求書ごとの消費税は2026-12-15にやめた。③の請求書ごとの消費税のテストは invoiceTax.test.ts)
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parsePayrollCsv, parseInvoicePrintCsv } from './csvParser';
import { PAYROLL_TRANSPORT_COLUMNS } from '../config/payrollColumns';
import { applyMatsuyamaCsvRules } from './matsuyamaCsvImport';
import { BillingRow, InvoicePrintRow, PayrollRow } from '../types';

const head = (cols: string[]) => cols.join(',');

test('①の交通費: 松山は31列目「交通費」+46列目「非課税他１」を読む。設定の無い拠点は今までの読み方のまま', () => {
  const matsuyama = `${head(['スタッフ番号', '総支給額', '交通費', '課税他２', '非課税他１', '非課税他２', '立替金', '支払日'])}\n30000001,210000,1000,0,5000,0,0,2026/08/14\n`;
  const [m] = parsePayrollCsv(matsuyama, 'a.csv', { transportColumns: PAYROLL_TRANSPORT_COLUMNS.matsuyama });
  assert.equal(m.salaryTransport, 6000);
  assert.equal(m.paidTransport, 6000);
  assert.equal(m.transport2Amount, 5000);
  // 設定を渡さない(今までの読み方)と「非課税他１」は読まない
  assert.equal(parsePayrollCsv(matsuyama, 'a.csv')[0].salaryTransport, 1000);
  // 大阪・四国の形(「交通費」が2つ)は設定が無いので、今までどおり2つを合計する
  assert.equal(PAYROLL_TRANSPORT_COLUMNS.osaka, undefined);
  assert.equal(PAYROLL_TRANSPORT_COLUMNS.shikoku, undefined);
  const osaka = `${head(['スタッフ番号', '総支給額', '交通費', '駐車場代', '交通費課税', '交通費', '通信費', '支払日'])}\n20000001,210000,1000,0,0,3000,0,2026/08/14\n`;
  const [o] = parsePayrollCsv(osaka, 'b.csv', { transportColumns: PAYROLL_TRANSPORT_COLUMNS.osaka });
  assert.equal(o.salaryTransport, 4000);
  assert.equal(o.transport2Amount, 3000);
  // 松山のExcel(未払計上表の見出し「交通費1」「交通費2」)も、設定の候補で同じ値になる
  const excelStyle = `${head(['スタッフ番号', '総支給額', '交通費1', '交通費課税', '交通費2', '支給日'])}\n30000001,210000,0,0,5000,2026/08/14\n`;
  assert.equal(parsePayrollCsv(excelStyle, 'c.csv', { transportColumns: PAYROLL_TRANSPORT_COLUMNS.matsuyama })[0].salaryTransport, 5000);
  assert.equal(parsePayrollCsv(excelStyle, 'c.csv')[0].salaryTransport, 5000);
});

test('①の交通費の列が見つからないとき、「交通費課税」を交通費として読まない', () => {
  const csv = `${head(['スタッフ番号', '総支給額', '交通費課税', '支払日'])}\n30000001,210000,7000,2026/08/14\n`;
  assert.equal(parsePayrollCsv(csv, 'a.csv')[0].salaryTransport, 0);
});

test('③の課税１－金額と小計を読む', () => {
  const csv = `${head(['クライアント番号', '受注番号', 'スタッフ番号', '時間内－単価', '交通費－金額', '課税１－金額', '非課税１－金額', '小計', '請求番号'])}\n30000010,31000001,30000001,2000,100,613,0,160713,30007001\n`;
  const [i] = parseInvoicePrintCsv(csv, 'x.csv');
  assert.equal(i.taxable1Amount, 613);
  assert.equal(i.subtotal, 160713);
  assert.equal(i.transportAmount, 100);
});

const bill = (o: Partial<BillingRow>): BillingRow =>
  ({
    billingNo: '30007001',
    targetMonth: '2026-07',
    staffNo: '30000001',
    staffName: 'テスト',
    clientCode: '30000010',
    clientName: 'テスト社',
    orderNo: '31000001',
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
  ({ billingNo: '30007001', targetMonth: '2026-07', invoiceIssueDate: '', paymentDueDate: '', printStatus: '印刷済', sentStatus: '送付済', unitPrice: 1900, ...o }) as InvoicePrintRow;
const pay = (o: Partial<PayrollRow>): PayrollRow => ({ targetMonth: '2026-07', staffNo: '30000001', paymentAmount: 0, socialInsurance: 0, ...o }) as PayrollRow;

test('受注番号が分かれた同じ契約(支払額のある行が1つ)を1行にまとめ、交通費は③の交通費+課税１の合計', () => {
  const billings = [
    bill({ orderNo: '31000001', orderName: '事務', billingAmountExTax: 108142, paymentAmount: 0 }),
    bill({ orderNo: '31000002', orderName: '事務(新)', billingAmountExTax: 180737, paymentAmount: 239462, socialInsuranceBilling: 30000, paidLeaveDaysUsed: 1.5 }),
  ];
  const invoices = [
    inv({ orderNo: '31000001', staffNo: '30000001', transportAmount: 2455, taxable1Amount: 0, nonTaxableAmount: 0 }),
    inv({ orderNo: '31000002', staffNo: '30000001', transportAmount: 0, taxable1Amount: 613, nonTaxableAmount: 0 }),
  ];
  const r = applyMatsuyamaCsvRules([pay({ paymentAmount: 239462 })], billings, invoices);
  assert.equal(r.billingRows.length, 1);
  const [b] = r.billingRows;
  assert.equal(b.orderNo, '31000002'); // 支払額のある行の受注番号を残す
  assert.equal(b.orderName, '事務(新)');
  assert.equal(b.billingAmountExTax, 288879);
  assert.equal(b.paymentAmount, 239462);
  assert.equal(b.socialInsuranceBilling, 30000);
  assert.equal(b.paidLeaveDaysUsed, 1.5);
  assert.equal(b.billingTransport, 2455 + 613);
  assert.deepEqual(r.mergedGroups, [{ staffNo: '30000001', billingNo: '30007001', orderNos: ['31000001', '31000002'] }]);
  // ③の交通費も、課税１を含めた額にする
  assert.deepEqual(r.invoiceRows.map((i) => i.transportAmount), [2455, 613]);
});

test('支払額のある行が2つ以上なら、まとめない', () => {
  const billings = [
    bill({ orderNo: '31000001', billingAmountExTax: 100, paymentAmount: 50 }),
    bill({ orderNo: '31000002', billingAmountExTax: 200, paymentAmount: 80 }),
  ];
  const r = applyMatsuyamaCsvRules([], billings, []);
  assert.equal(r.billingRows.length, 2);
  assert.equal(r.mergedGroups.length, 0);
});

test('立替金: ①の立替金の欄と同額の③の非課税だけを立替金にし、①の交通費の枠とは比べない', () => {
  const invoices = [
    inv({ orderNo: '31000001', staffNo: '30000001', nonTaxableAmount: 5000 }),
    inv({ billingNo: '30007002', orderNo: '31000002', staffNo: '30000002', nonTaxableAmount: 4000 }),
  ];
  const billings = [
    bill({ orderNo: '31000001', billingAmountExTax: 105000, paymentAmount: 80000 }),
    bill({ billingNo: '30007002', staffNo: '30000002', orderNo: '31000002', billingAmountExTax: 104000, paymentAmount: 80000 }),
  ];
  const payrolls = [
    pay({ staffNo: '30000001', reimbursement: 5000 }),
    // 交通費の枠(非課税他１)が同額でも、立替金にはしない
    pay({ staffNo: '30000002', reimbursement: 0, salaryTransport: 4000, transport2Amount: 4000 }),
  ];
  const r = applyMatsuyamaCsvRules(payrolls, billings, invoices);
  assert.deepEqual(
    r.billingRows.map((b) => [b.nonTaxableAmount, b.reimbursementAmount]),
    [[5000, 5000], [4000, undefined]]
  );
});
