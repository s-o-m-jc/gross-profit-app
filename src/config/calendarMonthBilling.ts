/**
 * 派遣事業 粗利・経理管理システム
 * 締め日が月末でない取引先の売上の扱い (★2026-12-15追加、はまさんの決定「Excelが正。データは①②③のCSVだけから取る」。適用は utils/calendarMonthBilling.ts)
 *
 * 四国の経理は、勤怠明細票の実績ＣＳＶシートの上部の一覧(S3:T20「15日・20日・25日締めで1日〜末日を売上にするスタッフ」、
 * K13:L20「交通費内税」)の取引先について、②の請求額(締め日の期間の額)を、スタッフ別シートの暦月(1日〜末日)の額に毎月手で置き換えていた。
 * 暦月の額 = 区分ごとに切り捨て(①の時間 × 請求単価)の合計 + ③の交通費(内税の取引先は ROUNDUP(÷1.1))。
 * ★2607の14人(この一覧の取引先と電通)で、①③から1円まで再現できることを確かめた。
 */
import type { CompanyId } from './companies';

export interface CalendarMonthBillingClient {
  companyId: CompanyId;
  clientCode: string;
  name: string;
  /** 締め日(表示用) */
  closing: string;
  /** 交通費が内税(③の交通費は税込。売上は ROUNDUP(÷1.1)) */
  inclusiveTransport: boolean;
  /** この月から暦月の額にする(Excelの一覧に初めて出た月) */
  fromMonth: string;
}

export const CALENDAR_MONTH_BILLING_CLIENTS: CalendarMonthBillingClient[] = [
  // ★2310〜★2607の一覧に毎月ある
  { companyId: 'shikoku', clientCode: '702', name: '鎌田醤油', closing: '20日締', inclusiveTransport: false, fromMonth: '2023-10' },
  // ★2310〜★2410(複数人)、★2602〜★2607(1人)
  { companyId: 'shikoku', clientCode: '98', name: '四国機器', closing: '15日締', inclusiveTransport: false, fromMonth: '2023-10' },
  // ★2511〜★2607(K13:L20「交通費内税」)
  { companyId: 'shikoku', clientCode: '229', name: '三菱電機システムサービス', closing: '15日締', inclusiveTransport: true, fromMonth: '2025-11' },
];

/**
 * 締め日が月末でないが、毎月は②の額(締め日の期間)のままにする取引先。決算月(9月)だけ9/21〜9/30の分を足し、10月から引く(未実装)。
 * ここにも暦月の一覧にも無い取引先が締め日の請求にあれば、確認画面で「扱いが未確認」と警告する。
 */
export const FISCAL_YEAR_END_ONLY_CLIENTS: { companyId: CompanyId; clientCode: string; name: string }[] = [
  { companyId: 'shikoku', clientCode: '31', name: '今治造船' },
  { companyId: 'shikoku', clientCode: '39', name: '今治造船' },
  { companyId: 'shikoku', clientCode: '693', name: '日本シップヤード' },
  { companyId: 'shikoku', clientCode: '640', name: '振興産業' },
  { companyId: 'shikoku', clientCode: '877', name: '多度津造船' },
];

/** 締め日の取引先の扱いを確かめる拠点(Excelで経理が手で直していたのが分かっているのは四国だけ) */
export const CLOSING_RULES_CHECKED_COMPANIES: CompanyId[] = ['shikoku'];
