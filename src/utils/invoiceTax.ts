/**
 * 派遣事業 粗利・経理管理システム
 * CSV取込みの消費税(請求書ごと) (★2026-12-15追加、はまさんの決定。テスト: invoiceTax.test.ts)
 *
 * ④請求一覧CSVは使わず、3拠点とも①②③で取り込む。消費税は請求書(請求番号)ごとに
 * 「(②の請求額 − ③の非課税) × 10% の切り捨て」で出し、その請求書の②の行に課税額(請求額 − 非課税)の比で分ける
 * (円未満切り捨て、端数は課税額が一番大きい行。calculator.tsのallocateByGuide)。行のconsumptionTaxに入れ、
 * calculator.tsが税込額 = 請求額(立替金を除く) + consumptionTax にする。スタナビの請求書の実際の消費税とのずれは許容する(はまさんの判断)。
 * CSV取込み前の確認画面(csvImportCheck.ts)からだけ使う。過去実績Excel取込みの月は今までどおり行ごとの換算(toIncTax)。
 * ★2026-12-15変更(はまさんの承認、案A): 当初は③の小計を元にしていたが、内税の交通費(三菱電機システム・浄化槽協会・電通プロモーション)は
 * ③の小計に税込で入り、②には税抜(÷1.1)で入るため、③の小計では内税の消費税にもう一度税が掛かる。スタナビの請求一覧の消費税は②を元にした額と
 * 一致する(四国2026-07の請求No …5697: 課税売上1,648,781円 = ②の請求額 − 非課税、消費税164,878円)ので、②の請求額を元にする。
 */
import type { BillingRow, InvoicePrintRow } from '../types';
import { allocateByGuide } from './calculator';

const norm = (s: unknown) => String(s ?? '').normalize('NFKC').trim();

/** 課税額 × 税率の切り捨て(マイナスの請求書は0の側へ切り捨て)。浮動小数の誤差を避けるため、税率は百分率の整数で掛ける */
export function invoiceConsumptionTax(taxable: number, taxRate: number): number {
  const v = (Math.abs(taxable) * Math.round(taxRate * 100)) / 100;
  return Math.sign(taxable) * Math.floor(v) || 0;
}

export interface InvoiceTaxResult {
  billingRows: BillingRow[];
  /** 消費税を付けた請求書の数と、その消費税の合計 */
  invoiceCount: number;
  totalTax: number;
  /** ③に請求書が無く、行ごとの換算のままにした②の請求No(請求額が0の行は除く) */
  missingBillingNos: string[];
}

/**
 * @param skip 請求書ごとの計算から外す行(暦月の額にした行。消費税はcalendarMonthBilling.tsが行ごとに付ける)。外した行の受注番号の③の非課税も除く
 */
export function applyInvoiceConsumptionTax(
  billingRows: BillingRow[],
  invoiceRows: InvoicePrintRow[],
  taxRate = 0.1,
  skip: (b: BillingRow) => boolean = () => false
): InvoiceTaxResult {
  const invoicesByNo = new Map<string, InvoicePrintRow[]>();
  invoiceRows.forEach((i) => {
    const no = norm(i.billingNo);
    if (no) invoicesByNo.set(no, [...(invoicesByNo.get(no) || []), i]);
  });
  const rowsByNo = new Map<string, number[]>();
  const skippedOrders = new Set(billingRows.filter(skip).map((b) => norm(b.orderNo)).filter(Boolean));
  billingRows.forEach((b, i) => {
    const no = norm(b.billingNo);
    if (no && !skip(b)) rowsByNo.set(no, [...(rowsByNo.get(no) || []), i]);
  });

  const out = billingRows.map((b) => ({ ...b }));
  let invoiceCount = 0;
  let totalTax = 0;
  const missingBillingNos: string[] = [];
  rowsByNo.forEach((idxs, no) => {
    const invs = invoicesByNo.get(no)?.filter((i) => !(i.orderNo && skippedOrders.has(norm(i.orderNo))));
    if (!invs) {
      if (idxs.some((i) => (out[i].billingAmountExTax || 0) !== 0)) missingBillingNos.push(no);
      return;
    }
    const tax = invoiceConsumptionTax(
      idxs.reduce((s, i) => s + (out[i].billingAmountExTax || 0), 0) - invs.reduce((s, i) => s + (i.nonTaxableAmount || 0), 0),
      taxRate
    );
    // 行の課税額(比の目安): 行に非課税の額が無ければ、同じ請求書の同じ受注番号の③の非課税を引く
    const taxable = idxs.map((i) => {
      const b = out[i];
      const nonTaxable =
        b.nonTaxableAmount ??
        invs.filter((inv) => inv.orderNo && norm(inv.orderNo) === norm(b.orderNo)).reduce((s, inv) => s + (inv.nonTaxableAmount || 0), 0);
      return Math.max(0, (b.billingAmountExTax || 0) - nonTaxable);
    });
    allocateByGuide(tax, taxable).forEach((t, j) => (out[idxs[j]].consumptionTax = t));
    invoiceCount++;
    totalTax += tax;
  });
  return { billingRows: out, invoiceCount, totalTax, missingBillingNos };
}
