/**
 * 派遣事業 粗利・経理管理システム
 * 粗利計算 & 監査エンジン
 *
 * 2026-08-20: 実データ検証(要件整理ドキュメント11章)により、請求支払一覧CSVの
 * 「支払額」「社保負担額」は既に契約(受注)単位で正しく配分された値であることが
 * 判明したため、給与CSVと突合して按分配賦する設計から、請求CSV側の値をそのまま
 * 信頼する設計に変更した。給与CSVは駐車場代・退職金(契約に紐付かない月次原価)と、
 * 有給手当・有給日数(参考表示/検算用)の取得元としてのみ使用する。
 */

import { employerEmploymentInsuranceRate } from '../config/employmentInsuranceRates';
import { buildStaffReadingMap } from './staffReading';
import { WorkersCompRate, workersCompRate } from '../config/socialInsuranceCheck';
import type { CompanyId } from '../config/companies';
import { expectCsvSocialInsurance } from './socialInsuranceExpected';
import {
  PayrollRow,
  BillingRow,
  InvoicePrintRow,
  RetirementRow,
  ReferralFeeRow,
  LeaveCompensationRow,
  LeaveAllowanceRow,
  NextMonthAdjustmentRow,
  PersonInChargeRow,
  TransportExTaxOverrideRow,
  GrossProfitResult,
  AuditAlert,
  FiscalYearSummary,
  MonthlyTrend,
  ClientRanking,
} from '../types';

// 環境変数からのデフォルト値取得 (Vite環境変数要件遵守)
const DEFAULT_TAX_RATE = Number(import.meta.env?.VITE_DEFAULT_TAX_RATE || '0.1');
const LOW_MARGIN_THRESHOLD = Number(import.meta.env?.VITE_LOW_MARGIN_THRESHOLD || '10');

// 社保負担額の検算許容誤差 (これを超える差異はSOCIAL_INSURANCE_MISMATCHとして警告)
const SOCIAL_INSURANCE_TOLERANCE = 500;

// 決算開始月のフォールバック既定値。会社ごとの実際の決算開始月はsrc/config/companiesの
// 設定テーブルで管理しており、App.tsxから毎回startFiscalMonth引数として明示的に渡される。
// この定数は引数省略時(未使用箇所からの呼び出し等)のための保険的な既定値。
const FALLBACK_FISCAL_START_MONTH = '04';

/** 実行時点の年 + 決算開始月から、デフォルトの決算期開始年月("YYYY-MM")を組み立てる */
function getDefaultFiscalYearStart(): string {
  const currentYear = new Date().getFullYear();
  return `${currentYear}-${FALLBACK_FISCAL_START_MONTH.padStart(2, '0')}`;
}

/**
 * 決算期開始年月("YYYY-MM")から、その決算期に属するmonthsCount ヶ月分の対象年月("YYYY-MM")配列を
 * 組み立てる。calculateFiscalYearSummaryの期間フィルタと、UI側(月次粗利明細一覧の
 * 「年間(決算期)」表示切替)の両方から共通で使う。
 */
export function getFiscalYearMonths(
  startFiscalMonth: string = getDefaultFiscalYearStart(),
  monthsCount: number = 12
): string[] {
  const targetMonths: string[] = [];
  const [startYearStr, startMonthStr] = startFiscalMonth.split('-');
  let currentYear = parseInt(startYearStr, 10);
  let currentMonth = parseInt(startMonthStr, 10);

  for (let i = 0; i < monthsCount; i++) {
    const yStr = currentYear.toString();
    const mStr = currentMonth < 10 ? `0${currentMonth}` : `${currentMonth}`;
    targetMonths.push(`${yStr}-${mStr}`);

    currentMonth++;
    if (currentMonth > 12) {
      currentMonth = 1;
      currentYear++;
    }
  }
  return targetMonths;
}

/**
 * 監査アラートのうち、実際に確認・対応が必要な重要度('warning'|'error')だけを判定する。
 * severity='info'(社保負担額の差異検出・20日締重複統合ログ等、あくまで参考・透明化目的のログ)は
 * カウントに含めない。
 *
 * ★2026-08-26: 「月次粗利明細一覧の監査ステータスがほぼ全件『要確認』になる」不具合の原因調査結果、
 * UI側(監査ステータス列・ヘッダーの要確認バッジ)が `alerts.length > 0` (=info含む全アラート)を
 * そのまま「要確認」判定に使っていたことが判明した。実データでは社保負担額の突合(info)がほぼ全件で
 * 差異を検出するため、対応不要な参考ログまで「要確認」に見えてしまっていた。severityで
 * warning/errorのみを実際の要確認対象とすることで、本来対応が必要な項目だけが強調されるようにする。
 */
export function hasActionableAlerts(alerts: AuditAlert[]): boolean {
  return alerts.some((a) => a.severity === 'warning' || a.severity === 'error');
}

/** 契約の請求＠・支払＠が前の月からこの割合を超えて変わったら警告する(★2026-10-06追加) */
export const UNIT_PRICE_CHANGE_THRESHOLD = 0.1;

export function countActionableAlerts(alerts: AuditAlert[]): number {
  return alerts.filter((a) => a.severity === 'warning' || a.severity === 'error').length;
}

interface MergedBillingRow extends BillingRow {
  mergedRowCount: number;   // 統合された請求行数 (1なら統合なし)
  mergedOrderNos: string[]; // 統合元の受注番号一覧
}

/**
 * 20日締による重複行の統合処理。
 *
 * 実データ検証(要件整理ドキュメント11-4)により、重複行は受注番号が異なる一方、
 * 対象月・請求No・スタッフNo・クライアント番号・受注名称は一致することが確認できた。
 * ただし「請求No＋スタッフNo＋クライアント番号」だけをキーにすると、同一クライアントへの
 * 正当な複数契約まで誤って合算してしまう恐れがあるため、受注名称も一致条件に含める
 * 暫定ルールとする(運用者未確定・要継続検証。統合が発生した行にはDUPLICATE_MERGEDアラートを付与し、
 * 監査パネルで目視確認できるようにしている)。
 */
/**
 * 支払＠ = 時間内(金額) ÷ 時間内時間。時間内時間が0なら0(0除算回避)。
 * ★2026-09-29追加: 時間内時間は[h]:mm書式のExcelセル(経過日数)を×24した実数で、時間内(金額)は
 * 円単位に丸め済みのため、割り算の結果に 1460.004208… のような端数が出る。元Excelの「支払＠」は
 * 円単位の整数(大阪の実データで確認済み)なので、円単位に四捨五入する。
 */
export function calcPayUnitPrice(p: PayrollRow): number {
  // ★2026-10-01追加: 元ファイルの支払＠で固定されている行(四国の売上実績一覧表由来)はその値を使う
  if (p.payUnitPrice !== undefined) return p.payUnitPrice;
  return p.regularHours > 0 ? Math.round(p.regularAmount / p.regularHours) : 0;
}

/**
 * 雇保(会社負担)= 雇用保険の対象額 × 事業主の雇用保険料率(円未満四捨五入)。★2026-09-29追加。
 * - 対象額: 給与データの「雇用保険対象額」をこの行の支払額の比で按分した額(同月複数契約のスタッフのため)。
 *   給与データに雇用保険対象額が無い場合(古い形式)は、この行の支払額。大阪の元Excelは「(給与+交通費)×料率」
 *   (=支払額×料率)に、対象外の手当を手作業で差し引いた数式(例: 2024-10 (給与+交通費−5,048)×0.95%)が混じるが、
 *   雇用保険対象額を使えばその調整も自動で反映される。
 * - 本人の雇用保険(給与データの控除額)が0円のスタッフは未加入とみなして0(大阪の元Excelの雇保列と全1,954行で
 *   一致を確認済み)。給与データが無い、または本人の雇用保険の内訳が無い(四国の売上実績一覧表から取り込んだ月)
 *   場合も加入を判定できないため0。
 * - 社保負担額(雇用保険込み)を超えないようにする(健保・年金に未加入で雇用保険のみのスタッフは社保負担額=雇保
 *   そのもので、四捨五入の差で「社保=社保負担額−雇保」が−1円にならないようにするため)。
 */
function calcEmployerEmploymentInsurance(
  paymentAmount: number,
  staffPaymentTotal: number,
  socialInsurance: number,
  payroll: PayrollRow | undefined,
  targetMonth: string
): number {
  if (!payroll || !(payroll.employmentInsurance > 0)) return 0;
  const base =
    payroll.employmentInsuranceBase && payroll.employmentInsuranceBase > 0 && staffPaymentTotal > 0
      ? (payroll.employmentInsuranceBase * paymentAmount) / staffPaymentTotal
      : paymentAmount;
  const amount = Math.round(base * employerEmploymentInsuranceRate(targetMonth));
  return Math.max(0, Math.min(amount, socialInsurance));
}

/**
 * スタッフ×月の金額(total)を、契約の行ごとの目安(guides、0以上)の比で分ける(円未満切り捨て、端数は目安の最も大きい行)。
 * 目安の合計がtotalと同じなら目安そのものになる。目安がすべて0なら最初の行に全額。★2026-10-05追加
 */
export function allocateByGuide(total: number, guides: number[]): number[] {
  const guideTotal = guides.reduce((s, v) => s + v, 0);
  if (guides.length === 0) return [];
  if (guideTotal <= 0) return guides.map((_, i) => (i === 0 ? total : 0));
  const shares = guides.map((g) => Math.floor((total * g) / guideTotal));
  shares[guides.indexOf(Math.max(...guides))] += total - shares.reduce((s, v) => s + v, 0);
  return shares;
}

/**
 * 請求額(税抜)の税込換算。★2026-11-12追加(はまさん確認の業務ルール): 立替金など非課税欄の請求は消費税を加算しない。
 * 課税分(請求額 − 非課税分)にだけ税率を掛け、非課税分は同額のまま足す。請求する交通費は請求書の課税欄に
 * 税抜(税込とみなして割り戻した額)で入っているので、他の課税分と同じく税が掛かる。自社負担の交通費は請求額に無い。
 */
export function toIncTax(exTax: number, nonTaxable: number, taxRate: number): number {
  return Math.round((exTax - nonTaxable) * (1 + taxRate)) + nonTaxable;
}

function mergeDuplicateBillingRows(billings: BillingRow[]): MergedBillingRow[] {
  const groups = new Map<string, BillingRow[]>();
  billings.forEach((b) => {
    const key = `${b.targetMonth}_${b.billingNo}_${b.staffNo}_${b.clientCode}_${b.orderName}`;
    const arr = groups.get(key) || [];
    arr.push(b);
    groups.set(key, arr);
  });

  const merged: MergedBillingRow[] = [];
  groups.forEach((rows) => {
    if (rows.length === 1) {
      merged.push({
        ...rows[0],
        mergedRowCount: 1,
        mergedOrderNos: rows[0].orderNo ? [rows[0].orderNo] : [],
      });
      return;
    }

    const base = rows[0];
    // 交通費は、同じ受注番号の重複行(締日で分かれた同じ契約)間では同額のはずなので合算せず最大値を1行分として採用し、
    // 受注番号が違う行同士は別々の交通費なので合計する。
    // ★2026-09-29修正: 以前は受注番号を問わず最大値だけを採っていたが、大阪は請求書の交通費を受注ごとに補うように
    // なったため、2つの受注がまとめられた行で片方の交通費が落ちていた(2024-04 石本 直子さんの345円等)。
    const transportByOrder = new Map<string, number>();
    rows.forEach((r) => transportByOrder.set(r.orderNo || '', Math.max(transportByOrder.get(r.orderNo || '') ?? 0, r.billingTransport || 0)));
    const billingTransport = [...transportByOrder.values()].reduce((s, v) => s + v, 0);

    merged.push({
      ...base,
      billingAmountExTax: rows.reduce((s, r) => s + r.billingAmountExTax, 0),
      // ★2026-11-26追加: 税込額を持つ行(松山のCSV取込みで④の消費税を付けた行。④は2026-12-15にやめた)は税込額も合計する(持たない行は今までどおり計算)
      billingAmountIncTax: rows.some((r) => r.billingAmountIncTax)
        ? rows.reduce((s, r) => s + (r.billingAmountIncTax || 0), 0)
        : undefined,
      // ★2026-12-15追加: CSV取込みで請求書ごとの消費税を分けた行は、消費税も合計する
      consumptionTax: rows.some((r) => r.consumptionTax !== undefined)
        ? rows.reduce((s, r) => s + (r.consumptionTax || 0), 0)
        : undefined,
      paymentAmount: rows.reduce((s, r) => s + r.paymentAmount, 0),
      socialInsuranceBilling: rows.reduce((s, r) => s + r.socialInsuranceBilling, 0),
      paidLeaveDaysUsed: rows.reduce((s, r) => s + r.paidLeaveDaysUsed, 0),
      referralFee: rows.reduce((s, r) => s + r.referralFee, 0),
      workHours: rows.reduce((s, r) => s + r.workHours, 0),
      billingTransport,
      nonTaxableAmount: rows.some((r) => r.nonTaxableAmount !== undefined)
        ? rows.reduce((s, r) => s + (r.nonTaxableAmount || 0), 0)
        : undefined,
      reimbursementAmount: rows.some((r) => r.reimbursementAmount !== undefined)
        ? rows.reduce((s, r) => s + (r.reimbursementAmount || 0), 0)
        : undefined,
      paidTransport: rows.some((r) => r.paidTransport !== undefined)
        ? rows.reduce((s, r) => s + (r.paidTransport || 0), 0)
        : undefined,
      mergedRowCount: rows.length,
      mergedOrderNos: rows.map((r) => r.orderNo).filter(Boolean),
    });
  });

  return merged;
}

/**
 * 月次粗利計算およびデータ結合処理
 */
export function calculateGrossProfit(
  payrolls: PayrollRow[],
  billings: BillingRow[],
  invoices: InvoicePrintRow[] = [],
  retirements: RetirementRow[] = [],
  taxRate: number = DEFAULT_TAX_RATE,
  // 15章: 手入力調整項目(いずれも既存の請求/給与CSVには存在しない、月次原価管理アプリ側だけの
  // 手入力データ)。既存呼び出し元との後方互換のため末尾に追加し、既定値は空配列にしている。
  leaveCompensations: LeaveCompensationRow[] = [],
  leaveAllowances: LeaveAllowanceRow[] = [],
  nextMonthAdjustments: NextMonthAdjustmentRow[] = [],
  // ★2026-09-11追加(23章タスクB「担当者」列復活): クライアント×対象月単位の担当者手入力(上書き)。
  // 存在すれば取り込み元(BillingRow.personInCharge)より優先する。
  personInChargeOverrides: PersonInChargeRow[] = [],
  // ★2026-09-19追加(はまさんの指摘「紹介手数料の手入力が必要」): 対象月・スタッフNo単位の
  // 紹介手数料手入力。retirementsと全く同じ設計・使い方(下記referralFeeMap参照)。
  referralFees: ReferralFeeRow[] = [],
  // ★2026-09-29追加: 行ごとの交通費(税抜)(GrossProfitResult.transportExTax)の元データ。
  // 'billing'=請求交通費(大阪・松山)、'payroll'=給与の支給交通費(四国。スタッフ×月の最初の行にだけ付ける)。
  // 会社ごとの設定はconfig/transportExTax.tsのtransportExTaxSource。
  transportExTaxSource: 'billing' | 'payroll' = 'billing',
  // ★2026-10-01追加: 社保負担額の検算で、請求側の社保負担額に含まれる労災保険の率(松山のみ。
  // config/socialInsuranceCheck.ts)。
  workersCompRates: WorkersCompRate[] = [],
  // ★2026-12-10追加: 会社。CSVの確認画面から取り込んだ月(BillingRow.importSource==='csv')の社保差異アラートを、
  // 確認画面の検算と同じ式(utils/socialInsuranceExpected.ts)で見込むのに使う。未指定ならすべて今までの式
  companyId?: CompanyId
): GrossProfitResult[] {
  // 退職金データのマップ作成 キー: `${targetMonth}_${staffNo}`
  const retirementMap = new Map<string, number>();
  retirements.forEach((r) => {
    const key = `${r.targetMonth}_${r.staffNo}`;
    retirementMap.set(key, (retirementMap.get(key) || 0) + (r.retirementAmount || 0));
  });

  // 紹介手数料データのマップ作成 キー: `${targetMonth}_${staffNo}` (★2026-09-19追加)。
  // retirementMapと全く同じ組み立て方。CSV由来のBillingRow.referralFee(現状は常に0)に
  // 加算する形で使う(下記の各resultsへの反映箇所参照。CSV側に将来値が入るようになっても
  // 二重計上にはならず、両方の合計が使われる設計)。
  const referralFeeMap = new Map<string, number>();
  referralFees.forEach((r) => {
    const key = `${r.targetMonth}_${r.staffNo}`;
    referralFeeMap.set(key, (referralFeeMap.get(key) || 0) + (r.amount || 0));
  });

  // 請求書印刷データのマップ作成 キー: `${targetMonth}_${billingNo}`
  // ★2026-08-21修正: 以前はbillingNoのみをキーにしていたが、複数月データ蓄積アーキテクチャで
  // 複数月分のinvoicesが同時に配列へ渡されるようになったことで、billingNoが月をまたいで
  // (偶然にせよ)重複した場合に、他の月の請求書印刷データを誤って拾ってしまう不具合があった。
  // 他のMap(retirementMap・payrollMap等)と同じくtargetMonthを含むキーに統一して、
  // 月をまたいだ誤結合を防ぐ。
  const invoiceMap = new Map<string, InvoicePrintRow>();
  // ★2026-09-29追加(はまさんの指摘・大阪2025-04の実データで確定): 請求No(billingNo)は、
  // 大阪の実データでは(1)複数スタッフの契約が1つの請求Noにまとめて紐づく合算請求のケースが
  // あり契約単位で一意とは限らない、(2)請求No自体が空欄のまま計上される行が実在する
  // (株式会社ブンカの契約8件で確認、金額データ自体は正常)、という2つの理由で、契約
  // (スタッフ)単位の結合キーとして必ずしも信頼できない。受注番号(orderNo)は契約単位で
  // 一意なため、billingNoでの結合に失敗した場合のフォールバックとして別マップを用意する。
  const invoiceMapByOrderNo = new Map<string, InvoicePrintRow>();
  // ★2026-09-29修正(大阪の請求＠・交通費の取り違え、全38ヶ月の元Excel突合で判明): 合算請求では
  // 1つの請求Noに複数スタッフの請求書行がぶら下がる(例: 2024-06 大和冷機工業の請求No 20004975に
  // 4名)。従来は請求Noを最優先キーにしていたため、Mapの後勝ちで最後の行の単価が同じ請求Noの
  // 全スタッフに付いていた(中山 真美さんの1980円が、喜多 洋子さんの2200円になる等)。
  // 受注番号(契約単位で一意、実データ確認済み)を最優先にし、次に請求No+スタッフ番号、
  // 請求Noだけの結合はその月にその請求Noの請求書行が1件しか無い(=曖昧さが無い)場合に限る。
  const invoiceMapByBillingNoStaff = new Map<string, InvoicePrintRow>();
  const invoiceCountByBillingNo = new Map<string, number>();
  invoices.forEach((inv) => {
    if (inv.billingNo) {
      const k = `${inv.targetMonth}_${inv.billingNo}`;
      invoiceMap.set(k, inv);
      invoiceCountByBillingNo.set(k, (invoiceCountByBillingNo.get(k) || 0) + 1);
      if (inv.staffNo) invoiceMapByBillingNoStaff.set(`${k}_${inv.staffNo}`, inv);
    }
    if (inv.orderNo) {
      invoiceMapByOrderNo.set(`${inv.targetMonth}_${inv.orderNo}`, inv);
    }
  });
  const findInvoice = (b: BillingRow): InvoicePrintRow | undefined => {
    if (b.orderNo) {
      const byOrder = invoiceMapByOrderNo.get(`${b.targetMonth}_${b.orderNo}`);
      if (byOrder) return byOrder;
    }
    if (!b.billingNo) return undefined;
    const k = `${b.targetMonth}_${b.billingNo}`;
    const byStaff = invoiceMapByBillingNoStaff.get(`${k}_${b.staffNo}`);
    if (byStaff) return byStaff;
    if (invoiceCountByBillingNo.get(k) !== 1) return undefined;
    // ★2026-09-29修正: 請求書行がスタッフ番号を持ち、それが別のスタッフなら結合しない(請求書に自分の行が無い
    // スタッフに、同じ請求Noの別スタッフの単価・交通費が付いていた。2024-07 周防 冬さんの例)
    const only = invoiceMap.get(k);
    return only && (!only.staffNo || String(only.staffNo).trim() === String(b.staffNo).trim()) ? only : undefined;
  };

  // 給与データのマップ作成 キー: `${targetMonth}_${staffNo}`
  const payrollMap = new Map<string, PayrollRow>();
  payrolls.forEach((p) => {
    const key = `${p.targetMonth}_${p.staffNo}`;
    payrollMap.set(key, p);
  });

  // 処理された給与キー追跡用
  const processedPayrollKeys = new Set<string>();

  // ★2026-09-25追加(はまさんの指摘「決算期集計に紹介手数料が反映されていない」): 処理された
  // 紹介手数料キー追跡用。processedPayrollKeysと同じ考え方で、referralFeeMapの値がどこかの
  // 請求行・給与行に実際に加算された(=下記1./2.のreferralFeeMap.get(key)参照箇所を通過した)
  // キーを記録する。大阪では「スタッフNo」欄に紹介先クライアント名(例:「フェザー株式会社」)を
  // 入力する運用のため、その月にその名前と一致する請求行・給与行が存在せず、referralFeeMapに
  // 値があるのにもかかわらずどの結果行にも加算されない(=決算期集計から漏れる)ケースが
  // 実データで確認された。処理されなかったキーは、下記4.で独立した合成行として追加する。
  const processedReferralFeeKeys = new Set<string>();

  // スタッフNo → 氏名の逆引き(手入力調整行の表示名解決用。月をまたいで最後に見つかった氏名を採用する簡易実装)
  const staffNameLookup = new Map<string, string>();
  payrolls.forEach((p) => {
    if (p.staffNo && p.staffName) staffNameLookup.set(p.staffNo, p.staffName);
  });
  billings.forEach((b) => {
    if (b.staffNo && b.staffName) staffNameLookup.set(b.staffNo, b.staffName);
  });

  // 担当者(手入力上書き)のマップ作成 キー: `${targetMonth}_${clientCode}`
  // (★2026-09-11追加、23章タスクB。PersonInChargeRowはクライアント×対象月で1件のみのため、
  // 上書きなしにそのままMapへ入れられる)
  const personInChargeMap = new Map<string, string>();
  personInChargeOverrides.forEach((r) => {
    if (r.personInCharge) personInChargeMap.set(`${r.targetMonth}_${r.clientCode}`, r.personInCharge);
  });

  const results: GrossProfitResult[] = [];

  // 0. 20日締による重複行の統合
  // ★2026-09-29追加: 請求データ側に交通費が無い行(大阪の「請求支払（スタナビ）」シートには交通費列が
  // 無く常に0)は、紐づく請求書行の「交通費－金額」(税抜、請求額に含まれている)で補う。統合前に
  // 補うことで、同じ受注の重複行は統合時(受注番号ごとの最大値、mergeDuplicateBillingRows参照)で1行分だけ採用される。
  // ★2026-09-29修正: 1つの請求書行の交通費は1回だけ補う。受注番号で直接紐づく行を優先して確定させ、受注番号が
  // 請求書に無い行が予備の結合(請求No+スタッフ番号等)で既に使われた請求書行を拾った場合は交通費を付けない
  // (同じスタッフの別受注の請求書行を拾い、交通費が2倍になっていた。2024-04 浜田 千雅さん等)。
  const invoiceByOrder = (b: BillingRow) => (b.orderNo ? invoiceMapByOrderNo.get(`${b.targetMonth}_${b.orderNo}`) : undefined);
  const invoicesUsedForTransport = new Set<InvoicePrintRow>();
  billings.forEach((b) => {
    const inv = invoiceByOrder(b);
    if (inv) invoicesUsedForTransport.add(inv);
  });
  // ★2026-11-12追加: 非課税欄の額も、請求データ側に無ければ請求書行で補う。1つの請求書行の額は1回だけ使う(交通費と違い
  // マイナス(相殺)もあるので重複行の最大値は使えない。統合時は合計する)。受注番号で直接紐づく行を優先する。
  const invoicesUsedForNonTaxable = new Set<InvoicePrintRow>();
  const nonTaxableFromInvoice = new Map<BillingRow, InvoicePrintRow>();
  const claimNonTaxable = (b: BillingRow, inv: InvoicePrintRow | undefined) => {
    if (!inv || inv.nonTaxableAmount === undefined || invoicesUsedForNonTaxable.has(inv)) return;
    invoicesUsedForNonTaxable.add(inv);
    nonTaxableFromInvoice.set(b, inv);
  };
  billings.forEach((b) => b.nonTaxableAmount === undefined && claimNonTaxable(b, invoiceByOrder(b)));
  billings.forEach((b) => b.nonTaxableAmount === undefined && !invoiceByOrder(b) && claimNonTaxable(b, findInvoice(b)));
  const mergedBillings = mergeDuplicateBillingRows(
    billings.map((b) => {
      const ntInv = nonTaxableFromInvoice.get(b);
      if (ntInv) {
        b = { ...b, nonTaxableAmount: ntInv.nonTaxableAmount, reimbursementAmount: b.reimbursementAmount ?? ntInv.reimbursementAmount };
      }
      if (b.billingTransport) return b;
      let inv = invoiceByOrder(b);
      if (!inv) {
        const fallback = findInvoice(b);
        if (fallback && !invoicesUsedForTransport.has(fallback)) {
          invoicesUsedForTransport.add(fallback);
          inv = fallback;
        }
      }
      const transport = inv?.transportAmount;
      return transport ? { ...b, billingTransport: transport } : b;
    })
  );

  // 雇保(会社負担)の按分用: スタッフ×月ごとの支払額の合計(calcEmployerEmploymentInsurance参照)
  const staffMonthPaymentTotal = new Map<string, number>();
  mergedBillings.forEach((b) => {
    const k = `${b.targetMonth}_${b.staffNo}`;
    staffMonthPaymentTotal.set(k, (staffMonthPaymentTotal.get(k) || 0) + (b.paymentAmount || 0));
  });

  // 同月・同一スタッフが複数クライアントに派遣されているケースの検知用カウント。
  // 要件整理ドキュメント3章(追記)・9章: 支払額・社保負担額はbilling CSV由来の契約単位の値を
  // そのまま使うため水増しの心配はないが(11-1章)、駐車場代(parkingFee)・退職金配賦額
  // (retirementAmount)はpayroll側から`targetMonth_staffNo`キーで引き当てているだけで、
  // 契約数で按分する実装が入っていない。そのため同月に複数契約があると、この2項目だけが
  // 契約数だけ重複計上される可能性がある。按分ロジックのフル実装は見送り、まずは
  // アラートで検知・可視化するだけの軽量対応とする(実運用で頻発するようなら按分実装を検討)。
  const staffMonthContractCount = new Map<string, number>();
  mergedBillings.forEach((b) => {
    const k = `${b.targetMonth}_${b.staffNo}`;
    staffMonthContractCount.set(k, (staffMonthContractCount.get(k) || 0) + 1);
  });

  // 請求支払一覧CSVには交通費列が存在しないことがあり、その場合billingTransportは全行0になる。
  // データセット全体で1件も交通費請求が無い場合は「このデータソースには交通費情報が無い」とみなし、
  // 個々の行の突合結果(給与交通費 vs 0円)を請求漏れとして警告しない(実データ検証で判明。要件整理6章参照)。
  const transportDataAvailable = mergedBillings.some((b) => b.billingTransport > 0);

  // ★2026-10-01追加(はまさんの依頼、監査アラートの見直し): 社保負担額・交通費の突合はスタッフ×月の単位で行う。
  // 給与データはスタッフ×月に1行、請求データは契約ごとに1行のため、契約の行ごとに比べると同月複数契約の
  // スタッフで必ず差が出ていた。アラートはそのスタッフ×月の最初の請求行にだけ付ける。
  const staffMonthSocialTotal = new Map<string, number>();
  const staffMonthTransportTotal = new Map<string, number>();
  mergedBillings.forEach((b) => {
    const k = `${b.targetMonth}_${b.staffNo}`;
    staffMonthSocialTotal.set(k, (staffMonthSocialTotal.get(k) || 0) + (b.socialInsuranceBilling || 0));
    staffMonthTransportTotal.set(k, (staffMonthTransportTotal.get(k) || 0) + (b.billingTransport || 0));
  });
  const staffMonthCheckedKeys = new Set<string>();
  // ★2026-12-10追加(はまさんの決定): CSVの確認画面から取り込んだスタッフ×月(請求行に印がある)。社保差異アラートの式を分ける
  const csvImportedStaffMonths = new Set(billings.filter((b) => b.importSource === 'csv').map((b) => `${b.targetMonth}_${b.staffNo}`));
  // 交通費を請求する契約(スタッフ×派遣先で、いずれかの月に請求交通費がある)。一度も請求していない契約は、
  // 交通費を派遣先に請求せず自社負担のみとする契約(給与側では実際に本人へ交通費を支払う。2026-10-08、
  // はまさん確認済み: 単価に込みにしているわけではなく、契約条件としてもとから存在する正常な組み合わせ)
  // とみなし、交通費の突合の対象外にする。
  const transportBilledContracts = new Set(
    mergedBillings.filter((b) => b.billingTransport > 0).map((b) => `${b.staffNo}_${b.clientCode}`)
  );
  const staffMonthBillsTransport = new Map<string, boolean>();
  mergedBillings.forEach((b) => {
    const k = `${b.targetMonth}_${b.staffNo}`;
    if (transportBilledContracts.has(`${b.staffNo}_${b.clientCode}`)) staffMonthBillsTransport.set(k, true);
  });

  // ★2026-10-05追加(はまさんの依頼「スタッフ給与明細の総支給額−交通費と月次粗利明細一覧が一致しない」の全件確認で判明):
  // 給与の交通費(salaryTransport、スタッフ×月の値)を契約の行に分ける。以前は同月複数契約のスタッフで全契約の行に同じ額が
  // 付き、表示用の給与総額(支払額−交通費)・社保他小計(社保+交通費+駐車場)で交通費が契約の数だけ引かれ・足されていた
  // (粗利は請求データの支払額・社保負担額で計算するので影響なし)。各契約の請求交通費の比で分け、どの契約も交通費を
  // 請求していなければ請求データの支払額(交通費を含む)の比で分ける。
  const salaryTransportShare = new Map<MergedBillingRow, number>();
  // 駐車場代(スタッフ×月の手当)も同じ比で分ける。契約ごとの内訳は元データに無い(給与の駐車場手当は1件だけ)。表示用の内訳専用
  const parkingFeeShare = new Map<MergedBillingRow, number>();
  const billingsByStaffMonth = new Map<string, MergedBillingRow[]>();
  mergedBillings.forEach((b) => {
    const k = `${b.targetMonth}_${b.staffNo}`;
    billingsByStaffMonth.set(k, [...(billingsByStaffMonth.get(k) || []), b]);
  });
  // ★2026-11-13追加(はまさんの指摘): 請求した立替金・寸志を、給与の立替金の欄ではなく交通費の枠で支払っている場合
  // (大阪の交通費2の枠。2025-10 土井 惠利奈さんの新幹線代29,374円、2024-08・2025-12の寸志50,000円)、その分は交通費ではない。
  // 立替金(売上・支払の両方から除いた額)のうち給与の立替金の欄に無い分を、給与の交通費から除いて扱う(表示の内訳と交通費の突合用)。
  // 以前は支払額から立替金を除いたのに交通費には残っていたため、給与総額(支払額−交通費)が少なく、社保他小計が多く見えた。
  const transportPaidAsReimbursement = new Map<string, number>();
  billingsByStaffMonth.forEach((rows, k) => {
    const payroll = payrollMap.get(k);
    const reimbursed = rows.reduce((s, r) => s + (r.reimbursementAmount || 0), 0);
    // ★2026-12-07: 大阪の交通費2の枠を「その他の非課税の支給」に読み替えた行(utils/payrollDisplay.ts)は、その枠の額が
    // 既に交通費から除かれているので、その分は差し引かない(二重に除かない)
    const shortfall = reimbursed - (payroll?.reimbursement || 0) - (payroll?.otherNonTaxablePayment || 0);
    if (payroll && shortfall > 0) transportPaidAsReimbursement.set(k, Math.min(shortfall, Math.max(0, payroll.salaryTransport || 0)));
  });
  billingsByStaffMonth.forEach((rows, k) => {
    const total = (payrollMap.get(k)?.salaryTransport || 0) - (transportPaidAsReimbursement.get(k) || 0);
    const byTransport = rows.map((r) => Math.max(0, r.billingTransport || 0));
    const guides = byTransport.some((v) => v > 0) ? byTransport : rows.map((r) => Math.max(0, r.paymentAmount || 0));
    allocateByGuide(total, guides).forEach((v, i) => salaryTransportShare.set(rows[i], v));
    allocateByGuide(payrollMap.get(k)?.parkingFee || 0, guides).forEach((v, i) => parkingFeeShare.set(rows[i], v));
  });

  // 契約ごとの支給交通費の目安(BillingRow.paidTransport、四国の売上実績一覧表のみ)。行ごとの交通費(税抜)の振り分けに使う
  const contractPaidTransport = new Map<GrossProfitResult, number>();

  // 1. 請求データを軸に結合および粗利計算を実行
  mergedBillings.forEach((billing) => {
    const key = `${billing.targetMonth}_${billing.staffNo}`;
    const payroll = payrollMap.get(key);
    if (payroll) {
      processedPayrollKeys.add(key);
    }

    const retirementAmount = retirementMap.get(key) || 0;
    // 紹介手数料 = CSV由来の値(現状は常に0) + 手入力(targetMonth_staffNo単位)。
    // ★2026-09-19追加(はまさんの指摘)。retirementAmountと同じ組み立て方(取り込み元の値に
    // 手入力分を加算するだけで、新しい計算ロジックではない)。
    const referralFee = (billing.referralFee || 0) + (referralFeeMap.get(key) || 0);
    if (referralFeeMap.has(key)) processedReferralFeeKeys.add(key);
    // ★2026-09-29修正(はまさんの指摘・大阪2025-04の実データで確定): billingNoでの結合に
    // 失敗した場合(billing.billingNoが空欄、または請求書印刷データ側に一致するbillingNoが
    // 無い場合)、受注番号(orderNo)での結合をフォールバックとして試す(invoiceMapByOrderNo参照)。
    // ★2026-09-29変更: 受注番号 → 請求No+スタッフ番号 → (曖昧でない場合のみ)請求No の順(findInvoice参照)
    const invoicePrint = findInvoice(billing);
    // 請求＠算出用の契約単価。請求書印刷CSV由来(未読込 or 未紐付けの場合はbilling.unitPriceに
    // フォールバックする。★2026-09-15追加: 四国の過去実績Excel(実績加工シートP列「請求単価」)は
    // BillingRow.unitPriceに契約単価を持っているが、従来はinvoicePrintしか参照しておらずこの値が
    // 一切使われていなかった(実データ確認済みの取りこぼし)。請求書印刷CSVによる紐付けを優先しつつ、
    // 無い場合はbilling.unitPriceを使うことで、既にデータとして存在する契約単価を活かす)
    const billingUnitPrice = invoicePrint?.unitPrice || billing.unitPrice || 0;
    // 支払＠算出用の支払単価 = 時間内(金額) ÷ 時間内時間。時間内時間が0またはpayroll未紐付けなら0
    // (0除算回避。SUM集計では0は寄与しないため、自動的に「除外」と同じ効果になる)
    // ★2026-10-02追加: 契約ごとの支払＠を持つ請求行(四国の売上実績一覧表)はその値。給与データはスタッフ×月で1行のため、
    // 同月複数契約のスタッフでは給与側の値が1契約分(最後の契約)しか無い(2024-05 多田羅 麻美さんで1,200円が1,100円になっていた)。
    const payUnitPrice = billing.payUnitPrice ?? (payroll ? calcPayUnitPrice(payroll) : 0);
    // ★2026-09-15追加(23章タスクA拡張): 行レベルの名目粗利率(詳細はtypes.ts参照)
    const nominalGrossMarginRateDataAvailable = billingUnitPrice > 0;
    const nominalGrossMarginRate = billingUnitPrice > 0
      ? Number(((1 - payUnitPrice / billingUnitPrice) * 100).toFixed(2))
      : 0;

    // 担当者: 手入力(クライアント×対象月)があれば優先、なければ取り込み元(現状は松山のみ)の値
    // (★2026-09-11追加、23章タスクB)
    const personInCharge = personInChargeMap.get(`${billing.targetMonth}_${billing.clientCode}`) || billing.personInCharge;

    // 支払額・社保負担額は請求CSV由来の値をそのまま使う(11-1参照。給与CSVとの突合は不要)
    // ★2026-11-12追加(はまさんの決定): 立替金は売上に含めない。派遣先に請求し(請求額に入る)、スタッフに支給した
    // (支払額に入る)立替金を、売上・支払の両方から除く(粗利は変わらない)。支払額の不一致チェック・雇保の按分は
    // 請求データの支払額そのまま(rawPayment)で行う。
    const reimbursementAmount = billing.reimbursementAmount || 0;
    const rawPayment = billing.paymentAmount || 0;
    const paymentAmount = rawPayment - reimbursementAmount;
    const socialInsurance = billing.socialInsuranceBilling || 0;
    // 雇保(会社負担、表示用の計算値)。社保負担額に含まれているため粗利計算では控除しない(12章参照)。
    // ★2026-09-29修正(はまさんの指摘): 以前は給与データの雇用保険=本人負担(給与からの控除額)を表示していた。
    // 会社負担を「雇用保険対象額(給与データ。無ければ支払額) × 事業主の料率」で計算する
    // (calcEmployerEmploymentInsurance参照。元Excelの「支払額×料率」とは対象外の手当がある行で異なる)。
    const employmentInsurance = calcEmployerEmploymentInsurance(
      rawPayment,
      staffMonthPaymentTotal.get(key) || rawPayment,
      socialInsurance,
      payroll,
      billing.targetMonth
    );
    const parkingFee = parkingFeeShare.get(billing) ?? 0;
    // 給与の交通費: 行の表示用はこの契約の分(salaryTransportShare)、交通費の突合はスタッフ×月の合計(staffSalaryTransport)
    const salaryTransport = salaryTransportShare.get(billing) ?? 0;
    const staffSalaryTransport = (payroll?.salaryTransport || 0) - (transportPaidAsReimbursement.get(key) || 0);
    const paidLeaveAllowance = payroll?.paidLeaveAllowance || 0;
    const paidLeaveDays = payroll?.paidLeaveDays || 0;

    // 請求金額 (税抜)
    // ★2026-11-12修正: 立替金を除いた額。残る非課税欄の額(相殺・休業手当など)には税を掛けない(toIncTax参照)
    const billingAmountExTax = (billing.billingAmountExTax || 0) - reimbursementAmount;
    // ★2026-12-15(はまさんの決定): CSV取込みの月は、③の請求書ごとの消費税をこの行に分けた額(consumptionTax、utils/invoiceTax.ts)を足す。
    // billingAmountIncTaxは、2026-11-26〜12-15に松山の④請求一覧CSVで付けていた税込額(保存済みの行のため残す)
    const billingAmountIncTax =
      billing.consumptionTax !== undefined
        ? billingAmountExTax + billing.consumptionTax
        : billing.billingAmountIncTax ||
          toIncTax(billingAmountExTax, (billing.nonTaxableAmount || 0) - reimbursementAmount, taxRate);

    // 粗利益（税抜）＝ 請求額 − 支払額(請求CSV由来) − 社保負担額(請求CSV由来) − 退職金
    // ★2026-10-05修正(はまさんの指摘、松山2025-01 松尾 夏葵さんの駐車場代の調査で判明): 駐車場代(給与の「駐車場手当」)は
    // スタッフに支払う手当で、総支給額=請求データの支払額に既に含まれている(駐車場代のある全99件で支払額=総支給額、元Excelの
    // 未払計上表で総支給額=各手当の合計(駐車場手当込み)を確認)。以前は支払額とは別にもう一度引いており二重計上だった
    // (松山の粗利が元Excelより駐車場代の分だけ低かった原因。修正後は松山2024-09・2024-12・2025-01で売上実績表の粗利額と1円まで一致)。
    // 駐車場代は表示用の内訳(社保他小計・給与総額から除く)にだけ使う。
    const grossProfitExTax = billingAmountExTax - paymentAmount - socialInsurance - retirementAmount;

    // 税込粗利益 = 請求額(税込) − 原価(給与・社保・駐車場・退職金はいずれも不課税のため税率を掛けない)。
    // ★2026-08-26修正: 旧実装は grossProfitExTax * (1+taxRate) としており、本来消費税がかからない
    // 原価項目にまで税率が掛かってしまう不具合があった(消費税切替が「表示だけで計算に反映されない」
    // 問題の原因調査で判明。修正方針の詳細は本ファイル冒頭のコメント、および実施報告を参照)。
    const grossProfitIncTax = billingAmountIncTax - paymentAmount - socialInsurance - retirementAmount;

    // 粗利率 (%)
    const grossProfitRate =
      billingAmountExTax > 0
        ? Number(((grossProfitExTax / billingAmountExTax) * 100).toFixed(2))
        : 0;

    // 総原価(駐車場代は支払額に含まれる)
    const totalCostExTax = paymentAmount + socialInsurance + retirementAmount;

    // 交通費差額検証 (月次金額一致検証)
    // ★2026-10-01変更(はまさんの依頼): スタッフ×月の単位で「給与の支給交通費(税込の実費)を税抜に換算した額」と
    // 「請求交通費(税抜)の合計」を比べ、差額はそのスタッフ×月の最初の請求行にだけ載せる(以前は契約の行ごとに
    // 税込の支給額と税抜の請求額を比べていたため、消費税分・同月複数契約で必ず差が出ていた)。端数処理の1円差は一致。
    // 交通費を一度も請求していない契約(transportBilledContracts参照)は対象外(NOT_BILLED_CONTRACT)。
    const isFirstRowOfStaffMonth = !staffMonthCheckedKeys.has(key);
    staffMonthCheckedKeys.add(key);
    let transportDiff = 0;
    let transportStatus: GrossProfitResult['transportStatus'] = 'MATCH';
    if (!staffMonthBillsTransport.get(key)) {
      transportStatus = 'NOT_BILLED_CONTRACT';
    } else if (isFirstRowOfStaffMonth) {
      // 請求交通費は、支給額を税抜に換算した額(大半)か、支給額そのもの(大阪の一部の契約)のどちらかで請求している。
      // どちらかと一致すれば一致とみなす。
      const billedTotal = staffMonthTransportTotal.get(key) || 0;
      const raw = Math.round(staffSalaryTransport / (1 + taxRate)) - billedTotal;
      transportDiff = Math.abs(raw) <= 1 || billedTotal === staffSalaryTransport ? 0 : raw;
    }
    if (transportDiff > 0) {
      transportStatus = 'UNDER_BILLED'; // 請求不足 (給与支給 > 請求)
    } else if (transportDiff < 0) {
      transportStatus = 'OVER_BILLED'; // 過剰請求 (請求 > 給与支給)
    }

    // アラート生成
    const alerts: AuditAlert[] = [];

    // 20日締重複行の統合ログ (暫定ルールで統合しているため、内容を必ず可視化する)
    if (billing.mergedRowCount > 1) {
      alerts.push({
        type: 'DUPLICATE_MERGED',
        severity: 'info',
        message: `20日締等の重複行を${billing.mergedRowCount}件統合しました（受注番号: ${billing.mergedOrderNos.join(' / ')}）。判定キーは暫定ルールのため要確認。`,
      });
    }

    // 同月・同一スタッフの複数クライアント契約検知 (退職金の重複計上リスク。按分ロジックは未実装のため軽量アラートのみ)
    // ★2026-10-05: 駐車場代は粗利に入らなくなり、契約の行に分けるようにした(parkingFeeShare)ので対象外
    const sameMonthContractCount = staffMonthContractCount.get(key) || 1;
    if (sameMonthContractCount > 1 && retirementAmount > 0) {
      alerts.push({
        type: 'MULTI_CONTRACT_SAME_MONTH',
        severity: 'warning',
        message: `同一スタッフが同月に${sameMonthContractCount}件の契約(請求行)を持っています。退職金配賦額(¥${retirementAmount.toLocaleString()})は按分されず、各契約行に同額がそのまま計上されています（重複計上の可能性あり・按分ロジック未実装）。`,
      });
    }

    // 交通費不一致 (このデータソースに交通費情報が無い場合は警告しない)
    if (transportDiff !== 0 && transportDataAvailable) {
      const billedTotal = staffMonthTransportTotal.get(key) || 0;
      const paidExTax = Math.round(staffSalaryTransport / (1 + taxRate));
      const contracts = staffMonthContractCount.get(key) || 1;
      const scope = contracts > 1 ? `このスタッフの同月${contracts}契約の合計。` : '';
      alerts.push({
        type: 'TRANSPORT_MISMATCH',
        severity: 'warning',
        message:
          transportStatus === 'UNDER_BILLED'
            ? `交通費請求漏れ疑い: 差額 +¥${transportDiff.toLocaleString()}（給料支給 ¥${staffSalaryTransport.toLocaleString()}(税抜換算 ¥${paidExTax.toLocaleString()}) > 請求(税抜) ¥${billedTotal.toLocaleString()}）。${scope}`
            : `交通費過剰請求疑い: 差額 -¥${Math.abs(transportDiff).toLocaleString()}（請求(税抜) ¥${billedTotal.toLocaleString()} > 給料支給 ¥${staffSalaryTransport.toLocaleString()}(税抜換算 ¥${paidExTax.toLocaleString()})）。${scope}`,
      });
    }

    // 低粗利・赤字案件
    if (grossProfitExTax < 0) {
      alerts.push({
        type: 'LOW_MARGIN',
        severity: 'error',
        message: `赤字案件です！粗利益: ¥${grossProfitExTax.toLocaleString()} (${grossProfitRate}%)`,
      });
    } else if (grossProfitRate < LOW_MARGIN_THRESHOLD) {
      alerts.push({
        type: 'LOW_MARGIN',
        severity: 'warning',
        message: `低粗利案件 (閾値 ${LOW_MARGIN_THRESHOLD}% 未満): ${grossProfitRate}%`,
      });
    }

    // 給与データ未紐付け
    if (!payroll) {
      alerts.push({
        type: 'UNMATCHED_PAYROLL',
        severity: 'error',
        message: `請求データに対応する給与データが存在しません (対象年月: ${billing.targetMonth}, スタッフ: ${billing.staffNo})`,
      });
    } else {
      // 社保負担額の検算: 請求の社保負担額(会社負担)の合計 と 給与から見込んだ会社負担 をスタッフ×月で比較する。
      // ★2026-10-01変更(はまさんの依頼): 以前は「給与の社保合計+雇用保険」と比べていたが、社保合計は本人負担で
      // 本人の雇用保険を既に含む(二重計上)うえ、会社負担の雇用保険・労災とも違うため、ほぼ全員で差が出ていた。
      // 見込みの会社負担 = 本人の健保・介護・年金(社保合計−本人の雇用保険) + 会社負担の雇用保険 + 労災(松山のみ)。
      // 大阪・松山の実データでこの式と1円以内で一致しない差は、保険料の控除月のずれ(入社月分の翌月控除、給与が
      // 少なく控除できない月など)や本人分の未控除で、元データ同士の食い違いとして確認が必要なもの。
      if (isFirstRowOfStaffMonth) {
        // ★2026-12-10(はまさんの決定): CSVの確認画面から取り込んだ月(大阪・松山)は、確認画面の検算と同じ式
        // (utils/socialInsuranceExpected.ts。大阪は労災0.3%(46列目の実費を除く)と子ども・子育て拠出金を含む)。
        // Excelで取り込んだ月(印が無い)は今までの式のまま。四国は確認画面でも確かめないので今までの式。
        const csvExpectation =
          companyId && companyId !== 'shikoku' && csvImportedStaffMonths.has(key)
            ? expectCsvSocialInsurance(companyId, payroll, billing.targetMonth)
            : null;
        const employerEi = csvExpectation
          ? csvExpectation.employerEi
          : calcEmployerEmploymentInsurance(payroll.paymentAmount, payroll.paymentAmount, Infinity, payroll, billing.targetMonth);
        // 四国の売上実績一覧表由来の給与データは社保に会社負担(社保他)がそのまま入っているため労災等を足さない
        const socialIsEmployerTotal = !!payroll.remarks?.startsWith('過去実績Excel(売上実績一覧表)');
        const workersComp = csvExpectation
          ? csvExpectation.workersComp + csvExpectation.childContribution
          : socialIsEmployerTotal
          ? 0
          : Math.round(payroll.paymentAmount * workersCompRate(workersCompRates, billing.targetMonth));
        const personalHealthPension = csvExpectation
          ? csvExpectation.personalHealthPension
          : payroll.socialInsurance - (payroll.employmentInsurance || 0);
        const expected = personalHealthPension + employerEi + workersComp;
        const billedTotal = staffMonthSocialTotal.get(key) || 0;
        const diff = billedTotal - expected;
        if (Math.abs(diff) > SOCIAL_INSURANCE_TOLERANCE) {
          const contracts = staffMonthContractCount.get(key) || 1;
          alerts.push({
            type: 'SOCIAL_INSURANCE_MISMATCH',
            severity: 'info',
            message: `社保負担額の差異: 請求の社保負担額${contracts > 1 ? `(同月${contracts}契約の合計)` : ''} ¥${billedTotal.toLocaleString()} / 給与から見込んだ会社負担 ¥${expected.toLocaleString()}（本人の健保・介護・年金 ¥${personalHealthPension.toLocaleString()} + 会社の雇用保険 ¥${employerEi.toLocaleString()}${workersComp ? ` + ${csvExpectation?.childContribution ? '労災・子ども・子育て拠出金' : '労災等'} ¥${workersComp.toLocaleString()}` : ''}）、差額 ¥${diff.toLocaleString()}。保険料の控除月のずれ・本人分の未控除などを要確認。`,
          });
        }
      }
    }

    // ★2026-10-06追加(はまさんの依頼、再発防止): 請求データの支払額(契約の合計)と給与の総支給額をスタッフ×月で比べる。
    // 3社の実データでは立替金を除いてほぼ全件一致し、違ったのは給与データの貼り付けミス(大阪2024-12 宇佐美 大樹さん)と、
    // 請求データの支払額に契約上の交通費が満額入っていた件(松山2026-02 田中 亜莉紗さん、実際の支給は日割り)だけだった。
    // 立替金は請求額・支払額の両方から除かれていることがある(四国2023-10 山地 優子さん)ので、除いた額と一致すれば一致。
    // 四国の売上実績一覧表由来の給与行は請求データの合計から作っているので対象外。
    if (payroll && isFirstRowOfStaffMonth && !payroll.remarks?.startsWith('過去実績Excel(売上実績一覧表)')) {
      const billedPayment = staffMonthPaymentTotal.get(key) || 0;
      const reimbursement = payroll.reimbursement || 0;
      const grossPay = payroll.paymentAmount || 0;
      if (billedPayment !== grossPay && billedPayment !== grossPay - reimbursement) {
        const contracts = staffMonthContractCount.get(key) || 1;
        const scope = contracts > 1 ? `(同月${contracts}契約の合計)` : '';
        const reimb = reimbursement ? `(うち立替金 ¥${reimbursement.toLocaleString()})` : '';
        alerts.push({
          type: 'PAYMENT_MISMATCH',
          severity: 'warning',
          message: `支払額の不一致: 請求データの支払額${scope} ¥${billedPayment.toLocaleString()} / 給与の総支給額 ¥${grossPay.toLocaleString()}${reimb}、差額 ¥${(billedPayment - grossPay).toLocaleString()}。給与データの取込み誤り・交通費の日割りなどを要確認(粗利は請求データの支払額で計算しています)。`,
        });
      }
    }

    // 退職金未配賦警告 (稼働時間が長いにも関わらず退職金0の場合。請求支払一覧CSVにworkHours列がない場合は常に0のため実質発火しない)
    if (billing.workHours >= 140 && retirementAmount === 0) {
      alerts.push({
        type: 'RETIREMENT_MISSING',
        severity: 'info',
        message: `稼働時間 ${billing.workHours}h に対して退職金配賦額が 0円 になっています。`,
      });
    }

    results.push({
      // ★2026-08-21修正: targetMonthを含めないと、billingNo+staffNoの組み合わせが
      // 複数月にまたがって偶然一致した場合にidが衝突する(複数月データ蓄積に対応した
      // アーキテクチャ変更で、同一配列内に複数月のデータが同時に存在しうるようになったため
      // 顕在化した)。Reactのリストkeyとして使われるため、月をまたいだ一意性が必須。
      id: `${billing.targetMonth}_${billing.billingNo}_${billing.staffNo}`,
      targetMonth: billing.targetMonth,
      billingNo: billing.billingNo,
      staffNo: billing.staffNo,
      staffName: billing.staffName || payroll?.staffName || '名称未設定',
      clientCode: billing.clientCode,
      clientName: billing.clientName,
      billingAmountExTax,
      billingAmountIncTax,
      billingTransport: billing.billingTransport,
      reimbursementAmount: reimbursementAmount || undefined,
      referralFee,
      paymentAmount,
      socialInsurance,
      employmentInsurance,
      parkingFee,
      retirementAmount,
      salaryTransport,
      totalCostExTax,
      paidLeaveAllowance,
      paidLeaveDays,
      mergedRowCount: billing.mergedRowCount,
      mergedOrderNos: billing.mergedOrderNos,
      grossProfitExTax,
      grossProfitIncTax,
      grossProfitRate,
      transportDiff,
      transportStatus,
      transportDataAvailable,
      alerts,
      invoicePrintStatus: invoicePrint
        ? invoicePrint.printStatus === '印刷済'
          ? 'MATCHED'
          : 'NOT_PRINTED'
        : 'MISSING_INVOICE',
      paymentDueDate: invoicePrint?.paymentDueDate,
      billingUnitPrice,
      payUnitPrice,
      nominalGrossMarginRateDataAvailable,
      nominalGrossMarginRate,
      personInCharge,
    });
    if (billing.paidTransport !== undefined) contractPaidTransport.set(results[results.length - 1], billing.paidTransport);
  });

  // 2. 未紐付けの給与データ (請求が存在しない不整合データ) を検出して登録
  payrolls.forEach((payroll) => {
    const key = `${payroll.targetMonth}_${payroll.staffNo}`;
    if (!processedPayrollKeys.has(key)) {
      const retirementAmount = retirementMap.get(key) || 0;
      // ★2026-09-19追加: 請求データが無い(給与のみ存在)行でも、紹介手数料の手入力は
      // targetMonth_staffNo単位のため引き当て可能。retirementAmountと同じ扱い。
      const referralFee = referralFeeMap.get(key) || 0;
      if (referralFeeMap.has(key)) processedReferralFeeKeys.add(key);
      // ★2026-09-29修正(はまさんの指摘・決定済み): 請求データが無い行は会社負担の社保負担額が無いため、以前は給与データの
      // 社保合計(大阪・松山では本人負担)をそのまま原価にしていた。会社負担を「本人の健保・介護・年金(=社保合計−本人の
      // 雇用保険) + 会社負担の雇用保険」で計算して使う(大阪の請求支払の社保負担額はこの式で1,666件中1,659件説明できる)。
      // 四国の売上実績一覧表由来の給与データは社保に会社負担(社保他)が入っており本人の雇用保険が0円のため値は変わらない。
      const employerEmploymentInsurance = calcEmployerEmploymentInsurance(payroll.paymentAmount, payroll.paymentAmount, Infinity, payroll, payroll.targetMonth);
      const employerSocialInsurance = payroll.socialInsurance - (payroll.employmentInsurance || 0) + employerEmploymentInsurance;
      // 駐車場代は総支給額(paymentAmount)に含まれる(上の請求行と同じ。★2026-10-05)
      const totalCostExTax = payroll.paymentAmount + employerSocialInsurance + retirementAmount;

      results.push({
        id: `UNMATCHED_P_${payroll.targetMonth}_${payroll.staffNo}`,
        targetMonth: payroll.targetMonth,
        billingNo: '未紐付け（請求無）',
        staffNo: payroll.staffNo,
        staffName: payroll.staffName,
        clientCode: 'N/A',
        clientName: '給与のみ存在',
        billingAmountExTax: 0,
        billingAmountIncTax: 0,
        billingTransport: 0,
        referralFee,
        paymentAmount: payroll.paymentAmount,
        socialInsurance: employerSocialInsurance,
        employmentInsurance: employerEmploymentInsurance,
        parkingFee: payroll.parkingFee,
        retirementAmount,
        salaryTransport: payroll.salaryTransport,
        totalCostExTax,
        paidLeaveAllowance: payroll.paidLeaveAllowance,
        paidLeaveDays: payroll.paidLeaveDays,
        mergedRowCount: 0,
        mergedOrderNos: [],
        grossProfitExTax: -totalCostExTax,
        // 請求(課税売上)が存在しない給与のみの行のため、税込粗利益も税抜と同額(不課税の原価のみ。税率は掛けない)
        grossProfitIncTax: -totalCostExTax,
        grossProfitRate: 0,
        transportDiff: payroll.salaryTransport,
        transportStatus: 'UNDER_BILLED',
        transportDataAvailable,
        alerts: [
          {
            type: 'UNMATCHED_BILLING',
            severity: 'error',
            message: `給与が発生していますが請求データが存在しません (給与総額: ¥${payroll.paymentAmount.toLocaleString()})`,
          },
        ],
        invoicePrintStatus: 'MISSING_INVOICE',
        billingUnitPrice: 0,
        payUnitPrice: calcPayUnitPrice(payroll),
        // 請求が存在しない行のため請求＠が無く、名目粗利率は算出不可
        nominalGrossMarginRateDataAvailable: false,
        nominalGrossMarginRate: 0,
      });
    }
  });

  // 3. 手入力調整項目(15章)を合成行として追加する。
  // いずれも請求CSV由来の行(既存の契約)に紐付けて按分するのではなく、独立した1行として
  // billingAmountExTax/paymentAmountに金額をそのまま計上する設計にしている。理由:
  // 退職金・駐車場代のように「対象月・スタッフNo」で既存の請求行へ加算する方式だと、
  // 同一スタッフが同月に複数契約を持つ場合に重複計上/未計上のリスクがある(MULTI_CONTRACT_SAME_MONTH
  // アラート参照)うえ、休業分補償のように該当月に請求行自体が存在しないケースもありうるため、
  // 「加算し忘れ・重複加算が絶対に起きない」独立行方式を採用した。この合成行は月次推移・得意先別集計
  // (calculateFiscalYearSummary)にもそのまま合算される(通常の請求行と同じ集計ロジックを流用するため)。
  leaveCompensations.forEach((lc) => {
    const amount = lc.amount || 0;
    const staffName = staffNameLookup.get(lc.staffNo) || lc.staffNo || '（スタッフ未特定）';
    results.push({
      id: `LEAVE_COMP_${lc.id}`,
      targetMonth: lc.targetMonth,
      billingNo: '手入力（休業分補償）',
      staffNo: lc.staffNo,
      staffName,
      clientCode: lc.clientCode || 'MANUAL',
      clientName: lc.clientName || '（クライアント未設定）',
      billingAmountExTax: amount,
      // ★2026-11-12修正(はまさんの決定): 休業分補償は非課税(大阪の請求書の非課税欄・四国の経理の「(実績加工−休業手当)×1.1」と同じ)。
      // 税を掛けない
      billingAmountIncTax: amount,
      billingTransport: 0,
      referralFee: 0,
      paymentAmount: 0,
      socialInsurance: 0,
      employmentInsurance: 0,
      parkingFee: 0,
      retirementAmount: 0,
      salaryTransport: 0,
      totalCostExTax: 0,
      paidLeaveAllowance: 0,
      paidLeaveDays: 0,
      mergedRowCount: 0,
      mergedOrderNos: [],
      grossProfitExTax: amount,
      grossProfitIncTax: amount,
      grossProfitRate: 0,
      transportDiff: 0,
      transportStatus: 'MATCH',
      transportDataAvailable,
      alerts: [],
      billingUnitPrice: 0,
      payUnitPrice: 0,
      // 手入力の合成行のため請求＠が無く、名目粗利率は算出不可
      nominalGrossMarginRateDataAvailable: false,
      nominalGrossMarginRate: 0,
      manualEntryType: 'LEAVE_COMPENSATION',
      manualEntryMemo: lc.memo,
      // 休業分補償はclientCodeを持つため、他の行と同様にクライアント×対象月の担当者手入力を適用する
      // (★2026-09-11追加、23章タスクB)
      personInCharge: personInChargeMap.get(`${lc.targetMonth}_${lc.clientCode || 'MANUAL'}`),
    });
  });

  leaveAllowances.forEach((la) => {
    const amount = la.amount || 0;
    const staffName = staffNameLookup.get(la.staffNo) || la.staffNo || '（スタッフ未特定）';
    results.push({
      id: `LEAVE_ALLOW_${la.id}`,
      targetMonth: la.targetMonth,
      billingNo: '手入力（休業手当）',
      staffNo: la.staffNo,
      staffName,
      clientCode: 'N/A',
      clientName: '（手入力：休業手当）',
      billingAmountExTax: 0,
      billingAmountIncTax: 0,
      billingTransport: 0,
      referralFee: 0,
      paymentAmount: amount,
      socialInsurance: 0,
      employmentInsurance: 0,
      parkingFee: 0,
      retirementAmount: 0,
      salaryTransport: 0,
      totalCostExTax: amount,
      paidLeaveAllowance: 0,
      paidLeaveDays: 0,
      mergedRowCount: 0,
      mergedOrderNos: [],
      grossProfitExTax: -amount,
      // 休業手当は給与と同様に不課税のため、税込粗利益も税抜と同額(税率は掛けない)
      grossProfitIncTax: -amount,
      grossProfitRate: 0,
      transportDiff: 0,
      transportStatus: 'MATCH',
      transportDataAvailable,
      alerts: [],
      billingUnitPrice: 0,
      payUnitPrice: 0,
      // 手入力の合成行のため請求＠が無く、名目粗利率は算出不可
      nominalGrossMarginRateDataAvailable: false,
      nominalGrossMarginRate: 0,
      manualEntryType: 'LEAVE_ALLOWANCE',
      manualEntryMemo: la.memo,
    });
  });

  nextMonthAdjustments.forEach((adj) => {
    const amount = adj.amount || 0;
    const staffName = staffNameLookup.get(adj.staffNo) || adj.staffNo || '（スタッフ未特定）';
    const isSales = adj.side === 'SALES';
    const billingAmountExTax = isSales ? amount : 0;
    const paymentAmount = isSales ? 0 : amount;
    const grossProfitExTax = isSales ? amount : -amount;
    results.push({
      id: `NEXT_MONTH_ADJ_${adj.id}`,
      targetMonth: adj.targetMonth,
      billingNo: `手入力（次月調整・${isSales ? '売上側' : '原価側'}）`,
      staffNo: adj.staffNo,
      staffName,
      clientCode: 'N/A',
      clientName: `（手入力：次月調整・${isSales ? '売上側' : '原価側'}）`,
      billingAmountExTax,
      billingAmountIncTax: Math.round(billingAmountExTax * (1 + taxRate)),
      billingTransport: 0,
      referralFee: 0,
      paymentAmount,
      socialInsurance: 0,
      employmentInsurance: 0,
      parkingFee: 0,
      retirementAmount: 0,
      salaryTransport: 0,
      totalCostExTax: paymentAmount,
      paidLeaveAllowance: 0,
      paidLeaveDays: 0,
      mergedRowCount: 0,
      mergedOrderNos: [],
      grossProfitExTax,
      // 売上側(SALES)は課税のため税率を掛けるが、原価側(COST)は給与相当の調整で不課税のため
      // 税率を掛けない(★2026-08-26修正。旧実装はCOST側にも一律で税率を掛けていた)
      grossProfitIncTax: isSales ? Math.round(amount * (1 + taxRate)) : -amount,
      grossProfitRate: 0,
      transportDiff: 0,
      transportStatus: 'MATCH',
      transportDataAvailable,
      alerts: [],
      billingUnitPrice: 0,
      payUnitPrice: 0,
      // 手入力の合成行のため請求＠が無く、名目粗利率は算出不可
      nominalGrossMarginRateDataAvailable: false,
      nominalGrossMarginRate: 0,
      manualEntryType: isSales ? 'NEXT_MONTH_ADJUSTMENT_SALES' : 'NEXT_MONTH_ADJUSTMENT_COST',
      manualEntryMemo: adj.memo,
    });
  });

  // 4. 紹介手数料のうち、どの請求行・給与行にも紐付かなかったものを独立した合成行として追加する。
  // ★2026-09-25追加(はまさんの指摘「決算期(年間)集計・グラフに紹介手数料が反映されていない」):
  // 上記1./2.のreferralFeeMap参照は、その月に同じ`targetMonth_staffNo`キーを持つ請求行・給与行が
  // 実在する場合にしか紹介手数料を加算できない。しかし大阪では「スタッフNo」欄に紹介先の
  // クライアント名(例:「フェザー株式会社」)をそのまま入力する運用になっており、それと一致する
  // 請求行・給与行はそもそも存在しないため、referralFeeMapに値があっても加算先が無く、決算期集計
  // (calculateFiscalYearSummary)から完全に漏れていた。四国のように実在のスタッフNoを使う場合でも、
  // その月にそのスタッフの請求行・給与行が存在しなければ同じ理由で漏れうる。
  // processedReferralFeeKeysに記録されなかった(=上記1./2.のどちらにも加算されなかった)キーだけを
  // 対象に、他の手入力調整項目(上記3.)と同じ「独立行」方式で合成行を追加する。
  // ★重要: 「紹介手数料は粗利計算に含めず、総売上のみに算入する」という既存ルール(types.ts、
  // GrossProfitResult.referralFeeのコメント参照)を厳密に守るため、billingAmountExTax・
  // paymentAmount・grossProfitExTax・grossProfitIncTaxはいずれも0にする(referralFeeフィールドのみに
  // 金額を持たせる)。これにより、totalSalesExTax(派遣売上)・totalGrossProfit(粗利益)には一切
  // 影響を与えず、totalReferralFee(→totalRevenueExTax=総売上高)にのみ加算される
  // (calculateFiscalYearSummaryのperiodResults.forEach参照)。
  // なお、staffNoに実在しないクライアント名等が入る運用のため、この合成行がスタッフ人数集計
  // (staffSet/monthlyStaffSets)を汚染しないよう、calculateFiscalYearSummary側で
  // manualEntryType==='REFERRAL_FEE'の行を明示的に除外している(下記参照)。
  referralFeeMap.forEach((amount, key) => {
    if (processedReferralFeeKeys.has(key)) return;
    const source = referralFees.find((r) => `${r.targetMonth}_${r.staffNo}` === key);
    if (!source) return; // 到達しない想定(referralFeeMapはreferralFeesから組み立てているため)
    const staffName = staffNameLookup.get(source.staffNo) || source.staffNo || '（スタッフ未特定）';
    results.push({
      id: `REFERRAL_FEE_${key}`,
      targetMonth: source.targetMonth,
      billingNo: '手入力（紹介手数料）',
      staffNo: source.staffNo,
      staffName,
      clientCode: 'N/A',
      clientName: '（手入力：紹介手数料）',
      billingAmountExTax: 0,
      billingAmountIncTax: 0,
      billingTransport: 0,
      referralFee: amount,
      paymentAmount: 0,
      socialInsurance: 0,
      employmentInsurance: 0,
      parkingFee: 0,
      retirementAmount: 0,
      salaryTransport: 0,
      totalCostExTax: 0,
      paidLeaveAllowance: 0,
      paidLeaveDays: 0,
      mergedRowCount: 0,
      mergedOrderNos: [],
      grossProfitExTax: 0,
      grossProfitIncTax: 0,
      grossProfitRate: 0,
      transportDiff: 0,
      transportStatus: 'MATCH',
      transportDataAvailable,
      alerts: [],
      billingUnitPrice: 0,
      payUnitPrice: 0,
      // 手入力の合成行のため請求＠が無く、名目粗利率は算出不可
      nominalGrossMarginRateDataAvailable: false,
      nominalGrossMarginRate: 0,
      manualEntryType: 'REFERRAL_FEE',
      manualEntryMemo: source.memo,
    });
  });

  // ★2026-09-30追加(本番障害対応): 同一スタッフが同月に複数の未紐付け給与行を持つ場合など
  // (例: 上のUNMATCHED_P_行は`${targetMonth}_${staffNo}`のみでidを組み立てており、この組が
  // 一致する給与行が複数あっても区別できなかった)、何らかの理由でresultsに同じidのエントリが
  // 複数入ると、React側の`key={row.id}`(MonthlyCalculationTable)が重複し、リストの差分更新時に
  // "NotFoundError: Failed to execute 'removeChild'"という致命的な描画エラー(画面が真っ白になり
  // 復旧できない)を引き起こす。四国人材の過去実績データ(33ヶ月分)取込み後に本番で実際に発生した。
  // 実データのどのケースが重複を生んでいるかに関わらず、この関数の出口で必ずidの一意性を保証する
  // (重複が無い通常ケースはidを一切変更しない。重複時のみ2件目以降に連番を付与する)。
  const seenResultIds = new Set<string>();
  results.forEach((r) => {
    if (!seenResultIds.has(r.id)) {
      seenResultIds.add(r.id);
      return;
    }
    let suffix = 2;
    while (seenResultIds.has(`${r.id}_${suffix}`)) suffix += 1;
    r.id = `${r.id}_${suffix}`;
    seenResultIds.add(r.id);
  });

  // ★2026-10-06追加(はまさんの依頼、再発防止): 契約(スタッフ×派遣先)ごとに、請求＠・支払＠が前の月から大きく変わった行に警告を付ける。
  // 取込み時の列の読み違い(松山の請求＠を別スタッフの行から読んでいた不具合など)は、契約の単価が月ごとに不自然に変わるので気づける。
  // 昇給など正当な変更もありうるので、前の月の値と変わった額をメッセージに出して確認してもらう。
  {
    const byContract = new Map<string, GrossProfitResult[]>();
    results.forEach((r) => {
      if (r.manualEntryType || !r.billingNo) return;
      const k = `${r.staffNo}_${r.clientCode}`;
      byContract.set(k, [...(byContract.get(k) || []), r]);
    });
    byContract.forEach((rows) => {
      const months = [...new Set(rows.map((r) => r.targetMonth))].sort();
      const price = (m: string, f: 'billingUnitPrice' | 'payUnitPrice') =>
        rows.find((r) => r.targetMonth === m && r[f] > 0)?.[f] || 0;
      for (let i = 1; i < months.length; i++) {
        const changes: string[] = [];
        ([['billingUnitPrice', '請求＠'], ['payUnitPrice', '支払＠']] as const).forEach(([f, label]) => {
          const cur = price(months[i], f);
          // 直前の、単価が分かっている月と比べる
          let prev = 0;
          let prevMonth = '';
          for (let j = i - 1; j >= 0 && !prev; j--) {
            prev = price(months[j], f);
            prevMonth = months[j];
          }
          if (cur > 0 && prev > 0 && Math.abs(cur - prev) / prev > UNIT_PRICE_CHANGE_THRESHOLD) {
            changes.push(`${label} ¥${prev.toLocaleString()}(${prevMonth}) → ¥${cur.toLocaleString()}`);
          }
        });
        if (changes.length === 0) continue;
        rows.find((r) => r.targetMonth === months[i])!.alerts.push({
          type: 'UNIT_PRICE_CHANGE',
          severity: 'warning',
          message: `単価の急変(前の月から${Math.round(UNIT_PRICE_CHANGE_THRESHOLD * 100)}%超): ${changes.join('、')}。取込みの読み違い・契約変更を要確認。`,
        });
      }
    });
  }

  // ★2026-09-29追加: 行ごとの交通費(税抜)。'billing'は各行の請求交通費、'payroll'は給与の支給交通費を
  // スタッフ×月の最初の行(手入力の合成行を除く)にだけ付ける(同月複数契約で二重に数えないため)。
  // ★2026-10-02修正(はまさんの指摘、2024-05 多田羅 麻美さん): 'payroll'で同月複数契約のスタッフは、契約ごとの目安
  // (BillingRow.paidTransport)があればそれで分ける。目安の合計が支給交通費と一致すれば目安そのまま(元Excelの契約ごとの値)、
  // 一致しなければ支給交通費を目安の比で按分する(目安は契約上の額が転記されていることがあり、金額は支給交通費を正とする)。
  // 目安が無い・すべて0なら従来どおり最初の行に全額。
  const payrollByKey = new Map(payrolls.map((p) => [`${p.targetMonth}_${p.staffNo}`, p]));
  const payrollTransportRows = new Map<string, GrossProfitResult[]>();
  results.forEach((r) => {
    r.transportExTax = 0;
    if (r.manualEntryType) return;
    if (transportExTaxSource === 'billing') {
      r.transportExTax = r.billingTransport || 0;
      return;
    }
    const key = `${r.targetMonth}_${r.staffNo}`;
    if (!payrollByKey.has(key)) return;
    const rows = payrollTransportRows.get(key) || [];
    rows.push(r);
    payrollTransportRows.set(key, rows);
  });
  payrollTransportRows.forEach((rows, key) => {
    const p = payrollByKey.get(key)!;
    const total = p.paidTransport ?? p.salaryTransport ?? 0;
    const guides = rows.map((r) => Math.max(0, contractPaidTransport.get(r) || 0));
    allocateByGuide(total, guides).forEach((v, i) => (rows[i].transportExTax = v));
  });

  // ★2026-10-28追加: 五十音順の並べ替え用に、スタッフ氏名の読み(全月の給与データのカナ)を付ける
  const readings = buildStaffReadingMap(payrolls);
  results.forEach((r) => {
    const reading = readings.get(r.staffNo);
    if (reading) r.staffNameKana = reading;
  });

  return results.sort((a, b) => {
    if (a.targetMonth !== b.targetMonth) return a.targetMonth.localeCompare(b.targetMonth);
    return a.staffNo.localeCompare(b.staffNo);
  });
}

/**
 * 決算期別 (年間) 集計計算関数
 * 4月〜翌3月等の決算期単位で集計と数値検証を実行
 */
export function calculateFiscalYearSummary(
  results: GrossProfitResult[],
  payrolls: PayrollRow[] = [],
  startFiscalMonth: string = getDefaultFiscalYearStart(),
  monthsCount: number = 12,
  // ★2026-09-25追加(はまさんの確認済み定義。2026-09-28に大阪専用から3社共通化): 交通費(税抜)の月次手入力上書き値。
  // 対象月ごとに1件のみ(monthlyData.tsのupsertTransportExTaxOverrideRow参照)。
  transportExTaxOverrides: TransportExTaxOverrideRow[] = []
): FiscalYearSummary {
  // 年月リストを生成 (例: 2026-04 から 12か月分)
  const targetMonths = getFiscalYearMonths(startFiscalMonth, monthsCount);
  const [startYearStr] = startFiscalMonth.split('-');

  // 交通費(税抜)のマップ作成 キー: targetMonth (対象月ごとに1件のみのため単純なMapでよい)
  const transportExTaxMap = new Map<string, number>();
  transportExTaxOverrides.forEach((r) => {
    transportExTaxMap.set(r.targetMonth, r.amount);
  });

  // 対象期間にフィルタリング
  const periodResults = results.filter((r) => targetMonths.includes(r.targetMonth));
  // 有給金額・有給日数は給与CSVの行(1スタッフ1ヶ月1行、11-5章参照)から直接単純合計する。
  // 運用者確認・実データ検算済み(2026-08-21): 有給金額(決算期合計)=Σ有給手当、有給(日)(決算期合計)=Σ有給日数
  // (対象期間の全給与行の単純合計)。billing側の結合結果を経由しないため、同月複数契約による
  // 重複計上の心配がない(給与CSV自体がスタッフ×月で一意なため)。
  const periodPayrolls = payrolls.filter((p) => targetMonths.includes(p.targetMonth));

  let totalSalesExTax = 0;
  let totalReferralFee = 0;
  let totalSalary = 0;
  let totalSocialInsurance = 0;
  let totalEmploymentInsurance = 0;
  let totalParkingFee = 0;
  let totalRetirement = 0;
  let totalLeaveCompensation = 0;
  let totalLeaveAllowance = 0;
  let totalNextMonthAdjustmentSales = 0;
  let totalNextMonthAdjustmentCost = 0;
  let totalGrossProfit = 0;
  let totalGrossProfitIncTax = 0;
  let totalRevenueIncTax = 0;
  let totalTransportSalary = 0;
  let totalTransportBilling = 0;
  let totalPaidLeaveAmount = 0;
  let totalPaidLeaveDays = 0;
  let totalBillingUnitPrice = 0;
  let totalPayUnitPrice = 0;
  let alertCount = 0;

  const staffSet = new Set<string>();
  const clientMap = new Map<string, ClientRanking>();
  // ★2026-08-27追加(22章タスク3): クライアント別・名目粗利率(契約単価の単純合計ベース)算出用に、
  // クライアントごとの請求＠(billingUnitPrice)・支払＠(payUnitPrice)合計、および月次内訳を集計する。
  const clientUnitPriceTotals = new Map<string, { billingUnitPriceSum: number; payUnitPriceSum: number }>();
  const clientMonthlyUnitPrice = new Map<string, Map<string, { billingUnitPriceSum: number; payUnitPriceSum: number }>>();

  // 月別マップ初期化
  const monthlyMap = new Map<string, MonthlyTrend>();
  targetMonths.forEach((m) => {
    monthlyMap.set(m, {
      month: m,
      dispatchSales: 0,
      referralSales: 0,
      totalSales: 0,
      cost: 0,
      grossProfit: 0,
      grossMarginRate: 0,
      transportDiff: 0,
      paidLeaveAmount: 0,
      paidLeaveDays: 0,
      billingUnitPriceSum: 0,
      payUnitPriceSum: 0,
      alertCount: 0,
      socialInsurance: 0,
      employmentInsurance: 0,
      transportSalary: 0,
      // ★2026-09-11追加(23章タスクA「月次サマリ」復活)。詳細な算出方法はtypes.ts参照。
      // 集計ループ内で積み上げるもの(staffCountを除く)は0で初期化し、ループ後にまとめて
      // 派生値(dispatch・salary・socialInsuranceOther・nominalGrossMarginRate)を計算する。
      // staffCountはmonthlyStaffSets(下記)から算出する。
      staffCount: 0,
      totalSalary: 0,
      transportBilling: 0,
      leaveCompensation: 0,
      leaveAllowance: 0,
      dispatch: 0,
      salary: 0,
      socialInsuranceOther: 0,
      // ★2026-09-18追加(はまさんの指摘): 社保他小計の内訳グループ(雇保・社保・交通費自社負担)
      // だけでは駐車場代が発生する行・月で内訳合計と一致しないため、駐車場代も独立集計する。
      parkingFee: 0,
      // ★2026-09-15追加(はまさんの指摘): 退職金配賦(RetirementPanel手入力、拠点・取込元によらず
      // 共通のretirementMapで解決される値)は社保他に畳み込まず、独立した項目として集計する。
      retirementAmount: 0,
      nominalGrossMarginRate: 0,
      nominalGrossMarginRateDataAvailable: false,
      // ★2026-09-16追加(はまさんの指摘・「集計」シートヘッダー行との突合)。詳細はtypes.ts参照。
      avgPaidLeaveDaysPerStaff: 0,
      // ★2026-09-25追加: 交通費(税抜)。手入力上書き値(transportExTaxMap)がある月のみ値を持つ。
      // 無い月はundefinedのまま(=「不明」表示、types.ts参照)。
      transportExTax: transportExTaxMap.get(m),
    });
  });

  // 月次スタッフ人数(staffCount)算出用。FiscalYearSummary.activeStaffCount(全期間・重複排除)と
  // 同じ考え方で、月ごとに重複排除したスタッフNoの集合を作る(★2026-09-11追加)。
  const monthlyStaffSets = new Map<string, Set<string>>();
  targetMonths.forEach((m) => monthlyStaffSets.set(m, new Set<string>()));

  periodResults.forEach((r) => {
    totalSalesExTax += r.billingAmountExTax;
    totalReferralFee += r.referralFee;
    totalSalary += r.paymentAmount;
    totalSocialInsurance += r.socialInsurance;
    totalEmploymentInsurance += r.employmentInsurance;
    totalParkingFee += r.parkingFee;
    totalRetirement += r.retirementAmount;
    // 15章: 手入力調整項目の内訳集計 (totalSalesExTax/totalSalary/totalGrossProfitには
    // 既に合成行として算入済みなので、ここでは検算・参考表示用に種類別内訳を別途積み上げるだけ)
    if (r.manualEntryType === 'LEAVE_COMPENSATION') totalLeaveCompensation += r.billingAmountExTax;
    if (r.manualEntryType === 'LEAVE_ALLOWANCE') totalLeaveAllowance += r.paymentAmount;
    if (r.manualEntryType === 'NEXT_MONTH_ADJUSTMENT_SALES') totalNextMonthAdjustmentSales += r.billingAmountExTax;
    if (r.manualEntryType === 'NEXT_MONTH_ADJUSTMENT_COST') totalNextMonthAdjustmentCost += r.paymentAmount;
    totalGrossProfit += r.grossProfitExTax;
    // 税込ベースの集計 (★2026-08-26追加。消費税率設定を決算期集計にも反映させるため)
    totalGrossProfitIncTax += r.grossProfitIncTax;
    totalRevenueIncTax += r.billingAmountIncTax;
    totalTransportSalary += r.salaryTransport;
    totalTransportBilling += r.billingTransport;
    // ★2026-09-28修正(はまさんの指摘・大阪2025-04の実データで確定): 請求＠(billingUnitPrice)が
    // 0の行(請求書印刷CSV/請求書スタナビシートとの紐付けに失敗し契約単価が取得できない行。
    // 行レベルのnominalGrossMarginRateDataAvailableもfalseになる行)は、支払＠(payUnitPrice)を
    // 求める側の計算(給与データの時間内(金額)÷時間内時間)には無関係に成立してしまうため、
    // 従来は「請求＠は0(寄与なし)だが支払＠だけは実額が合計に加算される」という非対称な集計に
    // なっていた。この結果、分子(支払＠合計)だけが実態より大きくなり、名目粗利率が不当に
    // 低く算出される不具合があった(実データ検証: 大阪2025-04、請求No欠落で請求書スタナビと
    // 結合できなかった株式会社ブンカの契約8件により、名目粗利率が本来の29.65%相当から
    // 15.67%まで押し下げられていたことを確認)。請求＠が無い行は支払＠も合計に含めないことで、
    // 分子・分母を常に同じ行の集合から算出するようにした(=請求＠が無い行はこの指標の計算対象
    // から完全に除外する)。
    const hasUnitPriceData = r.billingUnitPrice > 0;
    // 請求＠ (大阪人材集計シート方式: 契約ごとの請求単価の単純合計。重み付けしない)
    totalBillingUnitPrice += r.billingUnitPrice;
    // 支払＠ (同じく単純合計。請求＠が無い行はこの合計にも含めない)
    if (hasUnitPriceData) totalPayUnitPrice += r.payUnitPrice;
    // ★2026-08-26修正: info severity(社保負担額の差異検出など、参考ログ)を除いた
    // warning/error件数のみを「要確認アラート数」としてカウントする(hasActionableAlerts参照)
    alertCount += countActionableAlerts(r.alerts);

    // ★2026-09-25追加(はまさんの指摘・紹介手数料の決算期集計対応): 紹介手数料の合成行
    // (manualEntryType==='REFERRAL_FEE')は、staffNoに実在のスタッフではなく紹介先クライアント名
    // (大阪の運用)等が入りうるため、スタッフ人数集計(activeStaffCount・月次staffCount)からは
    // 除外する(含めると「稼働スタッフ人数」がクライアント名の分だけ水増しされてしまう)。
    if (r.staffNo && r.staffNo !== 'N/A' && r.manualEntryType !== 'REFERRAL_FEE') {
      staffSet.add(r.staffNo);
      // ★2026-09-11追加(23章タスクA): 月次スタッフ人数(staffCount)集計用
      monthlyStaffSets.get(r.targetMonth)?.add(r.staffNo);
    }

    // クライアント集計
    if (r.clientCode && r.clientCode !== 'N/A') {
      const existing = clientMap.get(r.clientCode) || {
        clientCode: r.clientCode,
        clientName: r.clientName,
        totalSales: 0,
        totalGrossProfit: 0,
        grossMarginRate: 0,
        staffCount: 0,
        nominalGrossMarginRate: 0,
        nominalGrossMarginRateDataAvailable: false,
        monthlyNominalMarginTrend: [],
      };
      existing.totalSales += r.billingAmountExTax;
      existing.totalGrossProfit += r.grossProfitExTax;
      existing.staffCount += 1;
      existing.grossMarginRate =
        existing.totalSales > 0
          ? Number(((existing.totalGrossProfit / existing.totalSales) * 100).toFixed(2))
          : 0;
      clientMap.set(r.clientCode, existing);

      // 名目粗利率(契約単価の単純合計ベース)算出用の請求＠・支払＠集計(全期間・月次の両方)。
      // 上記と同じ理由(請求＠が無い行は支払＠も合計に含めない)。
      const unitTotals = clientUnitPriceTotals.get(r.clientCode) || { billingUnitPriceSum: 0, payUnitPriceSum: 0 };
      unitTotals.billingUnitPriceSum += r.billingUnitPrice;
      if (hasUnitPriceData) unitTotals.payUnitPriceSum += r.payUnitPrice;
      clientUnitPriceTotals.set(r.clientCode, unitTotals);

      const monthlyForClient = clientMonthlyUnitPrice.get(r.clientCode) || new Map();
      const monthTotals = monthlyForClient.get(r.targetMonth) || { billingUnitPriceSum: 0, payUnitPriceSum: 0 };
      monthTotals.billingUnitPriceSum += r.billingUnitPrice;
      if (hasUnitPriceData) monthTotals.payUnitPriceSum += r.payUnitPrice;
      monthlyForClient.set(r.targetMonth, monthTotals);
      clientMonthlyUnitPrice.set(r.clientCode, monthlyForClient);
    }

    // 月別推移集計
    const mTrend = monthlyMap.get(r.targetMonth);
    if (mTrend) {
      mTrend.dispatchSales += r.billingAmountExTax;
      mTrend.referralSales += r.referralFee;
      mTrend.totalSales += r.billingAmountExTax + r.referralFee;
      mTrend.cost += r.totalCostExTax;
      mTrend.grossProfit += r.grossProfitExTax;
      mTrend.transportDiff += r.transportDiff;
      // 請求＠が無い行は支払＠も合計に含めない(上記と同じ理由)。
      mTrend.billingUnitPriceSum += r.billingUnitPrice;
      if (hasUnitPriceData) mTrend.payUnitPriceSum += r.payUnitPrice;
      mTrend.alertCount += countActionableAlerts(r.alerts);
      // ★2026-08-27追加(22章タスク2): 自社負担コスト(雇用保険・社会保険・交通費)の月次内訳
      mTrend.socialInsurance += r.socialInsurance;
      mTrend.employmentInsurance += r.employmentInsurance;
      mTrend.transportSalary += r.salaryTransport;
      mTrend.grossMarginRate =
        mTrend.dispatchSales > 0
          ? Number(((mTrend.grossProfit / mTrend.dispatchSales) * 100).toFixed(2))
          : 0;
      // ★2026-09-11追加(23章タスクA「月次サマリ」復活): 大阪人材の集計シートと同じ項目の月次内訳。
      // dispatch・salary・socialInsuranceOther・nominalGrossMarginRateは、ここでは積み上げず
      // 全月分の素材が揃ってからまとめて後段で算出する(下記参照)。
      mTrend.totalSalary += r.paymentAmount;
      mTrend.transportBilling += r.billingTransport;
      if (r.manualEntryType === 'LEAVE_COMPENSATION') mTrend.leaveCompensation += r.billingAmountExTax;
      if (r.manualEntryType === 'LEAVE_ALLOWANCE') mTrend.leaveAllowance += r.paymentAmount;
      // ★2026-09-14追加(はまさんの指摘・大阪の実データ「契約別売上実績表（2023.9)」で最終確認):
      // 駐車場代は「集計」シート(大阪方式)には存在しない列。支払額(総支給額)に含まれる手当のため、
      // 交通費と同じく給与総額から除いてsocialInsuranceOther(社保他)の側に畳み込んで集計する
      // (★2026-10-05修正: 以前は粗利で支払額と別にもう一度引いていた。下記の派生値算出コメント参照)。
      mTrend.socialInsuranceOther += r.parkingFee;
      // ★2026-09-18追加(はまさんの指摘): 社保他小計の内訳(雇保/社保/交通費自社負担)だけでは
      // 駐車場代が発生する行・月で内訳合計と一致しないため、駐車場代も独立集計する
      // (socialInsuranceOtherへの加算は上のr.parkingFee加算で既に行われている。この
      // mTrend.parkingFeeは表示専用の内訳項目で、grossProfitの計算自体には影響しない)。
      mTrend.parkingFee += r.parkingFee;
      // ★2026-09-15修正(はまさんの指摘): 退職金配賦(retirementAmount)は、拠点・取込元
      // (CSV/Excel/手入力)によらずRetirementPanel.tsxの手入力データを`targetMonth_staffNo`で
      // 引き当てて得る値であり(このr.retirementAmount自体は上記のretirementMap経由で既に
      // 全社共通ロジックで解決済み)、大阪の給与シートに列が無いことと「大阪の退職金配賦が
      // 常に0である」ことは別問題(現時点でデータ未入力なだけで、今後入力されうる)。
      // 社保他に無言で畳み込むと、退職金配賦が入力されても月次サマリ表からは見えなくなって
      // しまうため、社保他とは別の独立した項目として集計する(下記socialInsuranceOtherの
      // 派生値算出コメント、およびtypes.tsのMonthlyTrend.retirementAmount参照)。
      mTrend.retirementAmount += r.retirementAmount;
    }
  });

  // 月次サマリの派生値をまとめて確定する(★2026-09-11追加、23章タスクA。詳細な定義はtypes.ts参照)。
  //
  // ★2026-09-14修正(はまさんの指摘・実データ再検証): 初回実装時は「集計」シートの列見出し
  // (雇保・社保・交通費が横に並ぶ)をそのまま鵜呑みにして、grossProfitとは別の
  // summaryGrossProfitという並行フィールドを設け、独自に(派遣売上−(給与総額+社保他))を
  // 計算していた。しかし大阪の実データ(契約別売上実績表（2023.9)、オリエントサービス・
  // 松原有希さんの契約)で最終検証した結果、以下が判明したため、この方式は撤回し
  // grossProfitに一本化した(詳細な検算過程はtypes.tsのコメント参照):
  // 1. r.paymentAmount(総支給額)には給与側交通費支給額(salaryTransport)が既に内包されている
  //    (実データ検算済み: 総支給額236650 = 契約内202350+有給手当10650+交通費17050+交通費6600)。
  // 2. r.socialInsurance(社保負担額、請求CSV由来)には雇用保険が既に内包されている想定であり、
  //    給与CSV側の社保合計額でも実データで裏付けが取れている(社保合計額32829 =
  //    健康保険11319+介護保険0+厚生年金20130+厚生年金基金0+雇用保険1380)。
  // 3. 大阪の給与一覧シートには駐車場代に該当する列が構造的に存在しない(常に0)。
  //    ★2026-09-15修正(はまさんの指摘): 退職金配賦(retirementAmount)はCSV/Excel取込とは無関係の
  //    RetirementPanel手入力項目であり、「大阪に列が無い」こととは無関係に、拠点を問わず今後
  //    実際に入力されうる。社保他に畳み込まず、独立した項目として月次サマリ表に表示する。
  // 1・2の結果、給与総額から交通費をあらかじめ除き(給与総額=ΣpaymentAmount−ΣsalaryTransport)、
  // 社保他に雇用保険を加算しない(社保他=socialInsurance+transportSalary+parkingFee。3.を踏まえ
  // 松山・四国向けに駐車場代も畳み込んで一致を保証する。退職金配賦は下記のとおり別項目)
  // ようにすると、「派遣売上−(給与総額+社保他+退職金配賦)」は代数的に整理すると
  // 「dispatchSales−ΣpaymentAmount−ΣsocialInsurance−Σ駐車場代−Σ退職金配賦」に一致し、
  // これは既存のgrossProfit(dispatchSales−ΣpaymentAmount−ΣsocialInsurance−駐車場代−退職金配賦)
  // と完全に同じ式になる。実データ(287084−238616−38713=9755 と 287084−244596−32733=9755)でも
  // 完全一致を確認済みのため、独立した並行フィールド(summaryGrossProfit)は廃止し、月次サマリ表の
  // 「実質粗利益」列には既存のgrossProfit(mTrend.grossProfit)をそのまま表示する。以下の内訳は
  // grossProfitの計算結果を表示用に分解しただけであり、新しい計算ロジックではない。
  monthlyMap.forEach((mTrend, month) => {
    mTrend.staffCount = monthlyStaffSets.get(month)?.size || 0;
    // 派遣 = 派遣売上 − 交通費(相手企業負担) − 休業分補償 (「集計」シートの実際の数式の逆算)
    mTrend.dispatch = mTrend.dispatchSales - mTrend.transportBilling - mTrend.leaveCompensation;
    // 給与総額(Excel方式) = ΣpaymentAmount − ΣsalaryTransport (上記1.、交通費を除く)
    // ★2026-10-05: 駐車場代も支払額(総支給額)に含まれるので給与総額から除き、社保他(自社負担)の側に表示する
    mTrend.totalSalary = mTrend.totalSalary - mTrend.transportSalary - mTrend.parkingFee;
    // 給与 = 給与総額 − 休業手当 (「集計」シートの実際の数式の逆算)
    mTrend.salary = mTrend.totalSalary - mTrend.leaveAllowance;
    // 社保他 = 社保(雇用保険込み、請求CSV由来) + 交通費(自社負担) + 駐車場代
    // (上記2.・3.。雇用保険は既に社保に含まれているため別途加算しない。駐車場代は上の
    // forEachループ内で既にmTrend.socialInsuranceOtherへ加算済み。退職金配賦は含めない
    // ・別フィールドmTrend.retirementAmountとして独立集計する)
    mTrend.socialInsuranceOther += mTrend.socialInsurance + mTrend.transportSalary;
    // 名目粗利率(当月) = 1 − 支払＠/請求＠ (FiscalYearSummary.nominalGrossMarginRateの月次分解)
    mTrend.nominalGrossMarginRateDataAvailable = mTrend.billingUnitPriceSum > 0;
    mTrend.nominalGrossMarginRate = mTrend.billingUnitPriceSum > 0
      ? Number(((1 - mTrend.payUnitPriceSum / mTrend.billingUnitPriceSum) * 100).toFixed(2))
      : 0;
  });

  // クライアントごとの名目粗利率(全期間)・月次推移を確定する
  clientMap.forEach((client, clientCode) => {
    const totals = clientUnitPriceTotals.get(clientCode);
    if (totals && totals.billingUnitPriceSum > 0) {
      client.nominalGrossMarginRateDataAvailable = true;
      client.nominalGrossMarginRate = Number(
        ((1 - totals.payUnitPriceSum / totals.billingUnitPriceSum) * 100).toFixed(2)
      );
    }
    const monthlyForClient = clientMonthlyUnitPrice.get(clientCode);
    client.monthlyNominalMarginTrend = targetMonths.map((m) => {
      const agg = monthlyForClient?.get(m);
      if (!agg || agg.billingUnitPriceSum <= 0) {
        return { month: m, nominalGrossMarginRate: 0, dataAvailable: false };
      }
      return {
        month: m,
        nominalGrossMarginRate: Number(((1 - agg.payUnitPriceSum / agg.billingUnitPriceSum) * 100).toFixed(2)),
        dataAvailable: true,
      };
    });
  });

  // 有給金額・有給(日) (決算期合計) = 対象期間の全給与行の単純合計(上記コメント参照)
  // ★2026-09-02修正(スタッフ給与明細バグ報告): 前月集計漏れの手入力等で「有休手当」列
  // (paidLeaveAllowance2)に金額が計上されているケースが「有給手当」(paidLeaveAllowance)
  // だけを見ていると集計から漏れてしまっていたため、両方を合算するようにした。
  periodPayrolls.forEach((p) => {
    const paidLeaveAmount = (p.paidLeaveAllowance || 0) + (p.paidLeaveAllowance2 || 0);
    totalPaidLeaveAmount += paidLeaveAmount;
    totalPaidLeaveDays += p.paidLeaveDays || 0;

    const mTrend = monthlyMap.get(p.targetMonth);
    if (mTrend) {
      mTrend.paidLeaveAmount += paidLeaveAmount;
      mTrend.paidLeaveDays += p.paidLeaveDays || 0;
    }
  });

  // 1人当たり有給日数(当月) = 有給日数 ÷ スタッフ人数 (★2026-09-16追加。
  // FiscalYearSummary.avgPaidLeaveDaysPerStaffの月次分解)。
  // ★2026-10-14修正(はまさんの指摘): 以前は上のmonthlyMap.forEach(mTrend.paidLeaveDays
  // 積み上げ前)の中で計算していたため、常に0になっていた(mTrend.paidLeaveDaysが
  // このperiodPayrolls.forEachで積み上がるのはこの後のため)。paidLeaveDays確定後に計算する。
  monthlyMap.forEach((mTrend) => {
    mTrend.avgPaidLeaveDaysPerStaff =
      mTrend.staffCount > 0 ? Number((mTrend.paidLeaveDays / mTrend.staffCount).toFixed(2)) : 0;
  });

  // ★2026-08-27追加(22章タスク2): 有給残日数アラート用。
  // 「有給残日数」は月ごとの残高(累積値)であり、対象期間の全月を単純合計すると二重計上になるため、
  // スタッフごとに対象期間内で最も新しい対象月の値だけを採用する。
  const latestPayrollByStaff = new Map<string, PayrollRow>();
  periodPayrolls.forEach((p) => {
    if (!p.staffNo) return;
    const existing = latestPayrollByStaff.get(p.staffNo);
    if (!existing || p.targetMonth > existing.targetMonth) {
      latestPayrollByStaff.set(p.staffNo, p);
    }
  });
  const staffPaidLeaveBalances: FiscalYearSummary['staffPaidLeaveBalances'] = [];
  latestPayrollByStaff.forEach((p) => {
    staffPaidLeaveBalances.push({
      staffNo: p.staffNo,
      staffName: p.staffName,
      targetMonth: p.targetMonth,
      paidLeaveRemainingDays: p.paidLeaveRemainingDays ?? 0,
    });
  });
  staffPaidLeaveBalances.sort((a, b) => b.paidLeaveRemainingDays - a.paidLeaveRemainingDays);
  // 有給取得率(%相当の平均値) = 有給取得日数合計 ÷ スタッフ人数 (=avgPaidLeaveDaysPerStaffと同一定義)。
  // ★2026-08-27修正(22-5・22-7章): 当初「取得日数÷(取得日数+有給残日数)」という消化率の
  // 近似式で実装していたが、運用者確認の結果「有給残日数はスタッフの有給管理上それ自体が
  // 正確さを求められる数値であり、他の値と組み合わせて近似的な指標を作る材料には使わない」
  // 方針となったため、有給残日数を一切使わない実績値のみの定義(22-2の当初依頼どおり)に戻した。
  // 有給残日数そのもの(staffPaidLeaveBalances・アラート機能)は従来どおり使用する。
  const paidLeaveUtilizationRateDataAvailable = staffSet.size > 0;
  const paidLeaveUtilizationRate =
    staffSet.size > 0 ? Number((totalPaidLeaveDays / staffSet.size).toFixed(2)) : 0;

  // ★2026-08-27追加(22章タスク2)。★2026-08-27修正(22-5・22-7章): 当初「スタッフ区分」列の
  // 文字列に「退職」を含むかで判定していたが、運用者が実データを確認した結果そのような
  // 文字列は出現しないことが判明した(常に離職率0%になるバグ)。21-5の当初設計どおり、
  // スタッフ区分の内容には依存しない「在籍有無ベース」に戻す: ある月の給与CSVに
  // 存在した(=在籍していた)スタッフNoが、対象期間内の以降のどの月の給与CSVにも
  // 現れなくなった割合を算出する。新規のCSV取り込みは不要(既存の給与CSVの蓄積のみで算出可能)。
  const monthsWithPayrollData = targetMonths.filter((m) => periodPayrolls.some((p) => p.targetMonth === m));
  const activeStaffByMonth = new Map<string, Set<string>>();
  monthsWithPayrollData.forEach((m) => activeStaffByMonth.set(m, new Set()));
  periodPayrolls.forEach((p) => {
    if (!p.staffNo) return;
    activeStaffByMonth.get(p.targetMonth)?.add(p.staffNo);
  });
  let turnoverBase = 0;
  let turnoverLeavers = 0;
  for (let i = 0; i < monthsWithPayrollData.length - 1; i++) {
    const base = activeStaffByMonth.get(monthsWithPayrollData[i])!;
    const laterUnion = new Set<string>();
    for (let j = i + 1; j < monthsWithPayrollData.length; j++) {
      activeStaffByMonth.get(monthsWithPayrollData[j])!.forEach((s) => laterUnion.add(s));
    }
    base.forEach((staffNo) => {
      turnoverBase += 1;
      if (!laterUnion.has(staffNo)) turnoverLeavers += 1;
    });
  }
  const turnoverRateDataAvailable = monthsWithPayrollData.length >= 2 && turnoverBase > 0;
  const turnoverRate = turnoverBase > 0 ? Number(((turnoverLeavers / turnoverBase) * 100).toFixed(2)) : 0;

  const totalRevenueExTax = totalSalesExTax + totalReferralFee;
  const totalCostExTax = totalSalary + totalSocialInsurance + totalParkingFee + totalRetirement;
  const overallGrossMarginRate =
    totalSalesExTax > 0 ? Number(((totalGrossProfit / totalSalesExTax) * 100).toFixed(2)) : 0;
  const avgPaidLeaveDaysPerStaff =
    staffSet.size > 0 ? Number((totalPaidLeaveDays / staffSet.size).toFixed(2)) : 0;
  // 請求書印刷CSVが1件も読み込まれていない(=単価データが1件もない)場合はfalseにし、
  // UI側で「0円」と「データなし」を区別できるようにする
  const billingUnitPriceDataAvailable = periodResults.some((r) => r.billingUnitPrice > 0);
  // 給与CSVに時間内時間データが1件も無い場合はfalse
  const payUnitPriceDataAvailable = periodResults.some((r) => r.payUnitPrice > 0);
  // 名目粗利率(%) = 1 - 支払＠/請求＠ (大阪人材集計シートK列と同一定義)
  const nominalGrossMarginRate =
    totalBillingUnitPrice > 0
      ? Number(((1 - totalPayUnitPrice / totalBillingUnitPrice) * 100).toFixed(2))
      : 0;

  const monthlyTrends = Array.from(monthlyMap.values());
  const clientRankings = Array.from(clientMap.values()).sort(
    (a, b) => b.totalGrossProfit - a.totalGrossProfit
  );

  return {
    fiscalYear: parseInt(startYearStr, 10),
    startMonth: targetMonths[0],
    endMonth: targetMonths[targetMonths.length - 1],
    totalSalesExTax,
    totalReferralFee,
    totalRevenueExTax,
    totalSalary,
    totalSocialInsurance,
    totalEmploymentInsurance,
    totalParkingFee,
    totalRetirement,
    totalCostExTax,
    totalLeaveCompensation,
    totalLeaveAllowance,
    totalNextMonthAdjustmentSales,
    totalNextMonthAdjustmentCost,
    totalGrossProfit,
    totalGrossProfitIncTax,
    totalRevenueIncTax,
    overallGrossMarginRate,
    totalTransportSalary,
    totalTransportBilling,
    totalTransportDiff: totalTransportSalary - totalTransportBilling,
    // ★2026-09-25追加: 値がある月(transportExTaxMap)だけを合算する(無い月を0として合算すると
    // 過小表示になるため)。対象期間の全月が「不明」の場合は0・falseになる。
    totalTransportExTax: targetMonths.reduce((sum, m) => sum + (transportExTaxMap.get(m) || 0), 0),
    transportExTaxDataAvailable: targetMonths.some((m) => transportExTaxMap.has(m)),
    totalPaidLeaveAmount,
    totalPaidLeaveDays,
    avgPaidLeaveDaysPerStaff,
    avgPaidLeaveAmountPerStaff:
      staffSet.size > 0 ? Number((totalPaidLeaveAmount / staffSet.size).toFixed(2)) : 0,
    paidLeaveUtilizationRate,
    paidLeaveUtilizationRateDataAvailable,
    staffPaidLeaveBalances,
    turnoverRate,
    turnoverRateDataAvailable,
    totalBillingUnitPrice,
    billingUnitPriceDataAvailable,
    totalPayUnitPrice,
    payUnitPriceDataAvailable,
    nominalGrossMarginRate,
    activeStaffCount: staffSet.size,
    totalBillingCount: periodResults.length,
    alertCount,
    monthlyTrends,
    clientRankings,
  };
}
