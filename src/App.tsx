/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  Calculator,
  Table,
  BarChart2,
  ShieldAlert,
  FileSpreadsheet,
  Loader2,
  AlertTriangle,
  Wallet,
  Briefcase,
  Handshake,
  Database,
} from 'lucide-react';
import { Header } from './components/Header';
import { CsvUploader, CsvBatchImport } from './components/CsvUploader';
import { PastExcelImportPanel } from './components/PastExcelImportPanel';
import { MonthlyDataPanel } from './components/MonthlyDataPanel';
import { ChangeHistoryPanel } from './components/ChangeHistoryPanel';
import { PersonInChargePanel } from './components/PersonInChargePanel';
import { RetirementPanel } from './components/RetirementPanel';
import { ReferralFeePanel } from './components/ReferralFeePanel';
import { MonthlyCalculationTable } from './components/MonthlyCalculationTable';
import { StaffPayrollDetail } from './components/StaffPayrollDetail';
import { AnomalyAuditPanel } from './components/AnomalyAuditPanel';
import { FiscalYearAnalytics } from './components/FiscalYearAnalytics';
import { MCodeReferenceModal } from './components/MCodeReferenceModal';
import { ExportModal } from './components/ExportModal';
import { LoginPage } from './components/LoginPage';
import { AccessStatusScreen } from './components/AccessStatusScreen';
import { ApprovalInboxModal } from './components/ApprovalInboxModal';
import { supabase } from './lib/supabaseClient';

import {
  PayrollRow,
  BillingRow,
  InvoicePrintRow,
  RetirementRow,
  ReferralFeeRow,
  LeaveCompensationRow,
  LeaveAllowanceRow,
  NextMonthAdjustmentRow,
  PaidLeaveOverrideRow,
  PersonInChargeRow,
  TransportExTaxOverrideRow,
  FiscalYearSummary,
} from './types';
import { calculateGrossProfit, calculateFiscalYearSummary, getFiscalYearMonths } from './utils/calculator';
import { COMPANIES, DEFAULT_COMPANY_ID, getCompanyConfig, CompanyId } from './config/companies';
import {
  AppMonthlyData,
  CompanyMonthlyData,
  MonthlyDataState,
  ManualEntryCategory,
  initialAppMonthlyData,
  flattenCompanyMonths,
  mergeGroupedRowsIntoCompanyMonths,
  groupByTargetMonth,
  addManualEntryRow,
  removeManualEntryRow,
  upsertPersonInChargeRow,
  upsertTransportExTaxOverrideRow,
  deleteCompanyMonth,
} from './utils/monthlyData';
import { loadAppState, saveAppState } from './utils/persistence';
import { buildEffectiveTransportExTaxRows } from './utils/transportExTaxDisplay';
import { TRANSPORT_EX_TAX_DEFINITIONS } from './config/transportExTax';
import { WORKERS_COMP_RATES_IN_SOCIAL_INSURANCE } from './config/socialInsuranceCheck';
import { toDisplayPayrollRows } from './utils/payrollDisplay';
import { SaveManager, fetchCompanyMonths } from './utils/saveSync';
import { downloadBackupFile, parseBackupFile } from './utils/backupFile';
import { useAuth, Profile } from './lib/AuthContext';
import { APP_COMMIT, formatAppVersion } from './version';

// ★2026-09-17追加(はまさんの指摘): 過去データを2023年分まで遡って取り込んでいく運用のため、
// 決算期セレクタの選択肢は最低でもこの年から選べるようにする(実データがさらに古い場合は
// そちらを優先。下記buildFiscalYearOptions参照)。
const MIN_FISCAL_YEAR_FLOOR = 2023;

/** 対象年月("YYYY-MM")が属する決算期を、決算開始月を基準に「開始年」で返す(不正な形式はnull)。 */
function fiscalStartYearForMonth(targetMonth: string, startMonth: number): number | null {
  const m = targetMonth.match(/^(\d{4})-(\d{2})$/);
  if (!m) return null;
  const year = parseInt(m[1], 10);
  const month = parseInt(m[2], 10);
  return month >= startMonth ? year : year - 1;
}

/**
 * 決算開始月(会社ごとに異なる。src/config/companiesの設定テーブル参照)から、
 * 決算期セレクタの選択肢を組み立てる。
 * 3社確定値(要件整理12章): 大阪人材=07 / 四国人材=10 / 松山人材=09。
 *
 * ★2026-09-17修正(はまさんの指摘):
 * 1. 従来は実行時点の年(new Date().getFullYear())を基準に直近3期分しか選択肢を作らず、
 *    2023年を含む決算期を選べなかった。過去データを遡って取り込んでいく運用と合わないため、
 *    実際にmonthlyDataに存在する対象年月の範囲(dataMonths)まで遡り、かつ最低でも
 *    MIN_FISCAL_YEAR_FLOOR(2023)年開始の決算期までは選べるように選択肢を生成するよう変更した。
 *    上限側(直近側)も同様に、実データが実行時点より先の決算期まで進んでいればそちらを使う
 *    (通常は実行時点を含む決算期が上限になる)。
 * 2. ラベルの表記を「開始年+開始月」(例: 2023年7月期)から「終了年+終了月」(例: 2024年6月期)に
 *    変更した(期間の範囲表示(2023/07〜2024/06)自体は変更なし)。ただし4月始まり(年度呼称)の
 *    会社は対象外(「◯◯年度」は日本の会計慣行上「開始年」を指すのが一般的なため、この呼び方が
 *    現状使われている大阪・松山・四国の3社にはそもそも適用されない)。
 */
function buildFiscalYearOptions(
  startMonthStr: string,
  dataMonths: string[] = []
): { value: string; label: string }[] {
  const startMonth = parseInt(startMonthStr, 10) || 4;
  const mm = (n: number) => String(n).padStart(2, '0');

  const now = new Date();
  const currentFiscalStartYear = fiscalStartYearForMonth(
    `${now.getFullYear()}-${mm(now.getMonth() + 1)}`,
    startMonth
  )!;

  const dataFiscalStartYears = dataMonths
    .map((m) => fiscalStartYearForMonth(m, startMonth))
    .filter((y): y is number => y !== null);

  const earliestYear = Math.min(MIN_FISCAL_YEAR_FLOOR, ...dataFiscalStartYears);
  const latestYear = Math.max(currentFiscalStartYear, ...dataFiscalStartYears);

  const years: number[] = [];
  for (let year = latestYear; year >= earliestYear; year--) years.push(year);

  return years.map((year) => {
    const endMonth = startMonth === 1 ? 12 : startMonth - 1;
    const endYear = startMonth === 1 ? year : year + 1;
    const value = `${year}-${mm(startMonth)}`;
    const label =
      startMonth === 4
        ? `${year}年度 (${year}/04〜${endYear}/03)`
        : `${endYear}年${endMonth}月期 (${year}/${mm(startMonth)}〜${endYear}/${mm(endMonth)})`;
    return { value, label };
  });
}

/**
 * 認証ゲート: 未ログイン時はログイン画面、profiles未設定時はエラー画面を表示し、
 * ログイン済み・権限確定後のみ本体(AppShell)を描画する。
 */
export default function App() {
  const { session, profile, loading, signOut } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 text-slate-500 text-sm">
        <Loader2 className="w-5 h-5 mr-2 animate-spin" />
        読み込み中...
      </div>
    );
  }

  if (!session) {
    return <LoginPage />;
  }

  // ★2026-10-09変更: profile===nullの場合、以前は一律で「アカウント設定が未完了です」エラー画面
  // (管理者への問い合わせ待ち)だったが、本人申請フローの新設により、申請状況(無し/承認待ち/却下)に
  // 応じた画面(AccessStatusScreen)に差し替えた。
  if (!profile) {
    return <AccessStatusScreen />;
  }

  return <AppShell profile={profile} onSignOut={signOut} />;
}

interface AppShellProps {
  profile: Profile;
  onSignOut: () => void;
}

/**
 * ★2026-10-09追加(はまさんの指摘「決算期集計キャッシュの更新タイミング」への対応):
 * 任意の1社(companyId)について、現在Supabaseに保存されている内容(companyMonths)から
 * FiscalYearSummaryを計算する。selectedCompanyId用の既存のuseMemo群(calculatedResults等)と
 * 全く同じ計算パイプライン(flattenCompanyMonths→calculateGrossProfit→
 * buildEffectiveTransportExTaxRows→calculateFiscalYearSummary)を、Reactのhookを使わない
 * 純粋関数として切り出したもの。保存が確定した直後に、保存した会社自身の決算期集計キャッシュを
 * 同期的に更新するために使う(フック経由のuseMemoの値を待たず、「今まさにSupabaseへ書き込んだ
 * companyMonths」から直接計算するため、保存内容とキャッシュ内容が常に一致する)。
 */
function buildFiscalSummaryForCompany(
  companyId: CompanyId,
  companyMonths: CompanyMonthlyData,
  fiscalYear: string,
  taxRate: number
) {
  const flat = flattenCompanyMonths(companyMonths);
  // ★2026-12-07: 大阪の交通費2の枠を「その他の非課税の支給」に読み替える(画面の計算と同じ。utils/payrollDisplay.ts)
  const payrollRows = toDisplayPayrollRows(companyId, flat.payrollRows);
  const results = calculateGrossProfit(
    payrollRows,
    flat.billingRows,
    flat.invoiceRows,
    flat.retirementRows,
    taxRate,
    flat.leaveCompensationRows,
    flat.leaveAllowanceRows,
    flat.nextMonthAdjustmentRows,
    flat.personInChargeRows,
    flat.referralFeeRows,
    TRANSPORT_EX_TAX_DEFINITIONS[companyId].transportExTaxSource,
    WORKERS_COMP_RATES_IN_SOCIAL_INSURANCE[companyId],
    companyId
  );
  const effectiveTransportExTaxRows = buildEffectiveTransportExTaxRows(companyMonths, results);
  return {
    summary: calculateFiscalYearSummary(results, payrollRows, fiscalYear, 12, effectiveTransportExTaxRows),
    manualTransportExTaxMonths: effectiveTransportExTaxRows.filter((r) => r.source === 'manual').map((r) => r.targetMonth),
  };
}

function AppShell({ profile, onSignOut }: AppShellProps) {
  // ★2026-10-09変更(4ロール化): super_admin・branch_adminは全拠点閲覧可(編集は別軸)。
  // general・accountingは自分のcompany_idの会社のみ閲覧可。
  const canViewAllCompanies = profile.role === 'super_admin' || profile.role === 'branch_admin';
  const visibleCompanies = useMemo(
    () => (canViewAllCompanies ? COMPANIES : COMPANIES.filter((c) => c.id === profile.companyId)),
    [canViewAllCompanies, profile.companyId]
  );

  // Vite環境変数からの読み込み (Vite環境ルール厳守)。会社名・決算開始月は会社ごとに切り替える値のため、
  // 環境変数ではなくsrc/config/companiesの設定テーブルから取得する (アプリ全体共通の値のみ環境変数を使う)。
  const defaultTaxRate = Number(import.meta.env.VITE_DEFAULT_TAX_RATE || '0.1');
  const defaultLowMarginThreshold = Number(
    import.meta.env.VITE_LOW_MARGIN_THRESHOLD || '10'
  );

  // 選択中の会社 (super_admin・branch_adminは3社を切り替え、general・accountingは自社に固定)
  const [selectedCompanyId, setSelectedCompanyId] = useState<CompanyId>(
    canViewAllCompanies ? DEFAULT_COMPANY_ID : (profile.companyId as CompanyId) || DEFAULT_COMPANY_ID
  );
  const selectedCompany = useMemo(() => getCompanyConfig(selectedCompanyId), [selectedCompanyId]);

  // ★2026-10-09追加: 編集可否は「全社編集可(super_admin)」か「自社かつaccounting」かで決まり、
  // 選択中の会社によって変わる(従来のcanEditは会社に関わらず一定の1個のbooleanだったため、
  // 4ロール化に伴いselectedCompanyIdに依存する値に変更した)。CSV入出力も同じ条件で許可する
  // (この2ロールともCSV入出力可、他の2ロールともCSV入出力不可で一致するため、別フラグにしていない)。
  const canEditCurrentCompany =
    profile.role === 'super_admin' ||
    (profile.role === 'accounting' && selectedCompanyId === profile.companyId);

  // ステート
  // 会社ID → 対象月(YYYY-MM) → {payrollRows, billingRows, invoiceRows, retirementRows} の
  // 2段階キー構造。毎月新しいCSVを追加アップロードしながら決算期を通して使い続けられるよう、
  // 月ごとのデータを蓄積する。★2026-08-26: メインの保存先はSupabase(monthly_dataテーブル)。
  // IndexedDBはオフライン閲覧用のローカルキャッシュとして残す(src/utils/persistence.ts参照)。
  const [monthlyData, setMonthlyData] = useState<AppMonthlyData>(initialAppMonthlyData);
  // Supabase(または、失敗時はIndexedDBキャッシュ)からの初回読込が完了したかどうか。
  // 完了前は自動保存を走らせない(復元前の空の初期値で保存済みデータを上書きしてしまうのを防ぐ)。
  const [isDataLoaded, setIsDataLoaded] = useState(false);
  // Supabaseへの接続に失敗し、IndexedDBキャッシュ(閲覧専用)にフォールバックしたかどうか
  const [isOffline, setIsOffline] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  // CSVアップロードの「取り消し」機能用。アップロード直前(1操作分のみ)の会社の月別データを保持する。
  // 会社を切り替えると別会社のスナップショットは無効化する(canUndoの判定でcompanyId一致を必須にする)。
  const [undoSnapshot, setUndoSnapshot] = useState<{
    companyId: CompanyId;
    companyMonths: CompanyMonthlyData;
    label: string;
  } | null>(null);

  const selectedCompanyMonths = monthlyData[selectedCompanyId];

  // ★2026-09-17追加(はまさんの指摘): 決算期セレクタの選択肢を、実際にmonthlyDataに存在する
  // 対象年月の範囲まで遡って生成できるよう、選択中の会社の月バケツのキー(既存の対象月一覧)を
  // そのままbuildFiscalYearOptionsに渡す(UNKNOWN_MONTH_KEY等の不正な形式はフィルタ側で無視される)。
  const companyDataMonths = useMemo(() => Object.keys(selectedCompanyMonths), [selectedCompanyMonths]);
  const fiscalYearOptions = useMemo(
    () => buildFiscalYearOptions(selectedCompany.fiscalStartMonth, companyDataMonths),
    [selectedCompany.fiscalStartMonth, companyDataMonths]
  );

  // 選択中の会社の全月のデータを1つのフラットな束にまとめる(粗利計算エンジンへの入力用)。
  // calculator.tsの結合ロジックはtargetMonthをキーの一部にしているため、複数月分を
  // まとめて渡しても月をまたいで誤結合することはない(20日締重複統合・複数契約検知も月単位で判定)。
  const flattened = useMemo(() => flattenCompanyMonths(selectedCompanyMonths), [selectedCompanyMonths]);
  const {
    payrollRows,
    billingRows,
    invoiceRows,
    retirementRows,
    leaveCompensationRows,
    leaveAllowanceRows,
    nextMonthAdjustmentRows,
    paidLeaveOverrideRows,
    personInChargeRows,
    referralFeeRows,
    transportExTaxOverrideRows,
  } = flattened;
  // ★2026-12-07: 計算・表示に使う給与データ(大阪の交通費2の枠を「その他の非課税の支給」に読み替える。utils/payrollDisplay.ts)。
  // 保存・CSV取込みの確認画面には読み替える前のpayrollRowsを使う。
  const displayPayrollRows = useMemo(() => toDisplayPayrollRows(selectedCompanyId, payrollRows), [selectedCompanyId, payrollRows]);

  const [taxRate, setTaxRate] = useState<number>(defaultTaxRate);
  const [fiscalYear, setFiscalYear] = useState<string>(fiscalYearOptions[0].value);
  const [activeTab, setActiveTab] = useState<
    'monthly' | 'staffPayroll' | 'retirement' | 'referralFee' | 'fiscal' | 'audit' | 'dataManagement'
  >('monthly');
  // 月次粗利明細一覧の「年間(決算期)」表示切替用: 選択中の決算期に属する12ヶ月分の対象年月一覧とラベル
  const fiscalYearMonths = useMemo(() => getFiscalYearMonths(fiscalYear, 12), [fiscalYear]);
  const fiscalYearLabel = useMemo(
    () => fiscalYearOptions.find((opt) => opt.value === fiscalYear)?.label ?? fiscalYear,
    [fiscalYearOptions, fiscalYear]
  );

  // ★2026-08-27追加(22-11章修正5): 選択中の対象年月("YYYY-MM")。
  // 「月次粗利明細一覧」「スタッフ給与明細」の2タブで状態を共有する(タブを切り替えても
  // 選択が保持されるように、App.tsx側で一元管理する)。
  //
  // ★2026-09-20修正(はまさんの指摘「対象年月プルダウンから『全月』選択肢を削除してほしい。
  // 全期間まとめて見る機能は決算期(年間)集計画面の方にあるので不要」): 「全月(ALL)」という
  // 特殊値そのものを廃止し、常に選択中の決算期に含まれる具体的な1ヶ月を指すようにした。
  // 以前は(1)初回のみ直近の対象月を自動選択するeffectと、(2)決算期切替で範囲外になったら
  // 「全月」に戻すeffectの2つに分かれていたが、「全月」という着地点が無くなったため1つに
  // 統合した。決算期(fiscalYearMonths)が変わる、または選択中の月が新しい決算期の範囲外に
  // なった場合は、その決算期の中でデータが存在する最新の月(無ければ決算期の最終月)を
  // 自動選択する。
  const [selectedTargetMonth, setSelectedTargetMonth] = useState<string>('');
  useEffect(() => {
    const monthsWithData = Array.from(
      new Set([...billingRows.map((b) => b.targetMonth), ...payrollRows.map((p) => p.targetMonth)])
    ).filter(Boolean);
    const scopedMonthsWithData = monthsWithData.filter((m) => fiscalYearMonths.includes(m)).sort();
    const fallback =
      scopedMonthsWithData.length > 0
        ? scopedMonthsWithData[scopedMonthsWithData.length - 1]
        : fiscalYearMonths[fiscalYearMonths.length - 1] || '';
    setSelectedTargetMonth((prev) => (fiscalYearMonths.includes(prev) ? prev : fallback));
  }, [fiscalYearMonths, billingRows, payrollRows]);

  // モーダル表示フラグ
  const [isMCodeGuideOpen, setIsMCodeGuideOpen] = useState(false);
  // ★2026-10-09追加: 登録申請の承認待ち一覧(super_admin・branch_adminのみ)
  const [isApprovalInboxOpen, setIsApprovalInboxOpen] = useState(false);
  const [pendingApprovalCount, setPendingApprovalCount] = useState(0);
  const canApproveRegistrations = profile.role === 'super_admin' || profile.role === 'branch_admin';
  const refreshPendingApprovalCount = useCallback(() => {
    if (!canApproveRegistrations) return;
    supabase
      .from('registration_requests')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending')
      .then(({ count }) => setPendingApprovalCount(count ?? 0));
  }, [canApproveRegistrations]);
  useEffect(() => {
    refreshPendingApprovalCount();
  }, [refreshPendingApprovalCount]);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);

  // 選択中の会社の決算期開始月が変わった(=会社を切り替えた)ら、決算期セレクタの値が
  // 新しい選択肢に存在しない場合のみ既定値(先頭の選択肢)にリセットする。
  useEffect(() => {
    if (!fiscalYearOptions.some((opt) => opt.value === fiscalYear)) {
      setFiscalYear(fiscalYearOptions[0].value);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fiscalYearOptions]);

  // ★2026-11-13 全面的に作り直し(保存まわりの問題 H1・H2): 保存は src/utils/saveSync.ts の SaveManager に任せる。
  // - 変わった月だけを、読み込んだときの updated_at と同じときだけ書く(他で更新されていたら衝突として止める)。
  // - 自動保存では削除しない。削除は、削除ボタン・ファイル読込・取り消しの操作で消した月(markDeleted)だけ。
  // - 保存は会社ごとに1つずつ順番に。失敗したら未保存のまま5秒・30秒・2分と間隔を延ばして再試行する。
  // 以前は replaceCompanyMonthlyData が変更のあった会社の全月を上書きし、画面に無い月を削除していた
  // (古いタブの保存でDB補正が巻き戻る・増えた月が消える)。保存に失敗しても「保存済み」扱いで再試行されなかった。
  const [, setSaveStateVersion] = useState(0);
  const latestFiscalRef = useRef({ fiscalYear, taxRate });
  latestFiscalRef.current = { fiscalYear, taxRate };
  const saveManagerRef = useRef<SaveManager | null>(null);
  if (!saveManagerRef.current) {
    saveManagerRef.current = new SaveManager({
      client: supabase,
      onChange: () => setSaveStateVersion((v) => v + 1),
      // ★2026-10-09(はまさんの指摘「決算期集計キャッシュは保存操作と同じタイミングで同期的に更新する」):
      // 保存が成功した直後に、保存した内容そのものから計算してキャッシュに書く(保存が失敗・衝突したときは書かない)。
      onSaved: async (companyId, companyMonths) => {
        const { fiscalYear: fy, taxRate: rate } = latestFiscalRef.current;
        const { summary: companyFiscalSummary } = buildFiscalSummaryForCompany(companyId, companyMonths, fy, rate);
        const fiscalYearInt = parseInt(fy.split('-')[0], 10);
        if (!Number.isFinite(fiscalYearInt)) return;
        // ★2026-10-09(個人情報の越境への対応): 他拠点に出る可能性のあるstaffPaidLeaveBalances(スタッフ氏名入り)は除く
        const { staffPaidLeaveBalances: _omit, ...cacheSafeSummary } = companyFiscalSummary;
        const { error: cacheError } = await supabase
          .from('fiscal_year_summary_cache')
          .upsert({ company_id: companyId, fiscal_year: fiscalYearInt, summary: cacheSafeSummary as unknown as object });
        if (cacheError) console.warn('決算期集計キャッシュの更新に失敗しました:', cacheError.message);
      },
    });
  }
  const saveManager = saveManagerRef.current;
  // 画面に出す保存の状態(衝突している会社・保存に失敗して未保存の会社)
  const saveConflicts = COMPANIES.flatMap((company) => {
    const state = saveManager.getState(company.id);
    return state?.status === 'conflict' ? [{ company, state }] : [];
  });
  const unsavedCompanies = COMPANIES.flatMap((company) => {
    const state = saveManager.getState(company.id);
    return state?.status === 'error' ? [{ company, state }] : [];
  });
  // データを編集できるか: 権限があり、読込に失敗しておらず(オフラインでない)、選択中の会社が衝突していないとき。
  // ★2026-11-13: 以前は読込に失敗しても紹介手数料などの入力欄・月の削除が使え、その内容は保存されずに次の読込で消えていた
  const canEditData =
    canEditCurrentCompany && !isOffline && saveManager.getState(selectedCompanyId)?.status !== 'conflict';
  // 最後に保存を頼んだときの会社ごとの内容(変わった会社だけ頼むため)
  const lastRequestedRef = useRef<AppMonthlyData>(monthlyData);
  // 会社ごとの編集可否(super_adminは全社、accountingは自社のみ)。保存もこの会社だけ行う
  const canEditCompany = (id: CompanyId) =>
    profile.role === 'super_admin' || (profile.role === 'accounting' && id === profile.companyId);

  // 起動時: Supabaseから自分が閲覧可能な会社(adminは全社/viewerは自社)のデータを読み込む。
  // 失敗時(オフライン等)はIndexedDBキャッシュにフォールバックする(その会社は保存の対象にしない)。
  useEffect(() => {
    let cancelled = false;
    const allowedCompanyIds = visibleCompanies.map((c) => c.id);

    (async () => {
      // ★2026-09-30変更(本番障害対応): 会社ごとに独立したクエリにし、失敗した会社だけをローカルキャッシュに
      // フォールバックする(1社の不調が他社の表示を巻き込まないように)。
      const settled = await Promise.allSettled(allowedCompanyIds.map((id) => fetchCompanyMonths(supabase, id)));
      if (cancelled) return;

      const remote = initialAppMonthlyData();
      const failedCompanyIds: CompanyId[] = [];
      let firstError: unknown = null;
      settled.forEach((result, i) => {
        const id = allowedCompanyIds[i];
        if (result.status === 'fulfilled') {
          remote[id] = result.value.months;
          saveManager.reset(id, result.value.months, result.value.versions);
        } else {
          failedCompanyIds.push(id);
          firstError = firstError ?? result.reason;
          console.warn(`Supabaseからの読込に失敗しました(${id})。ローカルキャッシュを表示します:`, result.reason);
        }
      });

      if (failedCompanyIds.length > 0) {
        const cached = await loadAppState();
        failedCompanyIds.forEach((id) => {
          remote[id] = cached?.monthlyData[id] || {};
        });
        const failedNames = failedCompanyIds
          .map((id) => COMPANIES.find((c) => c.id === id)?.name || id)
          .join('、');
        setIsOffline(true);
        setSyncError(
          `${failedNames}: ${firstError instanceof Error ? firstError.message : String(firstError)}`
        );
      } else {
        setIsOffline(false);
        setSyncError(null);
      }

      setMonthlyData(remote);
      lastRequestedRef.current = remote;
      // ★2026-09-19削除: 以前はデータが1件も無い場合に四国人材へサンプルデータを自動投入していた(撤去済み)。
      // ローカルキャッシュも最新化しておく(次回オフライン時のフォールバック用。失敗した会社は
      // 直前のキャッシュ内容のまま=悪化させない)
      await saveAppState({ monthlyData: remote, selectedCompanyId });
      if (!cancelled) setIsDataLoaded(true);
    })();

    return () => {
      cancelled = true;
    };
    // profile(会社の閲覧範囲)は起動時に確定しており変化しないため、初回のみ実行する
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 自動保存: monthlyDataが変わるたび、変わった会社(編集できる会社だけ)の保存をSaveManagerに頼む。
  // 読込に失敗した会社がある間(isOffline)は保存しない(編集もできないようにしている)。
  // 併せてIndexedDBキャッシュ(オフライン閲覧用)も常に最新化する。
  useEffect(() => {
    if (!isDataLoaded) return;
    if (!isOffline) {
      const prev = lastRequestedRef.current;
      COMPANIES.forEach((c) => {
        if (monthlyData[c.id] !== prev[c.id] && canEditCompany(c.id)) {
          saveManager.requestSave(c.id, monthlyData[c.id]);
        }
      });
      lastRequestedRef.current = monthlyData;
    }
    const timer = setTimeout(() => saveAppState({ monthlyData, selectedCompanyId }), 500);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [monthlyData, selectedCompanyId, isDataLoaded, isOffline]);

  // 未保存の変更があるまま、タブを閉じる・再読み込みしようとしたら警告する
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!saveManager.hasUnsaved()) return;
      e.preventDefault();
      e.returnValue = '';
    };
    // ネットにつながったら、失敗していた保存をすぐに再試行する
    const onOnline = () => saveManager.retryNow();
    window.addEventListener('beforeunload', onBeforeUnload);
    window.addEventListener('online', onOnline);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      window.removeEventListener('online', onOnline);
    };
  }, [saveManager]);

  // 衝突したとき: その会社だけ、DBの最新の内容を読み込み直す(画面のその会社の変更は捨てる)
  const reloadCompanyFromServer = async (companyId: CompanyId) => {
    try {
      const { months, versions } = await fetchCompanyMonths(supabase, companyId);
      saveManager.reset(companyId, months, versions);
      lastRequestedRef.current = { ...lastRequestedRef.current, [companyId]: months };
      setMonthlyData((prev) => ({ ...prev, [companyId]: months }));
      setUndoSnapshot((snap) => (snap && snap.companyId === companyId ? null : snap));
    } catch (e) {
      window.alert(`最新の内容の読み込みに失敗しました: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  // 衝突したとき: 画面の内容(全社・全月)をファイルに保存してから、その会社を読み込み直す
  const saveToFileThenReload = async (companyId: CompanyId) => {
    downloadBackupFile(monthlyData);
    await reloadCompanyFromServer(companyId);
  };

  // ★2026-10-09追加(はまさんの依頼): CSV/Excel取込みの履歴(誰が・いつ・どの拠点・どの期間・
  // 何件)をcsv_operation_logへ記録する。handlePayrollLoaded/handleBillingLoaded/
  // handleInvoiceLoadedは、通常のCSVアップロード(CsvUploader)・過去実績Excel取込み
  // (PastExcelImportPanel)の両方が最終的に通る共通の1箇所なので、ここに仕込めば両方をまとめて
  // カバーできる。失敗しても取込み自体は継続する(コンソールログのみ)。
  const logCsvImport = (detail: string, rows: { targetMonth: string }[]) => {
    if (rows.length === 0) return;
    const months = rows.map((r) => r.targetMonth).sort();
    void supabase
      .from('csv_operation_log')
      .insert({
        action: 'import',
        company_id: selectedCompanyId,
        target_month_start: months[0],
        target_month_end: months[months.length - 1],
        detail: `${detail} / ${rows.length}件`,
      })
      .then(({ error }) => {
        if (error) console.warn('CSV取込み履歴の記録に失敗しました:', error.message);
      });
  };

  // 選択中の会社・該当する対象月のバケツだけを更新するアップロードハンドラ群。
  // 同一月への再アップロードは、その月のそのカテゴリだけをクリーンに置き換える
  // (他の月・他のカテゴリ・他社のデータには一切触れない)。
  // ★2026-08-26: 誤って別のCSVをアップロードした場合に備え、適用前の状態を1操作分だけ
  // undoSnapshotに保持しておく(CsvUploaderの「直前のアップロードを取り消す」ボタン用)。
  const handlePayrollLoaded = (rows: PayrollRow[]) => {
    logCsvImport('給与データ', rows);
    setUndoSnapshot({ companyId: selectedCompanyId, companyMonths: selectedCompanyMonths, label: `給与データCSV読込 (${selectedCompany.name})` });
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: mergeGroupedRowsIntoCompanyMonths(
        prev[selectedCompanyId],
        'payrollRows',
        groupByTargetMonth(rows)
      ),
    }));
  };
  const handleBillingLoaded = (rows: BillingRow[]) => {
    logCsvImport('請求データ', rows);
    setUndoSnapshot({ companyId: selectedCompanyId, companyMonths: selectedCompanyMonths, label: `請求データCSV読込 (${selectedCompany.name})` });
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: mergeGroupedRowsIntoCompanyMonths(
        prev[selectedCompanyId],
        'billingRows',
        groupByTargetMonth(rows)
      ),
    }));
  };
  // 請求書印刷CSVも、請求支払一覧CSVと同じくファイル名から対象月を取得し(11-2章)、
  // 他の3カテゴリと同じ月バケツ方式で保持する。
  const handleInvoiceLoaded = (rows: InvoicePrintRow[]) => {
    logCsvImport('請求書印刷データ', rows);
    setUndoSnapshot({ companyId: selectedCompanyId, companyMonths: selectedCompanyMonths, label: `請求書印刷CSV読込 (${selectedCompany.name})` });
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: mergeGroupedRowsIntoCompanyMonths(
        prev[selectedCompanyId],
        'invoiceRows',
        groupByTargetMonth(rows)
      ),
    }));
  };
  // ★2026-11-26追加(取込み前の確認画面): CsvUploaderの確認画面で「取り込む」を押したときに、①②③をまとめて反映する。
  // 取り消しは1回分(①②③まとめて)。PastExcelImportPanelは今までどおり上の3つのハンドラを使う。
  const handleCsvBatchImport = (rows: CsvBatchImport, label: string) => {
    if (rows.payrollRows) logCsvImport('給与データ', rows.payrollRows);
    if (rows.billingRows) logCsvImport('請求データ', rows.billingRows);
    if (rows.invoiceRows) logCsvImport('請求書印刷データ', rows.invoiceRows);
    setUndoSnapshot({ companyId: selectedCompanyId, companyMonths: selectedCompanyMonths, label });
    setMonthlyData((prev) => {
      let months = prev[selectedCompanyId];
      if (rows.payrollRows) months = mergeGroupedRowsIntoCompanyMonths(months, 'payrollRows', groupByTargetMonth(rows.payrollRows));
      // ★2026-12-10: 確認画面から取り込んだ請求行に印を付ける(社保差異アラートの式を、Excelで取り込んだ月と分けるため。types.ts BillingRow.importSource)
      if (rows.billingRows) {
        const marked = rows.billingRows.map((b) => ({ ...b, importSource: 'csv' as const }));
        months = mergeGroupedRowsIntoCompanyMonths(months, 'billingRows', groupByTargetMonth(marked));
      }
      if (rows.invoiceRows) months = mergeGroupedRowsIntoCompanyMonths(months, 'invoiceRows', groupByTargetMonth(rows.invoiceRows));
      // ★2026-12-10: ②の紹介手数料の行から登録する紹介手数料(四国)。その月にCSVで登録したものだけを置き換え、手入力のものは残す
      // (同じ月を取り込み直しても二重にならない。types.ts ReferralFeeRow.importSource)
      if (rows.referralFeeRows && rows.targetMonth) {
        const month = rows.targetMonth;
        const kept = (months[month]?.referralFeeRows || []).filter((r) => r.importSource !== 'csv');
        months = mergeGroupedRowsIntoCompanyMonths(months, 'referralFeeRows', new Map([[month, [...kept, ...rows.referralFeeRows]]]));
      }
      return { ...prev, [selectedCompanyId]: months };
    });
  };
  const getSelectedCompanyMonthState = useCallback(
    (month: string) => selectedCompanyMonths[month],
    [selectedCompanyMonths]
  );
  const handleUndoLastCsvUpload = () => {
    if (!undoSnapshot || undoSnapshot.companyId !== selectedCompanyId) return;
    const { companyId, companyMonths } = undoSnapshot;
    // ★2026-11-13: 取込みで増えた月は、取り消しの操作として削除する(自動保存では削除しないため、ここで記録する)
    saveManager.markDeleted(
      companyId,
      Object.keys(monthlyData[companyId] || {}).filter((m) => !(m in companyMonths))
    );
    setMonthlyData((prev) => ({ ...prev, [companyId]: companyMonths }));
    setUndoSnapshot(null);
  };

  // 15章: 手入力調整項目(休業分補償・休業手当・次月調整)の追加/削除ハンドラ群。
  // CSVカテゴリと違い、対象月のバケツ内の他の手入力行を保持したまま1件ずつ追加/削除する。
  const handleAddManualEntry = <K extends ManualEntryCategory>(
    category: K,
    row: MonthlyDataState[K][number]
  ) => {
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: addManualEntryRow(prev[selectedCompanyId], category, row.targetMonth, row),
    }));
  };
  const handleRemoveManualEntry = (category: ManualEntryCategory, month: string, rowId: string) => {
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: removeManualEntryRow(prev[selectedCompanyId], category, month, rowId),
    }));
  };

  const handleAddLeaveCompensation = (row: LeaveCompensationRow) =>
    handleAddManualEntry('leaveCompensationRows', row);
  const handleRemoveLeaveCompensation = (row: LeaveCompensationRow) =>
    handleRemoveManualEntry('leaveCompensationRows', row.targetMonth, row.id);
  const handleAddLeaveAllowance = (row: LeaveAllowanceRow) =>
    handleAddManualEntry('leaveAllowanceRows', row);
  const handleRemoveLeaveAllowance = (row: LeaveAllowanceRow) =>
    handleRemoveManualEntry('leaveAllowanceRows', row.targetMonth, row.id);
  const handleAddNextMonthAdjustment = (row: NextMonthAdjustmentRow) =>
    handleAddManualEntry('nextMonthAdjustmentRows', row);
  const handleRemoveNextMonthAdjustment = (row: NextMonthAdjustmentRow) =>
    handleRemoveManualEntry('nextMonthAdjustmentRows', row.targetMonth, row.id);
  // ★2026-09-02追加(スタッフ給与明細バグ報告): 有給(手入力)の追加/削除ハンドラ
  const handleAddPaidLeaveOverride = (row: PaidLeaveOverrideRow) =>
    handleAddManualEntry('paidLeaveOverrideRows', row);
  const handleRemovePaidLeaveOverride = (row: PaidLeaveOverrideRow) =>
    handleRemoveManualEntry('paidLeaveOverrideRows', row.targetMonth, row.id);
  // 退職金配賦(★2026-08-26: CSV取込から手入力方式に変更。休業分補償等と同じく1件ずつ追加/削除する)
  const handleAddRetirement = (row: RetirementRow) => handleAddManualEntry('retirementRows', row);
  const handleRemoveRetirement = (row: RetirementRow) =>
    handleRemoveManualEntry('retirementRows', row.targetMonth, row.id);
  // ★2026-09-19追加(はまさんの指摘): 紹介手数料(手入力)。retirementRowsと全く同じ扱い。
  const handleAddReferralFee = (row: ReferralFeeRow) => handleAddManualEntry('referralFeeRows', row);
  const handleRemoveReferralFee = (row: ReferralFeeRow) =>
    handleRemoveManualEntry('referralFeeRows', row.targetMonth, row.id);
  // ★2026-09-11追加(23章タスクB「担当者」列復活): 担当者(手入力)。他の手入力カテゴリと異なり、
  // クライアント×対象月の組み合わせは常に1件だけを保つため、追加専用のupsertPersonInChargeRowを使う
  // (削除は他のカテゴリと同じくremoveManualEntryRowを流用できる)。
  const handleUpsertPersonInCharge = (row: PersonInChargeRow) => {
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: upsertPersonInChargeRow(prev[selectedCompanyId], row.targetMonth, row),
    }));
  };
  const handleRemovePersonInCharge = (row: PersonInChargeRow) =>
    handleRemoveManualEntry('personInChargeRows', row.targetMonth, row.id);
  // ★2026-09-25追加(はまさんの確認済み定義。2026-09-28に大阪専用から3社共通化): 交通費(税抜)の月次手入力上書き値。
  // personInChargeRowsと全く同じ扱い(対象月ごとに1件のみ、upsert専用関数+共通の削除関数)。
  const handleUpsertTransportExTaxOverride = (row: TransportExTaxOverrideRow) => {
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: upsertTransportExTaxOverrideRow(prev[selectedCompanyId], row.targetMonth, row),
    }));
  };
  const handleRemoveTransportExTaxOverride = (row: TransportExTaxOverrideRow) =>
    handleRemoveManualEntry('transportExTaxOverrideRows', row.targetMonth, row.id);

  // ★2026-09-16削除(はまさんの指摘): 「データをクリア」ボタン(UIからの全月一括削除)は、
  // 今後は誤操作防止のためUIから撤去し、一括削除が必要な場合はローカルのClaude Codeが
  // バックアップ→確認→削除の手順でスクリプト実行する運用に一本化する方針となった。
  // 元のhandleClearAll関数・CsvUploaderのonClearAllボタンはこの対応で削除済み。
  // データモデル側のclearCompanyMonths(utils/monthlyData.ts)自体は残しているが、
  // 現在どこからも呼び出していない。

  // ★2026-09-27追加(はまさんのご要望「1ヶ月単位の削除機能」): 取込みミスがあった際に管理者
  // 自身がその都度対応できるよう、データ管理画面(MonthlyDataPanel)から1ヶ月分だけを削除できる
  // 機能を追加した。上記の「データをクリア」(全月一括)とは異なり、こちらはUIからの削除を
  // 前提とした機能のため、型-to-confirm・自動バックアップ等の安全策をDeleteMonthModal側に
  // 実装した上で復活させている(方針の後退ではなく、安全策付きの限定的な復活)。
  // 削除自体はローカルのmonthlyData状態から該当月のキーを取り除き、削除の操作としてSaveManagerに記録する。
  // 実際のSupabase上の削除は、SaveManager(saveSync.ts)が保存のときに行う。
  const handleDeleteMonth = (month: string) => {
    // ★2026-11-13: 自動保存では削除しないため、削除の操作として記録する(他で更新されていたら削除せず衝突として知らせる)
    saveManager.markDeleted(selectedCompanyId, [month]);
    setMonthlyData((prev) => ({
      ...prev,
      [selectedCompanyId]: deleteCompanyMonth(prev[selectedCompanyId], month),
    }));
  };

  // プロジェクトデータ(閲覧可能な会社・全月)をJSONファイルに保存/読込する
  // (PCの乗り換え・ブラウザ変更時に、このファイルを新環境へ持ち込んで読み込む運用を想定)
  const handleSaveToFile = () => {
    downloadBackupFile(monthlyData);
  };

  const handleLoadFromFile = (file: File) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const text = (e.target?.result as string) || '';
        const restored = parseBackupFile(text);
        if (
          !window.confirm(
            '現在のすべてのデータ(閲覧可能な会社・全月)を、選択したファイルの内容で上書きします。よろしいですか？'
          )
        ) {
          return;
        }
        // ★2026-11-13: ファイルに無い月は、ファイル読込(全部上書き)の操作として削除する(自動保存では削除しないため)。
        // 読み込んだ後に他で更新された月があれば、上書き・削除せずに衝突として知らせる
        visibleCompanies.forEach((c) => {
          const fileMonths = restored[c.id] || {};
          saveManager.markDeleted(
            c.id,
            Object.keys(monthlyData[c.id] || {}).filter((m) => !(m in fileMonths))
          );
        });
        setMonthlyData((prev) => {
          const merged = { ...prev };
          visibleCompanies.forEach((c) => {
            merged[c.id] = restored[c.id] || {};
          });
          return merged;
        });
      } catch (err) {
        window.alert(`読み込みに失敗しました: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    reader.readAsText(file, 'utf-8');
  };

  // 仕様書 v1.1 に基づく自動計算エンジン実行 (選択中の会社の全月のデータを対象)
  const calculatedResults = useMemo(() => {
    return calculateGrossProfit(
      displayPayrollRows,
      billingRows,
      invoiceRows,
      retirementRows,
      taxRate,
      leaveCompensationRows,
      leaveAllowanceRows,
      nextMonthAdjustmentRows,
      personInChargeRows,
      referralFeeRows,
      TRANSPORT_EX_TAX_DEFINITIONS[selectedCompanyId].transportExTaxSource,
      WORKERS_COMP_RATES_IN_SOCIAL_INSURANCE[selectedCompanyId],
      selectedCompanyId
    );
  }, [
    displayPayrollRows,
    billingRows,
    invoiceRows,
    retirementRows,
    taxRate,
    leaveCompensationRows,
    leaveAllowanceRows,
    nextMonthAdjustmentRows,
    personInChargeRows,
    referralFeeRows,
    selectedCompanyId,
  ]);
  // ★2026-09-29(はまさんの決定済み): 実際に表示・集計に使う交通費(税抜)の月次値。各行のtransportExTaxの合計で
  // 自動集計し、手入力(イレギュラーな月)がある月は手入力を優先する(transportExTaxDisplay.ts参照)。
  const effectiveTransportExTaxRows = useMemo(
    () => buildEffectiveTransportExTaxRows(selectedCompanyMonths, calculatedResults),
    [selectedCompanyMonths, calculatedResults]
  );

  // 決算期サマリー計算 (calculateFiscalYearSummary自身が、渡された全月のデータの中から
  // 選択中の決算期の12ヶ月分だけをtargetMonthで絞り込む。計算ロジック自体は変更していない)
  const fiscalSummary = useMemo(() => {
    return calculateFiscalYearSummary(calculatedResults, displayPayrollRows, fiscalYear, 12, effectiveTransportExTaxRows);
  }, [calculatedResults, displayPayrollRows, fiscalYear, effectiveTransportExTaxRows]);

  // ★2026-10-09追加(はまさんの依頼「決算期集計はロールに関わらず全拠点分を閲覧できるように」):
  // 生データ(billingRows/payrollRows)は一切送らず、既にクライアント側で正しく計算済みの
  // fiscalSummary(集計済みの数値のみ)をfiscal_year_summary_cacheへ書き込む。これにより、
  // 他拠点の生データにアクセスできないロール(general/accounting)でも、
  // get_fiscal_year_summary()経由でこの値を読める。
  // ★2026-10-09追記(はまさんの指摘「更新タイミングは保存操作と同じタイミングで同期的に」への対応):
  // 編集(保存)が起きた場合の確実な更新は、SaveManagerのonSaved(上)で「Supabaseへの保存が確定した
  // 直後に、保存した内容そのものから計算して」行っている(保存が失敗した場合はキャッシュも
  // 更新されない、より厳密な経路)。このeffectはそれとは別に、書き込み権限が無く保存effectを
  // 一度も通らないロール(branch_admin等の閲覧専用ユーザー)が単に閲覧しただけでもキャッシュを
  // 補える、補助的な経路(閲覧時に自分が見ている正しい値でキャッシュを「育てる」)。
  // 両方が同じ値を書くだけなので重複しても実害はない。
  useEffect(() => {
    if (!isDataLoaded || calculatedResults.length === 0) return;
    // ★2026-11-13: 画面の内容がまだ保存されていない(保存中・失敗・衝突)ときは書かない。キャッシュはDBに保存された内容だけから作る
    const saveState = saveManager.getState(selectedCompanyId);
    if (isOffline || (saveState && (saveState.status !== 'saved' || saveState.unsavedMonths > 0))) return;
    const fiscalYearInt = parseInt(fiscalYear.split('-')[0], 10);
    if (!Number.isFinite(fiscalYearInt)) return;
    const { staffPaidLeaveBalances: _omit, ...cacheSafeSummary } = fiscalSummary;
    void supabase
      .from('fiscal_year_summary_cache')
      .upsert({ company_id: selectedCompanyId, fiscal_year: fiscalYearInt, summary: cacheSafeSummary as unknown as object })
      .then(({ error }) => {
        if (error) console.warn('決算期集計キャッシュの更新に失敗しました:', error.message);
      });
  }, [isDataLoaded, isOffline, selectedCompanyId, fiscalYear, fiscalSummary, calculatedResults.length]);

  // ★2026-09-20追加(はまさんのご要望「決算期グラフに前年対比を追加」): 選択中の決算期の
  // 1年前(開始年月の年だけ-1した決算期)のサマリーを、前年対比グラフ用に同じ関数
  // (calculateFiscalYearSummary)で計算する。新しい計算ロジックは追加せず、開始年月を
  // 1年ずらして既存関数を再利用するだけ(決算期の範囲計算自体はgetFiscalYearMonths任せ)。
  // データが存在しない過去期間を渡しても、calculateFiscalYearSummaryは全月0埋めのMonthlyTrendを
  // 返す設計のため、以下は常に安全に呼び出せる。
  const previousFiscalYearStart = useMemo(() => {
    const [y, m] = fiscalYear.split('-');
    return `${parseInt(y, 10) - 1}-${m}`;
  }, [fiscalYear]);
  const previousFiscalSummary = useMemo(() => {
    return calculateFiscalYearSummary(calculatedResults, displayPayrollRows, previousFiscalYearStart, 12, effectiveTransportExTaxRows);
  }, [calculatedResults, displayPayrollRows, previousFiscalYearStart, effectiveTransportExTaxRows]);

  // ★2026-09-20追加(はまさんのご要望「スタッフ人数・粗利率のグラフを直近3決算期分の折れ線で
  // 比較できるようにしてほしい」): 前々期(2年前)のサマリーも同じ考え方(既存関数の開始年月を
  // 2年ずらすだけ)で計算する。
  const previousPreviousFiscalYearStart = useMemo(() => {
    const [y, m] = fiscalYear.split('-');
    return `${parseInt(y, 10) - 2}-${m}`;
  }, [fiscalYear]);
  const previousPreviousFiscalSummary = useMemo(() => {
    return calculateFiscalYearSummary(calculatedResults, displayPayrollRows, previousPreviousFiscalYearStart, 12, effectiveTransportExTaxRows);
  }, [calculatedResults, displayPayrollRows, previousPreviousFiscalYearStart, effectiveTransportExTaxRows]);

  // ★2026-10-09追加(はまさんの依頼「決算期集計・グラフは、自拠点と同じ詳細度で全拠点を
  // 見られるようにしてほしい」): 決算期タブだけの独立した会社選択(fiscalViewCompanyId)。
  // super_admin・branch_adminはvisibleCompaniesが既に全3社のため、ここで選んだ会社のraw dataが
  // monthlyDataに読み込み済みで、既存の計算パイプライン(buildFiscalSummaryForCompany、上の
  // selectedCompanyId用のuseMemo群と同じロジック)でその場で計算できる。general・accountingが
  // 自社以外を選んだ場合だけ、生データを持たないため、get_fiscal_year_summary()(集計済みの
  // 数値のみを返すSECURITY DEFINER関数)経由で取得する(スタッフ個人名を含むstaffPaidLeaveBalances
  // は保存・読み取りの両方で除かれているため、この経路では常に含まれない)。
  const [fiscalViewCompanyId, setFiscalViewCompanyId] = useState<CompanyId>(selectedCompanyId);
  useEffect(() => {
    setFiscalViewCompanyId(selectedCompanyId);
  }, [selectedCompanyId]);
  const isFiscalViewLocal = visibleCompanies.some((c) => c.id === fiscalViewCompanyId);
  const fiscalViewCompanyConfig = useMemo(() => getCompanyConfig(fiscalViewCompanyId), [fiscalViewCompanyId]);
  // 「2026年度」のような決算年度の年の数字はそのままに、選んだ会社自身の決算開始月に組み替える
  // (大阪=07・四国=10・松山=09で決算期間の実際の範囲が異なるため、会社を切り替えたら月も
  // 切り替える必要がある)。
  const fiscalViewYearStr = `${fiscalYear.split('-')[0]}-${fiscalViewCompanyConfig.fiscalStartMonth}`;

  const [remoteFiscalState, setRemoteFiscalState] = useState<{
    companyId: CompanyId;
    fiscalYearStr: string;
    summary: FiscalYearSummary;
    previousSummary: FiscalYearSummary;
    previousPreviousSummary: FiscalYearSummary;
  } | null>(null);
  const [remoteFiscalError, setRemoteFiscalError] = useState<string>('');

  useEffect(() => {
    if (isFiscalViewLocal) return;
    let cancelled = false;
    setRemoteFiscalError('');
    const yearInt = parseInt(fiscalViewYearStr.split('-')[0], 10);
    (async () => {
      const [cur, prev, prevPrev] = await Promise.all(
        [yearInt, yearInt - 1, yearInt - 2].map((y) =>
          supabase.rpc('get_fiscal_year_summary', { p_company_id: fiscalViewCompanyId, p_fiscal_year: y })
        )
      );
      if (cancelled) return;
      const err = cur.error || prev.error || prevPrev.error;
      if (err) {
        setRemoteFiscalError(err.message);
        return;
      }
      // ★キャッシュが無い(まだ誰もこの拠点・決算期を見ていない)場合のフォールバック。
      // fiscalSummary(選択中の別会社の値)をスプレッドで流用すると値が混ざるバグになるため、
      // calculateFiscalYearSummaryに空配列を渡して「データ無し」の正しい全項目0埋めの値を
      // 生成する(この関数は本来そのために設計されている。上のコメント「データが存在しない
      // 過去期間を渡しても…全月0埋めのMonthlyTrendを返す設計」参照)。
      const emptyFor = (y: number): FiscalYearSummary => ({
        ...calculateFiscalYearSummary([], [], `${y}-${fiscalViewCompanyConfig.fiscalStartMonth}`, 12, []),
        staffPaidLeaveBalancesRedacted: true,
      });
      const toSummary = (data: unknown, y: number): FiscalYearSummary =>
        data ? ({ ...(data as FiscalYearSummary), staffPaidLeaveBalances: [], staffPaidLeaveBalancesRedacted: true }) : emptyFor(y);
      setRemoteFiscalState({
        companyId: fiscalViewCompanyId,
        fiscalYearStr: fiscalViewYearStr,
        summary: toSummary(cur.data, yearInt),
        previousSummary: toSummary(prev.data, yearInt - 1),
        previousPreviousSummary: toSummary(prevPrev.data, yearInt - 2),
      });
    })();
    return () => {
      cancelled = true;
    };
  }, [isFiscalViewLocal, fiscalViewCompanyId, fiscalViewYearStr]);

  const localFiscalView = useMemo(() => {
    if (!isFiscalViewLocal) return null;
    if (fiscalViewCompanyId === selectedCompanyId) {
      return {
        summary: fiscalSummary,
        previousSummary: previousFiscalSummary,
        previousPreviousSummary: previousPreviousFiscalSummary,
        manualTransportExTaxMonths: effectiveTransportExTaxRows.filter((r) => r.source === 'manual').map((r) => r.targetMonth),
      };
    }
    const companyMonths = monthlyData[fiscalViewCompanyId];
    const [y] = fiscalViewYearStr.split('-');
    const yearInt = parseInt(y, 10);
    const cur = buildFiscalSummaryForCompany(fiscalViewCompanyId, companyMonths, fiscalViewYearStr, taxRate);
    const prev = buildFiscalSummaryForCompany(fiscalViewCompanyId, companyMonths, `${yearInt - 1}-${fiscalViewCompanyConfig.fiscalStartMonth}`, taxRate);
    const prevPrev = buildFiscalSummaryForCompany(fiscalViewCompanyId, companyMonths, `${yearInt - 2}-${fiscalViewCompanyConfig.fiscalStartMonth}`, taxRate);
    return {
      summary: cur.summary,
      previousSummary: prev.summary,
      previousPreviousSummary: prevPrev.summary,
      manualTransportExTaxMonths: cur.manualTransportExTaxMonths,
    };
  }, [
    isFiscalViewLocal,
    fiscalViewCompanyId,
    selectedCompanyId,
    fiscalSummary,
    previousFiscalSummary,
    previousPreviousFiscalSummary,
    effectiveTransportExTaxRows,
    monthlyData,
    fiscalViewYearStr,
    fiscalViewCompanyConfig.fiscalStartMonth,
    taxRate,
  ]);

  const fiscalViewReady = isFiscalViewLocal
    ? true
    : remoteFiscalState?.companyId === fiscalViewCompanyId && remoteFiscalState?.fiscalYearStr === fiscalViewYearStr;

  if (!isDataLoaded) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-100 text-slate-500 text-sm">
        <Loader2 className="w-5 h-5 mr-2 animate-spin" />
        読み込み中...
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-100 font-sans text-slate-900 antialiased selection:bg-indigo-500 selection:text-white">
      {/* ヘッダー */}
      <Header
        companyName={selectedCompany.name}
        companies={visibleCompanies}
        selectedCompanyId={selectedCompanyId}
        onCompanyChange={setSelectedCompanyId}
        canSwitchCompany={canViewAllCompanies}
        taxRate={taxRate}
        onTaxRateChange={setTaxRate}
        fiscalYear={fiscalYear}
        onFiscalYearChange={setFiscalYear}
        fiscalYearOptions={fiscalYearOptions}
        onOpenMCodeGuide={() => setIsMCodeGuideOpen(true)}
        alertCount={fiscalSummary.alertCount}
        totalBillingCount={calculatedResults.length}
        canEdit={canEditCurrentCompany}
        userEmail={profile.email}
        userRole={profile.role}
        onSignOut={onSignOut}
        pendingApprovalCount={canApproveRegistrations ? pendingApprovalCount : undefined}
        onOpenApprovalInbox={canApproveRegistrations ? () => setIsApprovalInboxOpen(true) : undefined}
      />

      {/* ★2026-11-13: 保存の衝突・未保存の通知(閉じられない。解決するまで画面上部に出し続ける。ヘッダーの下に固定) */}
      {(saveConflicts.length > 0 || unsavedCompanies.length > 0) && (
        <div className="sticky top-16 z-20 max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-2 space-y-2">
          {saveConflicts.map(({ company, state }) => (
            <div
              key={`conflict-${company.id}`}
              role="alert"
              className="px-3 py-2 bg-red-600 border border-red-700 rounded-lg text-xs text-white shadow-md"
            >
              <div className="flex items-start space-x-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  <strong>{company.name}</strong>
                  {state.conflictMonth ? ` ${state.conflictMonth}` : ''}は、{state.conflictReason ?? 'あなたが画面を開いた後に、他で更新されました'}
                  (他の人・別のタブ・データの補正)。あなたの変更は、まだ保存されていません。この会社の自動保存は止めています。
                  {state.unsavedMonths > 0 ? `(未保存: ${state.unsavedMonths}ヶ月分)` : ''}
                </span>
              </div>
              <div className="flex flex-wrap gap-2 mt-2 pl-6">
                <button
                  onClick={() => void reloadCompanyFromServer(company.id)}
                  className="px-3 py-1 bg-white text-red-700 font-bold rounded border border-red-200 hover:bg-red-50"
                >
                  最新の内容を読み込む(自分の変更は捨てる)
                </button>
                <button
                  onClick={() => void saveToFileThenReload(company.id)}
                  className="px-3 py-1 bg-red-800 text-white font-bold rounded border border-red-900 hover:bg-red-900"
                >
                  自分の変更をファイルに保存してから読み込む
                </button>
              </div>
            </div>
          ))}
          {unsavedCompanies.map(({ company, state }) => (
            <div
              key={`unsaved-${company.id}`}
              role="alert"
              className="flex flex-wrap items-start gap-2 px-3 py-2 bg-amber-100 border border-amber-400 rounded-lg text-xs text-amber-900 shadow-md"
            >
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span className="flex-1 min-w-[16rem]">
                <strong>未保存の変更があります({company.name} {state.unsavedMonths}ヶ月分)</strong>。
                保存に失敗したため、自動で再試行しています
                {state.nextRetryMs ? `(${Math.round(state.nextRetryMs / 1000)}秒ごと)` : ''}。このままタブを閉じると、変更が失われます。
                {state.errorMessage ? <span className="block text-[11px] text-amber-800 mt-0.5">{state.errorMessage}</span> : null}
              </span>
              <button
                onClick={() => saveManager.retryNow(company.id)}
                className="px-3 py-1 bg-amber-600 text-white font-bold rounded hover:bg-amber-700 shrink-0"
              >
                今すぐ再試行
              </button>
            </div>
          ))}
        </div>
      )}

      {/* オフライン(読込失敗)の通知バナー */}
      {isOffline && (
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-4">
          <div className="flex items-start space-x-2 px-3 py-2 bg-amber-50 border border-amber-200 rounded-lg text-xs text-amber-800">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              {`Supabaseからのデータ読込に失敗した会社があるため、該当会社のみローカルキャッシュを表示しています(閲覧のみ・最新の変更が反映されていない可能性があります)。この間は、取込み・手入力・月の削除・ファイルからの読込はできません。画面を再読み込みしてください。${syncError ? ` [${syncError}]` : ''}`}
            </span>
          </div>
        </div>
      )}

      {/* メインコンテンツ */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
        {/* ★2026-09-02移動: 過去実績Excel取り込み・CSVアップローダーは、以前はここ(全タブ共通の
            エリア)に常時表示していたが、月次粗利明細一覧・スタッフ給与明細タブで縦幅を圧迫し
            画面を有効活用できない要因になっていたため、「データ管理」タブの中に移動した
            (データの取り込み・管理という役割としても、そちらの方が自然なため)。 */}

        {/* ナビゲーションタブ */}
        <div className="flex items-center justify-between mb-6 border-b border-slate-200 pb-2">
          <div className="flex space-x-2">
            <button
              onClick={() => setActiveTab('monthly')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'monthly'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <Table className="w-4 h-4" />
              {/* ★2026-09-02: 毎月データが積み上がり件数が増え続けるため、タブラベルの総件数
                  表示は不要との判断で削除(スタッフ人数・データ管理タブ側の件数表示で足りるため) */}
              <span>月次粗利明細一覧</span>
            </button>

            <button
              onClick={() => setActiveTab('staffPayroll')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'staffPayroll'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <Wallet className="w-4 h-4" />
              <span>スタッフ給与明細</span>
            </button>

            <button
              onClick={() => setActiveTab('retirement')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'retirement'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <Briefcase className="w-4 h-4" />
              <span>退職金配賦</span>
            </button>

            <button
              onClick={() => setActiveTab('referralFee')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'referralFee'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <Handshake className="w-4 h-4" />
              <span>紹介手数料・その他調整</span>
            </button>

            <button
              onClick={() => setActiveTab('dataManagement')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'dataManagement'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <Database className="w-4 h-4" />
              <span>データ管理</span>
            </button>

            <button
              onClick={() => setActiveTab('audit')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all relative ${
                activeTab === 'audit'
                  ? 'bg-amber-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <ShieldAlert className="w-4 h-4" />
              <span>数値検証 & 監査アラート</span>
              {fiscalSummary.alertCount > 0 && (
                <span className="ml-1 px-1.5 py-0.5 rounded-full text-[10px] bg-rose-500 text-white font-mono">
                  {fiscalSummary.alertCount}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveTab('fiscal')}
              className={`flex items-center space-x-2 px-4 py-2 rounded-lg text-xs font-bold transition-all ${
                activeTab === 'fiscal'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white text-slate-600 hover:bg-slate-50 border border-slate-200'
              }`}
            >
              <BarChart2 className="w-4 h-4" />
              <span>決算期 (年間) 集計・グラフ</span>
            </button>
          </div>

          {/* ★2026-09-01修正(20-2章の既知バグ): viewer(閲覧専用)権限でもCSV/Excelダウンロードが
              できてしまっていた不具合を修正。canEditCurrentCompany(編集可否)でボタン自体を非表示にする。 */}
          {canEditCurrentCompany && (
            <button
              onClick={() => setIsExportModalOpen(true)}
              className="hidden sm:inline-flex items-center space-x-1.5 px-3 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold shadow-sm transition-colors"
            >
              <FileSpreadsheet className="w-4 h-4" />
              <span>結果出力 (CSV/Excel)</span>
            </button>
          )}
        </div>

        {/* タブ 1: 月次粗利明細一覧 */}
        {activeTab === 'monthly' && (
          <>
            {/* 担当者(手入力)パネル (★2026-09-11新設、23章タスクB「担当者」列復活) */}
            <PersonInChargePanel
              companyName={selectedCompany.name}
              companyMonths={selectedCompanyMonths}
              onUpsert={handleUpsertPersonInCharge}
              onRemove={handleRemovePersonInCharge}
              canEdit={canEditData}
            />
            <MonthlyCalculationTable
              results={calculatedResults}
              taxRate={taxRate}
              lowMarginThreshold={defaultLowMarginThreshold}
              canExportCsv={canEditCurrentCompany}
              onExportCsv={() => setIsExportModalOpen(true)}
              fiscalYearMonths={fiscalYearMonths}
              fiscalYearLabel={fiscalYearLabel}
              selectedMonth={selectedTargetMonth}
              onSelectedMonthChange={setSelectedTargetMonth}
              transportExTaxOverrides={effectiveTransportExTaxRows}
              companyId={selectedCompanyId}
            />
          </>
        )}

        {/* タブ: スタッフ給与明細 (★2026-08-27新設、22章タスク1) */}
        {activeTab === 'staffPayroll' && (
          <StaffPayrollDetail
            payrollRows={displayPayrollRows}
            selectedMonth={selectedTargetMonth}
            onSelectedMonthChange={setSelectedTargetMonth}
            fiscalYearMonths={fiscalYearMonths}
            paidLeaveOverrideRows={paidLeaveOverrideRows}
            onAddPaidLeaveOverride={handleAddPaidLeaveOverride}
            onRemovePaidLeaveOverride={handleRemovePaidLeaveOverride}
            canEdit={canEditData}
          />
        )}

        {/* タブ: 退職金配賦 (★2026-08-27改修・22-14章修正9: データ管理エリア埋め込みから独立タブへ分離) */}
        {activeTab === 'retirement' && (
          <RetirementPanel
            companyName={selectedCompany.name}
            companyMonths={selectedCompanyMonths}
            onAdd={handleAddRetirement}
            onRemove={handleRemoveRetirement}
            canEdit={canEditData}
          />
        )}

        {/* タブ: 紹介手数料・その他調整 (★2026-09-19新設。はまさんの指摘: 退職金配賦と同じ位置づけで
            手入力できる仕組みが必要とのことで、RetirementPanelと全く同じ設計・扱いで新設した。
            ★2026-09-19方針変更: 休業分補償・休業手当・次月調整(旧ManualAdjustmentsPanel、UI非表示中
            だった)を、新規タブを増やさずこのタブ配下のサブタブとして統合した) */}
        {activeTab === 'referralFee' && (
          <ReferralFeePanel
            companyName={selectedCompany.name}
            companyMonths={selectedCompanyMonths}
            onAddReferralFee={handleAddReferralFee}
            onRemoveReferralFee={handleRemoveReferralFee}
            onAddLeaveCompensation={handleAddLeaveCompensation}
            onRemoveLeaveCompensation={handleRemoveLeaveCompensation}
            onAddLeaveAllowance={handleAddLeaveAllowance}
            onRemoveLeaveAllowance={handleRemoveLeaveAllowance}
            onAddNextMonthAdjustment={handleAddNextMonthAdjustment}
            onRemoveNextMonthAdjustment={handleRemoveNextMonthAdjustment}
            // ★2026-09-25追加: 交通費(税抜)の月次手入力上書き(2026-09-28に3社共通化)。
            // 対象月ごとに1件のみのためupsert専用ハンドラを渡す(personInChargeと同じ扱い)。
            companyId={selectedCompanyId}
            onUpsertTransportExTaxOverride={handleUpsertTransportExTaxOverride}
            onRemoveTransportExTaxOverride={handleRemoveTransportExTaxOverride}
            canEdit={canEditData}
          />
        )}

        {/* タブ: データ管理 (★2026-08-27改修・22-17章修正10: メイン画面埋め込みから独立タブへ分離。
            「データ管理」(月別データ一覧・ファイル保存/読込)と「変更履歴」(自動バックアップ)を1つのタブにまとめる) */}
        {activeTab === 'dataManagement' && (
          <>
            {/* 過去実績Excel取り込み(フェーズ2、四国・松山のみ対象。閲覧専用ユーザーには表示しない)
                ★2026-09-02: 全タブ共通エリアから、このデータ管理タブへ移動(理由は上記コメント参照) */}
            {canEditData && (
              <PastExcelImportPanel
                selectedCompanyId={selectedCompanyId}
                onPayrollLoaded={handlePayrollLoaded}
                onBillingLoaded={handleBillingLoaded}
                onInvoiceLoaded={handleInvoiceLoaded}
                getMonthPayrollRows={(month) => selectedCompanyMonths[month]?.payrollRows || []}
                getMonthBillingRows={(month) => selectedCompanyMonths[month]?.billingRows || []}
                getMonthReferralFeeRows={(month) => selectedCompanyMonths[month]?.referralFeeRows || []}
                onReferralFeeAdded={handleAddReferralFee}
              />
            )}

            {/* CSVアップローダー (閲覧専用ユーザーには表示しない)
                ★2026-09-02: 全タブ共通エリアから、このデータ管理タブへ移動(理由は上記コメント参照) */}
            {canEditData && (
              <CsvUploader
                selectedCompanyId={selectedCompanyId}
                payrollRows={payrollRows}
                billingRows={billingRows}
                invoiceRows={invoiceRows}
                getMonthState={getSelectedCompanyMonthState}
                onImport={handleCsvBatchImport}
                canUndo={!!undoSnapshot && undoSnapshot.companyId === selectedCompanyId}
                undoLabel={undoSnapshot?.label}
                onUndo={handleUndoLastCsvUpload}
              />
            )}

            <MonthlyDataPanel
              companyId={selectedCompanyId}
              companyName={selectedCompany.name}
              companyMonths={selectedCompanyMonths}
              onSaveToFile={handleSaveToFile}
              onLoadFromFile={handleLoadFromFile}
              canEdit={canEditData}
              fiscalYearMonths={fiscalYearMonths}
              fiscalYearLabel={fiscalYearLabel}
              onDeleteMonth={handleDeleteMonth}
            />
            {canEditCurrentCompany && !isOffline && (
              <ChangeHistoryPanel companyId={selectedCompanyId} companyName={selectedCompany.name} />
            )}
          </>
        )}

        {/* タブ 2: 数値検証 & 監査アラート */}
        {activeTab === 'audit' && (
          <AnomalyAuditPanel
            results={calculatedResults}
            lowMarginThreshold={defaultLowMarginThreshold}
          />
        )}

        {/* タブ 3: 決算期 (年間) 集計 */}
        {/* ★2026-10-09変更(はまさんの依頼): 「全拠点比較(集計値のみ)」パネルを廃止し、自拠点を
            見るときと同じ詳細度(グラフ・内訳も含む全部)で、ロールに関わらず全拠点を切り替えて
            見られるようにした。拠点切替はこのタブ専用(fiscalViewCompanyId、メインのcompany切替
            とは独立)。自分が通常閲覧できる拠点(isFiscalViewLocal)はローカルの生データからその場で
            計算し、それ以外(general/accountingが自拠点以外を選んだ場合)はget_fiscal_year_summary()
            (集計済みの数値のみを返すSECURITY DEFINER関数)経由で取得する。 */}
        {activeTab === 'fiscal' && (
          <>
            <div className="bg-white rounded-xl shadow-sm border border-slate-200 p-4 mb-4 flex items-center gap-3">
              <label className="text-xs font-bold text-slate-600 shrink-0">決算期集計を表示する拠点:</label>
              <select
                value={fiscalViewCompanyId}
                onChange={(e) => setFiscalViewCompanyId(e.target.value as CompanyId)}
                className="px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {COMPANIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              {!isFiscalViewLocal && (
                <span className="text-[11px] text-slate-400">
                  (この拠点の明細データは閲覧権限が無いため、集計済みの数値のみを表示しています)
                </span>
              )}
            </div>
            {!fiscalViewReady ? (
              <div className="flex items-center justify-center py-16 text-slate-400 text-sm">
                <Loader2 className="w-5 h-5 mr-2 animate-spin" />
                読み込み中...
              </div>
            ) : remoteFiscalError ? (
              <div className="bg-white rounded-xl shadow-sm border border-rose-200 p-6 text-sm text-rose-600">
                決算期集計の取得に失敗しました: {remoteFiscalError}
              </div>
            ) : isFiscalViewLocal ? (
              localFiscalView && (
                <FiscalYearAnalytics
                  summary={localFiscalView.summary}
                  previousSummary={localFiscalView.previousSummary}
                  previousPreviousSummary={localFiscalView.previousPreviousSummary}
                  companyId={fiscalViewCompanyId}
                  manualTransportExTaxMonths={localFiscalView.manualTransportExTaxMonths}
                />
              )
            ) : (
              remoteFiscalState && (
                <FiscalYearAnalytics
                  summary={remoteFiscalState.summary}
                  previousSummary={remoteFiscalState.previousSummary}
                  previousPreviousSummary={remoteFiscalState.previousPreviousSummary}
                  companyId={fiscalViewCompanyId}
                  manualTransportExTaxMonths={[]}
                />
              )
            )}
          </>
        )}
      </main>

      {/* フッター */}
      <footer className="bg-white border-t border-slate-200 py-6 mt-12 text-slate-500 text-xs">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 flex flex-col md:flex-row items-center justify-between gap-4">
          <div className="flex items-center space-x-2">
            <Calculator className="w-4 h-4 text-indigo-600" />
            <span className="font-bold text-slate-700">
              派遣事業 粗利・経理管理システム v1.1
            </span>
            <span className="text-slate-400">| SME Consultant & Power Query Spec</span>
          </div>

          <div className="text-slate-400 text-center md:text-right">
            計算基準: 粗利益（税抜）＝ 請求額(税抜) − 支払額(総支給額。交通費・駐車場手当を含む) − 社保負担額(雇用保険を含む) − 退職金配賦
            {/* ★2026-10-02追加(はまさんの依頼): 表示中の画面のバージョン。最新かどうかの確認用 */}
            <div className="mt-1 font-mono" title={APP_COMMIT}>バージョン: {formatAppVersion()}</div>
          </div>
        </div>
      </footer>

      {/* Mコード解説モーダル */}
      <MCodeReferenceModal
        isOpen={isMCodeGuideOpen}
        onClose={() => setIsMCodeGuideOpen(false)}
      />

      {/* 登録申請の承認待ち一覧(2026-10-09追加) */}
      {canApproveRegistrations && (
        <ApprovalInboxModal
          isOpen={isApprovalInboxOpen}
          onClose={() => setIsApprovalInboxOpen(false)}
          onChanged={refreshPendingApprovalCount}
        />
      )}

      {/* エクスポートモーダル (★2026-09-01: 万一ボタン以外の経路で開かれても、
          viewer(閲覧専用)には出さないよう二重に防御する) */}
      {canEditCurrentCompany && (
        <ExportModal
          isOpen={isExportModalOpen}
          onClose={() => setIsExportModalOpen(false)}
          results={calculatedResults}
          companyId={selectedCompanyId}
        />
      )}
    </div>
  );
}
