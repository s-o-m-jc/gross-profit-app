/**
 * 派遣事業 粗利・経理管理システム
 * CSV取込み前の確認画面(csvImportCheck.ts)で使う、四国の取込みの規則 (★2026-12-10追加、はまさんの決定)
 *
 * 1. 紹介手数料: スタナビの②(請求支払一覧)には、職業紹介の請求が「請求先部署名に『紹介』を含み、スタッフ番号・請求Noが空」の行として出る
 *    (四国2026-07〜10で9件)。②の読み取り(csvParser.ts parseBillingCsv)は請求No・スタッフ番号の両方が空の行を読み飛ばすため、
 *    派遣売上にも紹介手数料にも入らず抜け落ちていた。この行を紹介手数料(ReferralFeeRow、手入力と同じ形)として登録する。派遣売上には入れない。
 *    ②の「スタッフ氏名」欄は人の氏名ではなく「その他商品合計」なので、氏名は③の同じ取引先・同じ金額の商品の行の「商品－備考」(「◯◯分」)から取る。
 *    スタッフ番号はその氏名で引く(同じ月の①②と、登録済みの全月の給与・請求)。引けない・同名が複数いるときは、取引先番号で記録し、警告に出す
 *    (四国2026-07〜10の9件のうち8件は、登録済みの給与・請求の1人に決まった。紹介予定派遣の人と考えられる)。
 * 2. 立替金: ③の備考に「立替」「寸志」が無くても、①の「立替金」の欄と同じ額が、同じ人の③の非課税にあれば立替金とみなす
 *    (松山は matsuyamaCsvImport.ts に同じ規則がある。大阪は①に立替金の欄が無いので対象外)。
 *    ③のスタッフ番号は先頭の0で8桁にそろえてある(①②は5桁まで)ので、先頭の0を除いて比べる。
 */
import Papa from 'papaparse';
import type { InvoicePrintRow, PayrollRow, ReferralFeeRow } from '../types';

const norm = (s: unknown) => String(s ?? '').normalize('NFKC').trim();
/** 氏名の比べ方(空白を除く) */
const nameKey = (s: unknown) => norm(s).replace(/\s/g, '');
/** スタッフ番号の比べ方(先頭の0を除く。③は8桁にそろえてある) */
export const staffKey = (s: unknown) => norm(s).replace(/^0+(?=\d)/, '');
const num = (v: unknown) => Number(String(v ?? '').replace(/,/g, '')) || 0;

export interface KnownStaff {
  staffNo: string;
  staffName: string;
}

export interface CsvReferralFeeResult {
  rows: ReferralFeeRow[];
  warnings: string[];
  notes: string[];
}

/**
 * ②の紹介手数料の行を、紹介手数料(ReferralFeeRow)にする。
 * @param knownStaff 氏名からスタッフ番号を引く相手(同じ月の①②と、登録済みの全月の給与・請求)
 * @param registered その月に登録済みの紹介手数料(CSVで登録したものは取り込み直しで置き換えるので、比べるのは手入力のものだけ)
 */
export function extractCsvReferralFees(
  billingText: string,
  invoiceTexts: string[],
  targetMonth: string,
  knownStaff: KnownStaff[],
  registered: ReferralFeeRow[] = []
): CsvReferralFeeResult {
  const warnings: string[] = [];
  const notes: string[] = [];
  const parsed = Papa.parse<Record<string, string>>(billingText, { header: true, skipEmptyLines: true });
  const fields = parsed.meta.fields ?? [];
  const field = (...names: string[]) => fields.find((f) => names.includes(norm(f))) ?? '';
  const fDept = field('請求先部署名称', '請求先部署名');
  const fStaff = field('スタッフNo', 'ス番号', 'スタッフ番号');
  const fName = field('スタッフ氏名', '氏名');
  const fBillNo = field('請求No');
  const fClient = field('クライアント番号', 'ク番号');
  const fClientName = field('クライアント名称', 'クライアント');
  const fAmount = field('請求額');
  if (!fDept || !fAmount) return { rows: [], warnings, notes };

  const byName = new Map<string, Set<string>>();
  knownStaff.forEach((s) => {
    const n = nameKey(s.staffName);
    const no = staffKey(s.staffNo);
    if (!n || !no) return;
    byName.set(n, (byName.get(n) ?? new Set()).add(no));
  });
  const manual = registered.filter((r) => r.importSource !== 'csv' && r.targetMonth === targetMonth);
  // ③の商品の行(取引先番号・商品－金額・商品－備考・請求番号)
  const dash = (s: string) => norm(s).replace(/[−－‐-―]/g, '-');
  const goods = invoiceTexts.flatMap((t) => {
    const p = Papa.parse<Record<string, string>>(t, { header: true, skipEmptyLines: true });
    const fs = p.meta.fields ?? [];
    const g = (name: string) => fs.find((f) => dash(f) === name) ?? '';
    const [fc, fa, fr, fn] = [g('クライアント番号'), g('商品-金額'), g('商品-備考'), g('請求番号')];
    if (!fc || !fa) return [];
    return p.data
      .filter((r) => num(r[fa]) !== 0)
      .map((r) => ({ client: norm(r[fc]), amount: num(r[fa]), remark: norm(r[fr]), billingNo: norm(r[fn]) }));
  });

  const rows: ReferralFeeRow[] = [];
  const usedKeys = new Map<string, number>();
  const notFound: string[] = [];
  const skipped: string[] = [];
  const dropped: string[] = [];
  parsed.data.forEach((r) => {
    if (norm(r[fBillNo]) || norm(r[fStaff])) return; // 請求No・スタッフ番号のある行は今までどおり②の請求行
    const amount = num(r[fAmount]);
    if (!amount) return;
    const client = norm(r[fClient]);
    const clientName = norm(r[fClientName]);
    // 氏名: ③の同じ取引先・同じ金額の商品の行の備考(「◯◯分」)。1件に決まらなければ②の氏名欄(「その他商品合計」は氏名ではない)
    const g = goods.filter((x) => x.client === client && x.amount === amount);
    const fromInvoice = g.length === 1 ? g[0].remark.replace(/分$/, '').trim() : '';
    const billingName = norm(r[fName]);
    const name = fromInvoice || (billingName === 'その他商品合計' ? '' : billingName);
    const invoiceNo = g.length === 1 ? g[0].billingNo : '';
    const label = `取引先${client} ${clientName}・${name || '(氏名なし)'}・${amount.toLocaleString()}円`;
    if (!/紹介/.test(norm(r[fDept]))) {
      dropped.push(label);
      return;
    }
    const candidates = name ? [...(byName.get(nameKey(name)) ?? [])] : [];
    let staffNo: string;
    if (candidates.length === 1) {
      staffNo = candidates[0];
    } else {
      const base = `紹介-${client}`;
      const n = (usedKeys.get(base) ?? 0) + 1;
      usedKeys.set(base, n);
      staffNo = n === 1 ? base : `${base}-${n}`;
      const why = !name ? '③に氏名(商品の備考)が見つかりません' : candidates.length === 0 ? 'スタッフ番号が見つかりません' : `同じ氏名の人が${candidates.length}人います`;
      notFound.push(`${label}(${why}。「${staffNo}」で記録します)`);
    }
    // 手入力で登録済みのもの(同じ金額で、スタッフ番号が同じか、手入力の欄に同じ氏名がある)は二重に登録しない
    const dup = manual.find(
      (m) => m.amount === amount && (staffKey(m.staffNo) === staffKey(staffNo) || (!!name && nameKey(`${m.staffNo}${m.memo ?? ''}`).includes(nameKey(name))))
    );
    if (dup) {
      skipped.push(label);
      return;
    }
    rows.push({
      id: `CSVREF_${targetMonth}_${rows.length + 1}`,
      targetMonth,
      staffNo,
      amount,
      memo: `CSV取込み(②の紹介手数料の行${invoiceNo ? `、③請求番号${invoiceNo}` : ''}): ${clientName} ${name}`.trim(),
      importSource: 'csv',
    });
  });

  if (rows.length > 0) {
    notes.push(
      `②の紹介手数料の行${rows.length}件(計${rows.reduce((s, r) => s + r.amount, 0).toLocaleString()}円)を、紹介手数料として登録します(派遣売上には入れません)。この月にCSVで登録した紹介手数料は置き換わります(手入力のものは残ります)。`
    );
  }
  if (notFound.length > 0) warnings.push(`紹介手数料の行のスタッフ番号を、氏名で特定できませんでした: ${notFound.join('、')}`);
  if (skipped.length > 0) warnings.push(`紹介手数料の行のうち、手入力で登録済みと思われるため登録しないもの: ${skipped.join('、')}`);
  if (dropped.length > 0) warnings.push(`②のスタッフ番号・請求Noが空の行で、取り込まれないもの(紹介手数料ではない): ${dropped.join('、')}`);
  return { rows, warnings, notes };
}

/**
 * ①の立替金と同じ額が、同じ人の③の非課税(プラス)にあれば、その③の行を立替金とみなす(備考で判定済みの行はそのまま)。
 * 1人につき1行だけ(①の立替金は1人1つの欄のため)。
 */
export function markReimbursementsByPayroll(
  invoiceRows: InvoicePrintRow[],
  payrollRows: PayrollRow[]
): { invoiceRows: InvoicePrintRow[]; marked: { staffNo: string; amount: number }[] } {
  const reimbursementByStaff = new Map(payrollRows.filter((p) => (p.reimbursement || 0) > 0).map((p) => [staffKey(p.staffNo), p.reimbursement || 0]));
  const remarkStaff = new Set(invoiceRows.filter((i) => (i.reimbursementAmount || 0) > 0).map((i) => staffKey(i.staffNo)));
  const used = new Set<string>();
  const marked: { staffNo: string; amount: number }[] = [];
  const out = invoiceRows.map((inv) => {
    const staff = staffKey(inv.staffNo);
    const nt = inv.nonTaxableAmount || 0;
    if (!staff || nt <= 0 || inv.reimbursementAmount || remarkStaff.has(staff) || used.has(staff)) return inv;
    if (reimbursementByStaff.get(staff) !== nt) return inv;
    used.add(staff);
    marked.push({ staffNo: staff, amount: nt });
    return { ...inv, reimbursementAmount: nt };
  });
  return { invoiceRows: out, marked };
}
