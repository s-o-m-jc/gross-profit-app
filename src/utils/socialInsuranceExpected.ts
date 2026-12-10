/**
 * 派遣事業 粗利・経理管理システム
 * スタナビの②(出力オプション付き)の社保負担額を、①の給与データから見込む式 (★2026-12-10、確認画面の検算から切り出し)
 *
 * 見込み = 本人の健保・介護・年金 + 会社の雇用保険(本人が加入している人だけ、雇用保険対象額 × 事業主の率)
 *        + 労災(総支給額から「その他の非課税の支給」(大阪の46列目の実費)を除いた額 × 率)
 *        + 子ども・子育て拠出金(厚生年金の標準報酬 × 率。標準報酬は本人の厚生年金 ÷ 9.15%で推定)
 * 率は拠点ごと(config/socialInsuranceCheck.ts。大阪: 労災0.3%・拠出金0.34%、松山: 労災0.3%・拠出金なし)。
 * 使う場所: CSV取込み前の確認画面の検算2(csvImportCheck.ts)と、CSVの確認画面から取り込んだ月の社保差異アラート(calculator.ts)。
 * Excelで取り込んだ月の社保差異アラートは、calculator.tsの今までの式のまま。
 */
import type { CompanyId } from '../config/companies';
import { employerEmploymentInsuranceRate } from '../config/employmentInsuranceRates';
import {
  CSV_CHECK_CHILD_CONTRIBUTION_RATES,
  CSV_CHECK_WORKERS_COMP_RATES,
  PENSION_EMPLOYEE_RATE,
  workersCompRate,
} from '../config/socialInsuranceCheck';
import type { PayrollRow } from '../types';
import { otherNonTaxableFromSecondSlot } from './payrollDisplay';

export interface CsvSocialInsuranceExpectation {
  expected: number;
  personalHealthPension: number;
  employerEi: number;
  workersComp: number;
  childContribution: number;
  eiRate: number;
  wcRate: number;
  childRate: number;
}

export function expectCsvSocialInsurance(companyId: CompanyId, p: PayrollRow, targetMonth: string): CsvSocialInsuranceExpectation {
  const eiRate = employerEmploymentInsuranceRate(targetMonth);
  const wcRate = workersCompRate(CSV_CHECK_WORKERS_COMP_RATES[companyId], targetMonth);
  const childRate = workersCompRate(CSV_CHECK_CHILD_CONTRIBUTION_RATES[companyId], targetMonth);
  const gross = p.paymentAmount || 0;
  const eiBase = p.employmentInsuranceBase && p.employmentInsuranceBase > 0 ? p.employmentInsuranceBase : gross;
  const personalHealthPension = (p.healthInsurance || 0) + (p.nursingInsurance || 0) + (p.pensionInsurance || 0);
  const employerEi = (p.employmentInsurance || 0) > 0 ? Math.round(eiBase * eiRate) : 0;
  const workersComp = Math.round((gross - otherNonTaxableFromSecondSlot(companyId, p)) * wcRate);
  const childContribution = Math.round(Math.round((p.pensionInsurance || 0) / PENSION_EMPLOYEE_RATE) * childRate);
  return {
    expected: personalHealthPension + employerEi + workersComp + childContribution,
    personalHealthPension,
    employerEi,
    workersComp,
    childContribution,
    eiRate,
    wcRate,
    childRate,
  };
}
