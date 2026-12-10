/**
 * 派遣事業 粗利・経理管理システム
 * 保存済みの給与データを、画面に出す前に拠点ごとに読み替える (★2026-12-07追加、はまさんの決定)
 *
 * 大阪の①の46列目(2つ目の「交通費」の枠、PayrollRow.transport2Amount)は健診代などの実費で交通費ではないため、
 * 交通費(salaryTransport・paidTransport)から除き、「その他の非課税の支給」(otherNonTaxablePayment)として持たせる。
 * 保存するデータ・取込みの処理(csvParser.ts)・CSV取込み前の確認画面は変えない。粗利は変わらない(支払額・社保負担額は請求データの値)。
 * transport2Amountを持たない行(2026-11-13より前に取り込んだ月)は、そのまま(交通費の内訳が分からないため)。
 */
import type { CompanyId } from '../config/companies';
import { SECOND_TRANSPORT_SLOT_IS_OTHER_NON_TAXABLE } from '../config/payrollColumns';
import type { PayrollRow } from '../types';

/** その拠点で「その他の非課税の支給」とみなす額(交通費2の枠の額。対象外の拠点・枠が空なら0) */
export function otherNonTaxableFromSecondSlot(companyId: CompanyId, p: PayrollRow): number {
  return SECOND_TRANSPORT_SLOT_IS_OTHER_NON_TAXABLE[companyId] ? p.transport2Amount || 0 : 0;
}

/** 表示・計算用に読み替えた給与データ(元の配列・行は変えない) */
export function toDisplayPayrollRows(companyId: CompanyId, rows: PayrollRow[]): PayrollRow[] {
  if (!SECOND_TRANSPORT_SLOT_IS_OTHER_NON_TAXABLE[companyId]) return rows;
  return rows.map((p) => {
    const other = otherNonTaxableFromSecondSlot(companyId, p);
    if (!other) return p;
    return {
      ...p,
      salaryTransport: (p.salaryTransport || 0) - other,
      paidTransport: (p.paidTransport ?? p.salaryTransport ?? 0) - other,
      otherNonTaxablePayment: other,
    };
  });
}
