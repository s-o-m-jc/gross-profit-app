/**
 * 派遣事業 粗利・経理管理システム
 * CSV取込み(確認画面)で当てる、特定の月だけの調整の一覧 (★2026-12-15追加、はまさんの承認。適用は utils/csvImportAdjustments.ts)
 *
 * スタナビのデータの一時的な誤りを、Excel(経理の売上)と同じに直すためのもの。規則として一般化できないので、
 * 1件ずつ「会社・月・取引先・受注番号・スタッフ・③の金額」を書き、③の金額がちょうど一致したときだけ当てる(違えば当てずに警告)。
 */
import type { CompanyId } from './companies';

/**
 * ③の非課税の欄に、内税(税込)の交通費が入っている行。Excelと同じく税抜にする:
 * 税抜 = 金額 − 切り捨て(金額 ÷ 11)。その差(内税の消費税分)を②の請求額(税抜の売上)から引き、③の非課税からは外す(課税の交通費として扱う)。
 */
export interface InclusiveTransportInNonTaxable {
  companyId: CompanyId;
  targetMonth: string;
  clientCode: string;
  orderNo: string;
  staffNo: string;
  /** ③のその受注番号の行の非課税(非課税１〜５)の合計。これと一致したときだけ当てる */
  nonTaxableAmount: number;
  note: string;
}

// 電通プロモーション(四国の取引先833)の2026-07・08: 交通費を③の非課税の欄に税込で入れていた(②も同じ額)。
// ★2607の実績加工は1.1で割って税抜にしている(2026-07: …3623 −763円、…3738 −4,072円)。2026-09からはスタナビで交通費の欄(内税)に直っており、②も税抜。
export const INCLUSIVE_TRANSPORT_IN_NON_TAXABLE: InclusiveTransportInNonTaxable[] = [
  { companyId: 'shikoku', targetMonth: '2026-07', clientCode: '833', orderNo: '30001402', staffNo: '13623', nonTaxableAmount: 8400, note: '電通プロモーション 2026-07 内税の交通費' },
  { companyId: 'shikoku', targetMonth: '2026-07', clientCode: '833', orderNo: '30001901', staffNo: '13738', nonTaxableAmount: 44800, note: '電通プロモーション 2026-07 内税の交通費' },
  { companyId: 'shikoku', targetMonth: '2026-08', clientCode: '833', orderNo: '30001402', staffNo: '13623', nonTaxableAmount: 8000, note: '電通プロモーション 2026-08 内税の交通費' },
  { companyId: 'shikoku', targetMonth: '2026-08', clientCode: '833', orderNo: '30001901', staffNo: '13738', nonTaxableAmount: 21280, note: '電通プロモーション 2026-08 内税の交通費' },
];
