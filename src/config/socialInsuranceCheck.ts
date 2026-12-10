/**
 * 派遣事業 粗利・経理管理システム
 * 社保負担額の検算(SOCIAL_INSURANCE_MISMATCHアラート)用の設定 (★2026-10-01追加)
 *
 * 請求データの「社保負担額」は会社負担で、大阪は「本人の健保・介護・年金 + 会社負担の雇用保険」、
 * 松山はさらに労災保険料(総支給 × 労災保険率)を含む(2026-10-01、本番データで確認: 松山は各月の
 * 社保加入者の大半がこの式と1円以内で一致。率は0.3%。2026-05から0.25%としていたが、2026-11-26に0.3%に戻した。下の表のコメント参照)。
 * 四国は、未払計上表から取り込んだ月(2023-10・2024-02・2024-03)の「社保他」が、本人の健保・年金+会社の雇用保険より
 * 総支給の約0.204%多い(労災保険料等と推定。1円単位では一致しないため0.2%の近似値。アラートの許容差500円の範囲で使う)。
 * 四国の売上実績一覧表由来の給与データは、社保に会社負担(社保他)そのものが入っているため、この率は使わない(calculator.ts)。
 * 率が変わったら、適用開始月(請求データの対象月)と率を1行追加する。
 */
import type { CompanyId } from './companies';

export type WorkersCompRate = { from: string; rate: number };

export const WORKERS_COMP_RATES_IN_SOCIAL_INSURANCE: Record<CompanyId, WorkersCompRate[]> = {
  osaka: [],
  shikoku: [{ from: '2000-01', rate: 0.002 }],
  matsuyama: [
    { from: '2000-01', rate: 0.003 },
    // ★2026-11-26変更(はまさんの判断): 2026-05からの0.25%は、雇用保険の会社負担を0.9%のままと仮定して出した値だった。
    // 雇用保険が令和8年度0.85%(2026-04〜)になったうえで、松山2026-07の②の社保負担額は、労災0.3%で84人全員が±2円以内に合い
    // (0.25%では84人全員が合わない。雇用保険に入っていない人の会社分も総支給のちょうど0.3%)、スタナビには0.3%が設定されていると判断した。
    // 経理への確認は、あとで取る(確認待ち)。
    { from: '2026-05', rate: 0.003 },
  ],
};

/** 対象年月に適用される労災保険率(社保負担額に含まれない会社は0) */
export function workersCompRate(rates: WorkersCompRate[], targetMonth: string): number {
  let rate = 0;
  for (const r of rates) if (targetMonth >= r.from) rate = r.rate;
  return rate;
}

/**
 * CSV取込み前の確認画面の検算(②の社保負担額と、①から見込んだ額)だけで使う率 (★2026-12-07追加、はまさんの決定)
 *
 * スタナビの②(出力オプション「社会保険料の～」「事業主負担額に労災保険～」付き)の社保負担額は、拠点によって中身が違う:
 * - 大阪: 本人の健保・介護・年金 + 会社の雇用保険 + 労災0.3% + 子ども・子育て拠出金(厚生年金の標準報酬 × 0.34%)。
 *   2026-09・10の②で確認(労災の対象は総支給額から46列目の実費(その他の非課税の支給)を除いた額。2026-09は32人全員、
 *   2026-10は30人中29人が±2円以内。拠出金の率は0.36%では大半が40〜70円合わず、0.34%で合う)。
 * - 松山: 拠出金は入っていない(2026-07の②で、拠出金なし・労災0.3%で84人全員が±2円以内)。労災の率は上のWORKERS_COMP_RATES_IN_SOCIAL_INSURANCE。
 * - 四国: 確かめない(労災等の率が近似値のため)。
 * 計算(雇保の表示・粗利)と、計算結果の社保差異アラート(calculator.ts、取込み済みのデータが対象)の率は変えない。
 */
export const CSV_CHECK_WORKERS_COMP_RATES: Record<CompanyId, WorkersCompRate[]> = {
  osaka: [{ from: '2000-01', rate: 0.003 }],
  shikoku: WORKERS_COMP_RATES_IN_SOCIAL_INSURANCE.shikoku,
  matsuyama: WORKERS_COMP_RATES_IN_SOCIAL_INSURANCE.matsuyama,
};

/** 子ども・子育て拠出金の率(厚生年金の標準報酬月額に対する率、会社負担)。社保負担額に入っていない拠点は空 */
export const CSV_CHECK_CHILD_CONTRIBUTION_RATES: Record<CompanyId, WorkersCompRate[]> = {
  osaka: [{ from: '2000-01', rate: 0.0034 }],
  shikoku: [],
  matsuyama: [],
};

/** 厚生年金の本人負担の率(標準報酬月額の推定に使う: 標準報酬 ≒ 本人の厚生年金 ÷ 9.15%) */
export const PENSION_EMPLOYEE_RATE = 0.0915;
