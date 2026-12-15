/**
 * 派遣事業 粗利・経理管理システム
 * CSV取込み(確認画面)で、特定の月だけの調整(config/csvImportAdjustments.ts)を当てる (★2026-12-15追加。テスト: csvImportAdjustments.test.ts)
 */
import type { BillingRow, InvoicePrintRow } from '../types';
import type { CompanyId } from '../config/companies';
import { INCLUSIVE_TRANSPORT_IN_NON_TAXABLE, InclusiveTransportInNonTaxable } from '../config/csvImportAdjustments';
import { staffKey } from './csvImportRules';

const norm = (s: unknown) => String(s ?? '').normalize('NFKC').trim();

export interface CsvAdjustmentResult {
  billingRows: BillingRow[];
  invoiceRows: InvoicePrintRow[];
  notes: string[];
  warnings: string[];
}

/**
 * ③の非課税の欄に入った内税の交通費を、Excelと同じく税抜にする: 内税の消費税分(切り捨て(金額 ÷ 11))を②の請求額から引き、
 * ③のその行の非課税を外す。③の金額が一覧の額とちょうど一致したときだけ当てる。
 */
export function applyCsvImportAdjustments(
  companyId: CompanyId,
  targetMonth: string,
  billingRows: BillingRow[],
  invoiceRows: InvoicePrintRow[],
  list: InclusiveTransportInNonTaxable[] = INCLUSIVE_TRANSPORT_IN_NON_TAXABLE
): CsvAdjustmentResult {
  const notes: string[] = [];
  const warnings: string[] = [];
  const bills = billingRows.map((b) => ({ ...b }));
  const invs = invoiceRows.map((i) => ({ ...i }));
  list
    .filter((a) => a.companyId === companyId && a.targetMonth === targetMonth)
    .forEach((a) => {
      const label = `${a.note}(受注番号 ${a.orderNo}・スタッフ …${a.staffNo.slice(-4)})`;
      const lines = invs.filter((i) => norm(i.orderNo) === a.orderNo && staffKey(i.staffNo) === staffKey(a.staffNo));
      const nonTaxable = lines.reduce((s, i) => s + (i.nonTaxableAmount || 0), 0);
      const bill = bills.find(
        (b) => norm(b.orderNo) === a.orderNo && staffKey(b.staffNo) === staffKey(a.staffNo) && norm(b.clientCode) === a.clientCode && (b.billingAmountExTax || 0) !== 0
      );
      if (lines.length === 0 || !bill || nonTaxable !== a.nonTaxableAmount) {
        warnings.push(
          `${label}: ③の非課税が${nonTaxable.toLocaleString()}円(見込み${a.nonTaxableAmount.toLocaleString()}円)${bill ? '' : '・②に行が無い'}ため、内税の交通費の調整をしませんでした。`
        );
        return;
      }
      const tax = Math.floor(a.nonTaxableAmount / 11);
      bill.billingAmountExTax = (bill.billingAmountExTax || 0) - tax;
      lines.forEach((i) => (i.nonTaxableAmount = 0));
      notes.push(`${label}: ③の非課税の${a.nonTaxableAmount.toLocaleString()}円を内税の交通費とみなし、税抜の売上から${tax.toLocaleString()}円を引きます(Excelと同じ)。`);
    });
  return { billingRows: bills, invoiceRows: invs, notes, warnings };
}
