/**
 * 派遣事業 粗利・経理管理システム
 * 締め日が月末でない取引先の売上を、Excelと同じく暦月(1日〜末日)の額にする (★2026-12-15追加。設定は config/calendarMonthBilling.ts。
 * テスト: calendarMonthBilling.test.ts)
 *
 * 暦月の額 = 区分ごとに切り捨て(①の時間 × 請求単価)の合計 + ③の交通費(内税の取引先は ROUNDUP(÷1.1))。
 * - ①の時間はスタッフ単位の1日〜末日(時間内・時間外+休日出・深夜内・深夜外)。請求単価は③の時間内の単価で、時間外・深夜内は×1.25、
 *   深夜外は×1.5の切り捨て(Excelのスタッフ別シートの式。③の単価とも同じ)。
 * - ③の交通費は、その取引先の②の行の受注番号の③の行の合計(締め日の期間の請求の額のまま。Excelと同じ)。
 * - 額は、そのスタッフのその取引先の②の行のうち支払額のある行に置き、ほかの行は0にする(経理の手直しと同じ)。
 *   ③の非課税(相殺など)はExcelの額に入っていないので、その行の非課税は0にする。消費税は行ごとに額の10%の切り捨て。
 * - 次のときは暦月にせず②の額のまま(警告): ①に行が無い、同じ月にほかの取引先でも請求・支払がある(①を分けられない)、
 *   ③の時間内の単価が行によって違う(Excelは1つ目の契約の単価で計算していたが、どれが1つ目かをCSVから決められない)、③に立替金がある。
 */
import type { BillingRow, InvoicePrintRow, PayrollRow } from '../types';
import type { CompanyId } from '../config/companies';
import {
  CALENDAR_MONTH_BILLING_CLIENTS,
  CalendarMonthBillingClient,
  CLOSING_RULES_CHECKED_COMPANIES,
  FISCAL_YEAR_END_ONLY_CLIENTS,
} from '../config/calendarMonthBilling';
import { staffKey } from './csvImportRules';

const norm = (s: unknown) => String(s ?? '').normalize('NFKC').trim();
const minutes = (hours: number | undefined) => Math.round((hours || 0) * 60);
/** 時間(分) × 単価の切り捨て */
const laborAmount = (mins: number, price: number) => Math.floor((mins * price) / 60);

/** 区分ごとに切り捨て(①の時間 × 単価)の合計。単価は時間内の単価から Excel の式で出す */
export function calendarMonthLabor(p: PayrollRow, basePrice: number): number {
  const overtimePrice = Math.floor((basePrice * 125) / 100);
  const lateNightOvertimePrice = Math.floor((basePrice * 150) / 100);
  return (
    laborAmount(minutes(p.regularHours), basePrice) +
    laborAmount(minutes(p.overtimeHours) + minutes(p.holidayWorkHours), overtimePrice) +
    laborAmount(minutes(p.nightHours), overtimePrice) +
    laborAmount(minutes(p.nightOvertimeHours), lateNightOvertimePrice)
  );
}

/** 内税の交通費を税抜にする: ROUNDUP(金額 ÷ 1.1) */
export const exclusiveTransport = (amount: number) => Math.ceil((amount * 10) / 11);

export interface CalendarMonthResult {
  billingRows: BillingRow[];
  /** 暦月の額にした行(消費税を請求書ごとの計算から外すため) */
  adjustedRows: Set<BillingRow>;
  notes: string[];
  warnings: string[];
}

export function applyCalendarMonthBilling(
  companyId: CompanyId,
  targetMonth: string,
  payrollRows: PayrollRow[],
  billingRows: BillingRow[],
  invoiceRows: InvoicePrintRow[],
  /** 月末締めでない③のファイルの受注番号(扱いが未確認の取引先の警告に使う) */
  nonMonthEndOrderNos: Set<string> = new Set(),
  clients: CalendarMonthBillingClient[] = CALENDAR_MONTH_BILLING_CLIENTS
): CalendarMonthResult {
  const notes: string[] = [];
  const warnings: string[] = [];
  const out = billingRows.map((b) => ({ ...b }));
  const adjustedRows = new Set<BillingRow>();
  const targets = clients.filter((c) => c.companyId === companyId && targetMonth >= c.fromMonth);
  const payrollByStaff = new Map(payrollRows.map((p) => [staffKey(p.staffNo), p]));
  const invoicesByOrder = new Map<string, InvoicePrintRow[]>();
  invoiceRows.forEach((i) => {
    if (i.orderNo) invoicesByOrder.set(norm(i.orderNo), [...(invoicesByOrder.get(norm(i.orderNo)) || []), i]);
  });

  targets.forEach((client) => {
    const rows = out.filter((b) => norm(b.clientCode) === client.clientCode);
    const staffs = [...new Set(rows.map((b) => staffKey(b.staffNo)).filter(Boolean))];
    let count = 0;
    let before = 0;
    let after = 0;
    staffs.forEach((staff) => {
      const own = rows.filter((b) => staffKey(b.staffNo) === staff);
      const label = `${client.name}(${client.closing})のスタッフ …${staff.slice(-4)}`;
      const skip = (why: string) => warnings.push(`${label}: ${why}ため、暦月の額にせず②の額(締め日の期間)のまま取り込みます。Excelと合わない可能性があります。`);
      const p = payrollByStaff.get(staff);
      if (!p) return skip('①に行が無い');
      const others = out.filter(
        (b) => staffKey(b.staffNo) === staff && norm(b.clientCode) !== client.clientCode && ((b.billingAmountExTax || 0) !== 0 || (b.paymentAmount || 0) !== 0)
      );
      if (others.length > 0) return skip(`同じ月にほかの取引先(${[...new Set(others.map((b) => b.clientName))].join('・')})でも請求・支払があり、①の時間を分けられない`);
      const invs = own.flatMap((b) => (b.orderNo ? invoicesByOrder.get(norm(b.orderNo)) || [] : []));
      if (invs.length === 0) return skip('③に行が無い');
      const prices = [...new Set(invs.map((i) => i.unitPrice).filter((v) => v > 0))];
      if (prices.length !== 1) return skip(prices.length === 0 ? '③に時間内の単価が無い' : `③の時間内の単価が行によって違う(${prices.join('・')}円)`);
      if (invs.some((i) => (i.reimbursementAmount || 0) !== 0)) return skip('③に立替金がある');
      const transport = invs.reduce((s, i) => s + (i.transportAmount || 0), 0);
      const amount = calendarMonthLabor(p, prices[0]) + (client.inclusiveTransport ? exclusiveTransport(transport) : transport);
      const original = own.reduce((s, b) => s + (b.billingAmountExTax || 0), 0);
      const primary = [...own].sort((a, b) => Math.abs(b.paymentAmount || 0) - Math.abs(a.paymentAmount || 0))[0];
      own.forEach((b) => {
        b.calendarMonthOriginalAmount = b.billingAmountExTax || 0;
        b.billingAmountExTax = b === primary ? amount : 0;
        b.nonTaxableAmount = 0;
        b.reimbursementAmount = undefined;
        b.consumptionTax = b === primary ? Math.floor(amount / 10) : 0;
        adjustedRows.add(b);
      });
      count++;
      before += original;
      after += amount;
    });
    if (count > 0) {
      notes.push(
        `${client.name}(${client.closing})の${count}人は、Excelと同じく暦月(1日〜末日)の額にします: ①の時間 × ③の単価(区分ごとに切り捨て) + ③の交通費` +
          `${client.inclusiveTransport ? '(内税のため1.1で割って切り上げ)' : ''}。②の額 ¥${before.toLocaleString()} → ¥${after.toLocaleString()}(${after - before >= 0 ? '+' : ''}${(after - before).toLocaleString()})`
      );
    }
  });

  // 締め日が月末でない請求のうち、扱い(暦月にするか、決算月だけ調整するか)が決まっていない取引先
  if (CLOSING_RULES_CHECKED_COMPANIES.includes(companyId)) {
    const known = new Set([
      ...clients.filter((c) => c.companyId === companyId).map((c) => c.clientCode),
      ...FISCAL_YEAR_END_ONLY_CLIENTS.filter((c) => c.companyId === companyId).map((c) => c.clientCode),
    ]);
    const unknown = new Map<string, string>();
    out.forEach((b) => {
      if (b.orderNo && nonMonthEndOrderNos.has(norm(b.orderNo)) && !known.has(norm(b.clientCode)) && (b.billingAmountExTax || 0) !== 0) {
        unknown.set(norm(b.clientCode), b.clientName);
      }
    });
    if (unknown.size > 0) {
      warnings.push(
        `締め日が月末でない取引先で、Excelでの扱い(毎月暦月の額にするか、②の額のままか)が決まっていないものがあります: ${[...unknown.entries()]
          .map(([code, name]) => `${name}(${code})`)
          .join('・')}。②の額(締め日の期間)のまま取り込みます。はまさんに確認してください。`
      );
    }
  }
  return { billingRows: out, adjustedRows, notes, warnings };
}
