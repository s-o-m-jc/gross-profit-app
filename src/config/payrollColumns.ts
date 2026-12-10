/**
 * 派遣事業 粗利・経理管理システム
 * 給与計算書印刷CSV(①)の交通費の列(拠点ごと) (★2026-11-26追加)
 *
 * スタナビの給与計算書印刷CSVは3拠点とも76列で並びは同じだが、手当の枠の見出しが拠点ごとに違う。
 * 交通費は31列目と46列目の枠: 大阪・四国は2つとも「交通費」(今までの読み方で読める)、松山は31列目「交通費」・46列目「非課税他１」。
 * 松山のCSVでは46列目が読めず、2026-07の給与の交通費(471,099円・67件)が0円になっていた。
 * undefinedの拠点は今までの読み方(csvParser.tsのparsePayrollCsv)。CSVの取込み(確認画面)でだけ使い、過去実績Excel取込みには使わない。
 */
import type { CompanyId } from './companies';
import type { PayrollTransportColumns } from '../utils/csvParser';

export const PAYROLL_TRANSPORT_COLUMNS: Record<CompanyId, PayrollTransportColumns | undefined> = {
  shikoku: undefined,
  osaka: undefined,
  matsuyama: { first: ['交通費', '交通費1'], second: ['非課税他1', '交通費2'] },
};

/**
 * ①の2つ目の交通費の枠(46列目、PayrollRow.transport2Amount)が交通費ではない拠点 (★2026-12-07追加、はまさんの決定)
 *
 * 大阪の給与計算書印刷CSVは、通勤の交通費を31列目「交通費」で払い、46列目の「交通費」の枠は健診代などの実費・立替金・寸志の
 * 受け渡しに使っている(2026-10は4人・計21,530円、どれも交通費ではない)。画面ではこの枠の額を交通費ではなく
 * 「その他の非課税の支給」として表示する。取込みの処理・保存するデータは変えず、表示の前に読み替える(utils/payrollDisplay.ts)。
 * 松山は46列目「非課税他１」が交通費、四国は交通費1+2が支給交通費なので対象外。
 */
export const SECOND_TRANSPORT_SLOT_IS_OTHER_NON_TAXABLE: Record<CompanyId, boolean> = {
  shikoku: false,
  osaka: true,
  matsuyama: false,
};
