/**
 * 派遣事業 粗利・経理管理システム (Power Query v1.1 互換)
 * データ型定義ファイル
 */

// 給与CSVレコード (未払計上表 / 給与計算書印刷CSV)
export interface PayrollRow {
  targetMonth: string;         // 対象年月 (例: '2026-04')。実データでは列がなく、支給日の前月(末締翌月15日払い)から算出
  staffNo: string;             // スタッフNo (例: 'S1001')
  staffName: string;           // スタッフ氏名
  paymentAmount: number;       // 給与支給総額 (基本給・残業・各種手当。有給手当込み)
  socialInsurance: number;     // 社保会社負担額 (健康保険+介護保険+厚生年金+雇用保険の合計相当)
  employmentInsurance: number; // 雇用保険(本人負担=給与からの控除額)。★2026-09-29訂正: 以前「会社負担額」と書いていたが実データは本人負担。
                               // 会社負担の雇保はGrossProfitResult.employmentInsurance(計算値)を参照
  parkingFee: number;          // 駐車場代 (自社負担分)
  salaryTransport: number;     // 給与側交通費支給額 (交通費1+交通費2の暫定合算・要最終確認)
  // ★2026-11-13追加: 交通費2の枠(給与計算書印刷CSVの45列目。2つ目の「交通費」列)の額。salaryTransportの内数。
  // 大阪はこの枠を立替金・寸志・健診代・制服代の相殺などの受け渡しに使っている(見出しは2023-10だけ「健診立替金」)。
  // 請求書の非課税欄と同額なら、派遣先に請求してスタッフに支払った立替金(excelImport.ts markOsakaPassThroughReimbursements)
  transport2Amount?: number;
  // ★2026-12-07追加(はまさんの決定): 交通費ではない非課税の支給(健診代などの実費)。保存しない表示用の値で、
  // 大阪の交通費2の枠(46列目)を、画面に出す前に読み替えて入れる(utils/payrollDisplay.ts toDisplayPayrollRows)。
  // 読み替えた行は、salaryTransport・paidTransportからこの額を除いてある。
  otherNonTaxablePayment?: number;
  // ★2026-09-29追加: スタッフに支給した交通費(給与CSVの交通費1+交通費2)。salaryTransportと同じ値だが、
  // salaryTransportは表示用の分解(給与総額=支払−交通費、社保他小計=社保他+交通費)にも使われるため、
  // その分解を適用しない取込み元(四国の売上実績一覧表)でも支給交通費を保持できるよう別項目にしている。
  // 四国の交通費(税抜)の自動集計に使う(calculator.tsのtransportExTaxSource='payroll')。
  paidTransport?: number;
  // ★2026-10-02追加: 本人負担の社保合計額・雇用保険(給与からの控除額、スタッフ給与明細の表示専用)。
  // 四国の売上実績一覧表由来の行はsocialInsuranceに会社負担(社保他)、employmentInsuranceに0が入っている
  // (粗利・監査の計算がその前提)ため、勤怠明細票の未払計上表から補った本人負担の値をこちらに持つ。
  // 他の取込み元では未設定(socialInsurance・employmentInsuranceが本人負担そのもの)。
  personalSocialInsurance?: number;
  personalEmploymentInsurance?: number;
  paidLeaveAllowance: number;  // 有給手当 (総支給額に内包済み。参考表示・検算用)
  paidLeaveDays: number;       // 有給日数
  // 支払＠(支払単価)算出用。運用者確認・実データ検算済み: 賃金台帳CSVは給与計算CSVと
  // 列構成が完全に同一のため、このCSVから直接取得できる(新規CSV取り込み不要)。
  regularAmount: number;       // 基本給 (実列名は「基本」(過去実績Excel取込)または「時間内」(通常の月次CSV)。ファイル形式により異なる。2026-09-02確認)
  regularHours: number;        // 時間内時間 - 通常時間帯の稼働時間(10進数に変換済み。"164:30"→164.5)
  // ★2026-10-01追加: 支払＠を元ファイルの値で固定する場合のみ設定(四国の売上実績一覧表の「支払＠」列)。
  // 設定があれば regularAmount ÷ regularHours より優先する(calculator.ts calcPayUnitPrice)。
  // 勤怠明細票から時間内時間・基本給を補っても、支払＠(名目粗利の計算元)が変わらないようにするため。
  payUnitPrice?: number;
  payDate?: string;            // 支給日 (対象年月算出のソース)
  remarks?: string;            // 備考

  // ★2026-08-27追加(22章タスク1「スタッフ給与明細」ビュー向け)。
  // 給与計算CSV(未払計上表、全76列。2-1章参照)のうち、粗利計算には使わないが
  // 実際の給与支払い確認に必要な内訳項目。実データにない項目は作らない方針(22-2章)のため、
  // いずれも実CSVの列(2-1章の列名一覧)に1:1対応する(複数の枝番列は合算して1項目にまとめた
  // ものがあり、その場合はコメントで明記している)。すべて未読込データとの後方互換のため
  // オプショナルにしている(未指定時は0/未設定として扱う)。

  // --- 属性・区分 ---
  staffNameKana?: string;          // スタッフ氏名カナ
  staffCategory?: string;          // スタッフ区分 (稼働中/退職等。離職率算出に使用)

  // --- 勤怠(日数) ---
  workDays?: number;               // 出勤日数
  absenceDays?: number;            // 欠勤日数
  holidayWorkDays?: number;        // 休出日数
  lateEarlyDays?: number;          // 遅早日数
  specialLeaveDays?: number;       // 特別休暇日数
  otherLeaveDays?: number;         // 休暇２日数・休暇３日数・休暇４日数の合計 (いずれも稀にしか使われない休暇区分のため合算)
  paidLeaveRemainingDays?: number; // 有給残日数 (有給残日数アラートに使用)

  // --- 勤怠(時間) ---
  overtimeHours?: number;          // 時間外時間
  nightHours?: number;             // 深夜内時間
  nightOvertimeHours?: number;     // 深夜外時間
  holidayWorkHours?: number;       // 休日出時間
  otherOvertimeHours?: number;     // その他時間外(時間)
  paidLeaveHours?: number;         // 有給時間
  lateEarlyHours?: number;         // 遅早(時間)
  paidLeaveRemainingHours?: number;// 有給残時間

  // --- 給与(課税・手当金額) ---
  overtimeAmount?: number;         // 時間外(金額)
  nightAmount?: number;            // 深夜内(金額)
  nightOvertimeAmount?: number;    // 深夜外(金額)
  holidayWorkAmount?: number;      // 休日出(金額)
  otherOvertimeAllowance?: number; // その他時間外手当
  leaveAllowance?: number;         // 休暇手当
  absenceLeaveAllowance?: number;  // 欠勤休業手当 (CSV由来の参考値。手入力の「休業手当」(LeaveAllowanceRow)とは別物)
  specialLeaveAllowance?: number;  // 特休手当
  trainingAllowance?: number;      // 研修手当
  welfareAllowance?: number;       // 福祉手当
  paidLeaveAllowance2?: number;    // 有休手当 (「有給手当」列とは別に存在する実列)
  taxableOtherAllowances?: number; // 課税他８・課税他９・課税他１０の合計

  // --- 給与(非課税) ---
  transportTaxable?: number;         // 交通費課税
  commsAllowance?: number;           // 通信費
  nonTaxableOtherAllowances?: number;// 非課税他３・非課税他４の合計
  reimbursement?: number;            // 立替金 (粗利計算には影響しない。15章参照)

  // --- 控除 ---
  lateEarlyDeduction?: number;       // 遅早控除
  absenceDeduction?: number;         // 欠勤控除
  leaveDeduction?: number;           // 休暇控除
  employmentInsuranceBase?: number;  // 雇用保険対象額
  healthInsurance?: number;          // 健康保険
  nursingInsurance?: number;         // 介護保険
  pensionInsurance?: number;         // 厚生年金
  pensionFund?: number;              // 厚生年金基金
  taxableIncomeBase?: number;        // 課税対象額
  incomeTax?: number;                // 所得税
  yearEndAdjustment?: number;        // 年調過不足額
  residentTax?: number;              // 住民税
  lunchFee?: number;                 // 昼食代
  healthCheckFee?: number;           // 健康診断料
  cleaningFee?: number;              // クリーニング代
  advancePaymentSettlement?: number; // 仮払精算
  totalDeduction?: number;           // 総控除額

  // --- 支給額 ---
  netPayment?: number;               // 差引支給額
}

// 請求CSVレコード (請求支払一覧表印刷CSV)
export interface BillingRow {
  billingNo: string;           // 請求No (例: 'B202604-001')
  targetMonth: string;         // 対象年月。実データでは列がなく、ファイル名から抽出
  staffNo: string;             // スタッフNo
  staffName: string;           // スタッフ氏名
  clientCode: string;          // 派遣先(クライアント)企業コード
  clientName: string;          // 派遣先(クライアント)企業名
  orderNo: string;             // 受注番号 (契約単位。20日締では同一契約が複数行に分かれることがある)
  orderName: string;           // 受注名称
  billingAmountExTax: number;  // 請求額 (税抜)
  billingAmountIncTax?: number;// 請求金額 (税込)
  paymentAmount: number;       // 支払額 (このCSV自体が契約単位で正しく配分済みの値を持つ。給与CSVとの突合は不要)
  socialInsuranceBilling: number; // 社保負担額 (このCSV由来。事業主負担分の労災保険等を含む可能性あり)
  paidLeaveDaysUsed: number;   // 有給使用日数 (契約単位)
  billingTransport: number;    // 請求側交通費 (請求書印刷CSV等の別ソースでのみ入る想定。0のことが多い)
  referralFee: number;         // 紹介手数料 (粗利非算入・売上算入)
  // ★2026-11-12追加: 請求額(billingAmountExTax)のうち消費税の掛からない額(請求書の非課税欄。立替金の請求、駐車料・制服代などの
  // 相殺(マイナス)、休業手当など)。税込換算ではこの分に税を掛けない(calculator.tsのtoIncTax)。未設定なら請求書行(InvoicePrintRow)の値を使う
  nonTaxableAmount?: number;
  // ★2026-11-12追加(はまさんの決定「立替金は売上に含めない」): 請求額・支払額の両方に含まれている立替金(派遣先に請求し、
  // スタッフに支給したもの。nonTaxableAmountの内数)。calculator.tsで売上・支払の両方から除く(粗利は変わらない)。
  reimbursementAmount?: number;
  // ★2026-12-10追加(はまさんの決定): 取り込み方の印。CSV取込み前の確認画面(①②③。②に社保負担額の列があるものだけ取り込める)から
  // 取り込んだ請求行は'csv'(App.tsx handleCsvBatchImport)。印が無い行(過去実績Excel取込み・それより前の取込み)は「Excel」とみなす。
  // 社保差異アラートの式を分けるのに使う(calculator.ts。'csv'の月は確認画面の検算と同じ式、utils/socialInsuranceExpected.ts)。
  importSource?: 'csv';
  // ★2026-12-15追加(はまさんの決定): この行の消費税。CSV取込み(確認画面)で、③の請求書(請求番号)ごとに「(小計 − 非課税) × 10%の切り捨て」を
  // その請求書の行に課税額の比で分けたもの(utils/invoiceTax.ts)。あれば税込額 = 請求額(立替金を除く) + この額(calculator.ts)。
  // 無い行(過去実績Excel取込みの月)は今までどおり行ごとの換算(toIncTax)
  consumptionTax?: number;
  // ★2026-12-15追加: 締め日が月末でない取引先の請求を、Excelと同じく暦月(1日〜末日)の額にした行の、元の②の請求額(締め日の期間の額)。
  // あれば billingAmountExTax は暦月の額(utils/calendarMonthBilling.ts、設定は config/calendarMonthBilling.ts)。計算には使わない(確かめ用)
  calendarMonthOriginalAmount?: number;
  workHours: number;           // 請求稼働時間 (このCSVには存在しないことが多く0になりうる)
  unitPrice: number;           // 契約時間単価 (同上、0になりうる)
  // ★2026-10-06: 松山も請求支払一覧の副表の「支給単価」をpayUnitPriceに持つ(excelImport.ts applyMatsuyamaUnitPrices)。
  // ★2026-10-02追加(四国の売上実績一覧表のみ): 契約ごとの支払＠と「支払の内交通費」。給与データはスタッフ×月で
  // 1行のため、同月複数契約のスタッフでは給与データからは契約ごとの値が分からない。
  // 支払＠はこちらを優先し、交通費はスタッフの支給交通費(PayrollRow.paidTransport)を契約ごとに分ける目安にする
  // (calculator.ts参照)。
  payUnitPrice?: number;
  paidTransport?: number;

  // ★2026-09-11追加(23章タスクB「担当者」列復活): クライアント(企業)×対象月単位の営業担当者名。
  // ★2026-11-13訂正(実データ確認・はまさんの指摘): 以前「自動取得元の列が存在するのは松山の
  // 「請求支払一覧」シート(Q列)のみ。四国・大阪は自動取得元が無い」としていたが誤り。
  // 大阪の「請求支払（スタナビ）」シートにも同じ列(「担当者」列、このCSVを貼り付けたもの)が
  // あり、parseBillingCsvで実際に読めている(2026-11-06時点のDB: 2,309件中2,302件に値あり)。
  // 松山も同様に3,210件全件に値あり。この2拠点は自動取得できている。
  // 四国だけ事情が異なる: 過去データの取込み元「売上実績一覧表」(extractShikokuSalesSummarySheet)
  // には担当者の列が無いため、常にundefinedになる(DBは8,795件中0件)。担当者の情報自体は、
  // 勤怠明細票の「実績ＣＳＶ」シート(スタナビの請求支払一覧をそのまま貼り付けた別の表、列名は
  // 「担当」または「担当者」)にあるが、現状どの取込み処理もこの列を読んでいない。
  // はまさんの判断(2026-11-13): 四国の過去データ(46ヶ月)はこのままでよく、補わない。
  // 今後、②請求支払一覧表印刷CSVを直接取り込む月からは、この列(「担当者」または「担当」の
  // 見出し)がparseBillingCsvで自動的に読める(3拠点とも確認済み)。
  // いずれの拠点でも、GrossProfitResult側では手入力(PersonInChargeRow)があればそちらを優先する。
  personInCharge?: string;
}

// 請求書印刷CSVレコード
export interface InvoicePrintRow {
  billingNo: string;           // 請求No (請求番号)
  // 対象年月。請求支払一覧CSVと同じく、このCSV自体には列が無くファイル名に由来する
  // (例: 請求書印刷202410_15日締.csv。11-2章のルールを踏襲。★2026-08-21追加:
  // 複数月データ蓄積アーキテクチャで月バケツに分けるために必要になった)。
  targetMonth: string;
  invoiceIssueDate: string;    // 発行日
  paymentDueDate: string;      // 振込予定日
  printStatus: '印刷済' | '未印刷' | '再発行'; // 印刷ステータス
  sentStatus: '送付済' | '未送付';            // 送付ステータス
  // 契約(受注)単位の請求単価(「時間内−単価」列)。大阪人材の集計シート「請求＠」算出に使用する
  // (要件整理ドキュメント参照。実データで確認済み: 請求支払一覧CSVには単価列が無く、
  // このCSV側にのみ「時間内−単価」等の単価列が存在する)。
  unitPrice: number;
  // ★2026-09-29追加(はまさんの指摘・大阪2025-04の実データで確定): 受注番号(「受注番号」列)。
  // 請求No(billingNo)は、大阪の実データでは「1つの請求Noに複数スタッフ分の受注がまとめて
  // 紐づく」(1つのクライアントへの合算請求)ケースがあり、契約(スタッフ)単位の一意な識別子には
  // ならない場面がある。さらに、請求No自体が(管理用の参照番号のため)空欄のまま計上される行も
  // 実在する(田中千恵さん他、株式会社ブンカの契約8件で確認)。受注番号は契約(スタッフ)単位で
  // 一意なため、請求No空欄時のフォールバック結合キーとしてcalculator.tsで使用する
  // ★2026-09-29変更: 合算請求で請求Noが複数スタッフに共有される場合、請求Noを優先すると
  // 別スタッフの単価を拾う(Mapの後勝ち)ため、受注番号での結合を最優先に変更した(calculator.ts参照)。
  orderNo?: string;
  // ★2026-09-29追加: スタッフ番号(「スタッフ番号」列)。受注番号が無い場合に、請求No+スタッフ番号で
  // 結合するために使う(請求Noだけでは合算請求の中のどのスタッフか特定できないため)。
  staffNo?: string;
  // ★2026-09-29追加: 交通費(税抜、「交通費－金額」列)。大阪の「請求支払（スタナビ）」シートには
  // 交通費列が無くBillingRow.billingTransportが常に0になるため、この値で補う(calculator.ts参照)。
  // 実データ確認済み: 契約別売上実績表シートの「交通費（税抜）」と一致し、請求額に含まれている。
  transportAmount?: number;
  // ★2026-11-12追加: 非課税欄の合計(「非課税１－金額」〜「非課税５－金額」)。立替金の請求・制服代の相殺・休業手当など、
  // 消費税の掛からない請求。請求支払一覧の請求額に含まれている(大阪の全件で請求書の小計=請求額を確認)。
  nonTaxableAmount?: number;
  // ★2026-11-12追加: 非課税欄のうち立替金の請求(備考に「立替」とあるもの)。BillingRow.reimbursementAmount参照
  reimbursementAmount?: number;
  // ★2026-11-26追加: 「課税１－金額」(松山は定額交通費の日割りをここで請求している。matsuyamaCsvImport.ts)と「小計」
  taxable1Amount?: number;
  subtotal?: number;
}

// 退職金データレコード (★2026-08-26: CSV取込から手入力フォームに変更。休業分補償等と同じく
// 1件ずつ追加/削除する手入力方式のため、一覧表示・削除操作用にidを持つ)
export interface RetirementRow {
  id: string;                  // ユニーク識別子 (手入力行の一覧表示・削除用)
  targetMonth: string;         // 対象年月
  staffNo: string;             // スタッフNo
  retirementAmount: number;    // 退職金配賦額 (毎月分)
  memo?: string;
}

// ★2026-09-19追加(はまさんの指摘): 紹介手数料データレコード (手入力・売上側)。
// RetirementRow(退職金配賦)と全く同じ設計: 対象月・スタッフNoを1件ずつ手入力し、CSV取込は
// 行わない。現状、紹介手数料はcsvParser.tsのparseBillingCsv(候補列名「紹介手数料」「紹介料」)が
// CSV由来で読み取る仕組みが既にあるが、実データでは3社ともこの列が実質存在せず常に0になって
// いる(過去実績Excel(四国の実績加工シート等)にも該当列が無い)。CSV由来の値(常に0)に
// 加算する形で手入力値を反映する(calculator.ts参照。CSV側に値が入るようになった場合でも
// 二重計上にはならず、両方の合計が使われる)。
export interface ReferralFeeRow {
  id: string;                  // ユニーク識別子 (手入力行の一覧表示・削除用)
  targetMonth: string;         // 対象年月
  staffNo: string;             // スタッフNo
  amount: number;              // 紹介手数料額 (毎月分)
  memo?: string;                // 備考
  // ★2026-12-10追加: CSV取込み前の確認画面で、②の紹介手数料の行から登録したものは'csv'(utils/csvImportRules.ts)。
  // 同じ月を取り込み直すと、'csv'のものだけ置き換わる(手入力のものは残る。App.tsx handleCsvBatchImport)
  importSource?: 'csv';
}

// 休業分補償データレコード (手入力・売上側。派遣先都合等による休業期間の売上補償を派遣売上に加算する)
export interface LeaveCompensationRow {
  id: string;                  // ユニーク識別子 (手入力行の一覧表示・削除用)
  targetMonth: string;         // 対象年月
  clientCode: string;          // 派遣先(クライアント)企業コード。既存の請求データと同じ会社を選んだ場合はそのコード、
                                // 未知のクライアント名を入力した場合は名称から生成した擬似コードを入れる
  clientName: string;          // 派遣先(クライアント)企業名
  staffNo: string;             // スタッフNo
  amount: number;               // 休業分補償額 (対象月・クライアントの派遣売上に加算)
  memo?: string;                 // 備考
}

// 休業手当データレコード (手入力・原価側。給与総額(原価)に加算する。
// 給与計算CSV(未払計上表)由来の「欠勤休業手当」列とは別物であり、自動転記は行わない)
export interface LeaveAllowanceRow {
  id: string;                  // ユニーク識別子
  targetMonth: string;         // 対象年月
  staffNo: string;             // スタッフNo
  amount: number;               // 休業手当額 (対象月の給与総額(原価)に加算)
  memo?: string;                 // 備考
}

// ★2026-09-02追加(スタッフ給与明細バグ報告)。有給(手入力)データレコード。
// 給与CSV由来の有給日数・有給手当が、前月分の集計漏れ等の理由で実態とズレている場合に、
// スタッフ給与明細の詳細画面から1件ずつ追加できる手動補正。CSVの値を書き換えるのではなく、
// 「追加分」としてCSV由来の値に加算する(取込データの再現性・追跡可能性を保つため)。
// マイナス値を入れれば減算(取り過ぎの補正)にも使える。
export interface PaidLeaveOverrideRow {
  id: string;                  // ユニーク識別子 (手入力行の一覧表示・削除用)
  targetMonth: string;         // 対象年月
  staffNo: string;             // スタッフNo
  staffName?: string;          // スタッフ氏名 (入力時点の表示用参考情報)
  days?: number;                // 追加する有給日数 (マイナス可)
  amount?: number;               // 追加する有給金額 (円。マイナス可)
  memo?: string;                 // 備考 (例: 「前月10月分の集計漏れ」)
}

// 次月調整データレコード (手入力・汎用の符号付き調整項目。区分に応じて売上側/原価側どちらかに加算する)
export interface NextMonthAdjustmentRow {
  id: string;                  // ユニーク識別子
  targetMonth: string;         // 対象年月
  staffNo: string;             // スタッフNo
  side: 'SALES' | 'COST';      // 区分: SALES=売上側(派遣売上に加算) / COST=原価側(給与総額に加算)
  amount: number;                // 調整額 (符号付き。マイナス値を入力するとその分減算される)
  memo?: string;                 // 備考
}

// 担当者(手入力・上書き)データレコード (★2026-09-11追加、23章タスクB)。
// クライアント(企業)×対象月単位で1件のみ存在する(休業分補償等の手入力調整項目と異なり、
// 履歴として複数件を積み上げるのではなく、同じクライアント×対象月への再保存は上書きする)。
// idは常に`${targetMonth}_${clientCode}`の形式にし、monthlyData.tsのupsertPersonInChargeRowが
// この組み合わせの既存行を置き換える形でupsertする。
// 優先順位: この手入力値があればそれを使い、なければ取り込み元(現状は松山のみ、
// BillingRow.personInCharge)の値を使う(calculator.ts参照)。
export interface PersonInChargeRow {
  id: string;                  // = `${targetMonth}_${clientCode}`
  targetMonth: string;         // 対象年月
  clientCode: string;          // 派遣先(クライアント)企業コード
  clientName: string;          // 派遣先(クライアント)企業名 (入力時点の表示用参考情報)
  personInCharge: string;      // 担当者名
}

// 交通費(税抜)の手入力・上書きデータレコード (★2026-09-25追加、2026-09-28に3社共通化)。
// ★値の定義は会社ごとに異なる(はまさんの決定済み。config/transportExTax.ts・CLAUDE.md参照)。
// 以下は大阪の定義 — 大阪: 派遣先企業へ交通費を請求する際、税抜きで計算してから請求小計に
// 合算し消費税を乗せて請求する、という運用上の金額。必ずどちらかのスタッフ別実額
// (相手企業負担額そのもの、自社負担額そのもの、またはそのいずれかを1.1で割った額。四捨五入に
// より1円の誤差が生じることがある)と一致するが、このアプリが持つどのデータからも算出できない
// 外部由来の値のため、月単位の手入力上書き値として保持する。
// ★注意(はまさんの確認済み): 「月別総合計」ファイルの「集計」タブにも同名の列があるが、
// 2024-07/08/09・2024-12・2025-04・2025-06の6ヶ月は誤入力(自社負担額を代わりに入力)されており
// 信頼できないことが判明している。正しい値は各月の個別ファイル(契約別売上実績表)内の対象月
// シートで、スタッフごとの「交通費（税抜）」列を合計した値。今後この値を追加・修正する場合は、
// 必ず個別ファイル側を参照すること(「集計」タブの値をそのまま転記しないこと)。
// 四国: スタッフに支給した交通費の合計(勤怠明細票「交通費チェック」の交通費計等)。
// 松山: 派遣明細「売上実績表」の「うち交通費請求」の合計(税抜)。
// PersonInChargeRowと同じくクライアント×対象月ではなく対象月単位で1件のみ存在する
// (idは常に`targetMonth`と同じ値にし、monthlyData.tsのupsertTransportExTaxOverrideRowが
// 既存行を置き換える形でupsertする)。
export interface TransportExTaxOverrideRow {
  id: string;                  // = targetMonth
  targetMonth: string;         // 対象年月
  amount: number;              // 交通費(税抜)の確定値
  memo?: string;                // 備考
}

// 粗利計算結果レコード (1請求/1スタッフ行単位)
export interface GrossProfitResult {
  id: string;                  // ユニーク識別子
  targetMonth: string;         // 対象年月
  billingNo: string;           // 請求No
  staffNo: string;             // スタッフNo
  staffName: string;           // スタッフ氏名
  // ★2026-10-28追加: スタッフ氏名の読み(給与データのカナ。スタッフ番号ごとにどれかの月のもの。無ければ未設定)。五十音順の並べ替え用
  staffNameKana?: string;
  clientCode: string;          // 派遣先コード
  clientName: string;          // 派遣先名

  // 請求項目
  billingAmountExTax: number;  // 請求金額(税抜)
  billingAmountIncTax: number; // 請求金額(税込)
  billingTransport: number;    // 請求交通費
  // ★2026-11-12追加: 請求額・支払額から除いた立替金(billingAmountExTax・paymentAmountは除いた後の額)
  reimbursementAmount?: number;
  referralFee: number;         // 紹介手数料 (粗利非算入だが総売上に算入)

  // 原価項目
  paymentAmount: number;       // 給料支給額
  socialInsurance: number;     // 社保会社負担額
  employmentInsurance: number; // 雇保(会社負担、表示用の計算値。給与データの雇用保険対象額(無ければ支払額)×事業主料率、本人未加入なら0。粗利には使わない)
  // ★2026-09-29追加: 行ごとの交通費(税抜)。大阪・松山=請求交通費、四国=給与の支給交通費(スタッフ×月の最初の行のみ)
  transportExTax?: number;
  parkingFee: number;          // 駐車場料金
  retirementAmount: number;    // 退職金配賦額
  salaryTransport: number;     // 給与交通費支給額

  // 原価小計 (社保+駐車場+退職金+給与)
  totalCostExTax: number;

  // 有給 (給与CSV由来の参考値。粗利計算には影響しない)
  paidLeaveAllowance: number;  // 有給手当
  paidLeaveDays: number;       // 有給日数

  // 20日締重複統合の記録
  mergedRowCount: number;      // 統合された請求行数 (1なら統合なし)
  mergedOrderNos: string[];    // 統合元の受注番号一覧

  // 粗利益計算項目
  // 粗利益（税抜）＝ 請求額(税抜) − 支払額(請求CSV由来) − 社保負担額(請求CSV由来) − 駐車場料金 − 退職金
  grossProfitExTax: number;
  grossProfitIncTax: number;   // 税込想定粗利
  grossProfitRate: number;     // 粗利率 (%) = 粗利益 / 請求額(税抜) * 100

  // 交通費一致検証 (月次金額一致検証)
  // ★2026-10-01変更: スタッフ×月の単位で「給与の支給交通費(税抜換算) − 請求交通費(税抜)の合計」。そのスタッフ×月の
  // 最初の請求行にだけ載せ、他の行は0。交通費を一度も請求していない契約は0(transportStatus=NOT_BILLED_CONTRACT)。
  transportDiff: number;
  transportStatus: 'MATCH' | 'UNDER_BILLED' | 'OVER_BILLED' | 'NOT_BILLED_CONTRACT'; // 一致 / 請求漏れ / 過剰請求 / 交通費を請求しない契約
  // 請求支払一覧CSVには交通費列が無く、常に0になる場合がある(6章参照)。
  // データセット全体で請求側交通費が1件も入っていない場合はfalseとし、突合結果を「参考外」として扱う。
  transportDataAvailable: boolean;

  // 監査アラートフラグ
  alerts: AuditAlert[];

  // 印刷データ紐付け状態
  invoicePrintStatus?: 'MATCHED' | 'NOT_PRINTED' | 'MISSING_INVOICE';
  paymentDueDate?: string;

  // 請求書印刷CSV由来の契約単価(「時間内−単価」)。請求書印刷CSV未読込 or 未紐付けの場合は0。
  // 決算期集計の「請求＠」(totalBillingUnitPrice)の元データ。
  billingUnitPrice: number;

  // 給与CSV由来の支払単価(支払＠) = 時間内(金額) ÷ 時間内時間。時間内時間が0または
  // 給与データ未紐付けの場合は0(この場合SUM集計上は寄与しないので実質除外扱いになる)。
  // 同一スタッフが同月に複数契約(複数GrossProfitResult行)を持つ場合、この値は各行に
  // 同額がそのまま入る(請求＠と異なり、支払単価は契約ではなくスタッフに紐づく値のため。
  // 大阪人材の集計シートも同様の単純合算方式で、按分は行っていない)。
  payUnitPrice: number;

  // ★2026-09-15追加(23章タスクA拡張): 「月次粗利明細一覧」(行レベル・契約/スタッフ単位)にも
  // 「集計」シートと同じ名目指標を表示するため追加。定義はFiscalYearSummary.nominalGrossMarginRate/
  // MonthlyTrend.nominalGrossMarginRate/ClientRanking.nominalGrossMarginRateと同一(1−支払＠/請求＠)の
  // 行レベル版であり、新しい計算ロジックではなく既存のbillingUnitPrice/payUnitPriceをそのまま使う。
  // 請求＠(billingUnitPrice)が0(請求書印刷CSV未読込・未紐付け等で契約単価が取得できない)の場合は
  // falseとし、UI側で「0%」と「データなし」を区別する。
  nominalGrossMarginRateDataAvailable: boolean;
  nominalGrossMarginRate: number; // (%) = 1 − payUnitPrice / billingUnitPrice。データ無しの場合は0。

  // 休業分補償・休業手当・次月調整(15章)の手入力行を、通常の請求行と区別するためのタグ。
  // これらは請求CSV由来の行ではなく、対象月・クライアント(または対象月のみ)単位で
  // 派遣売上または給与総額(原価)にそのまま加算するための合成行として1行ずつ追加される。
  // 通常の請求/未紐付け給与行にはundefined。
  manualEntryType?:
    | 'LEAVE_COMPENSATION'            // 休業分補償 (売上側)
    | 'LEAVE_ALLOWANCE'                // 休業手当 (原価側)
    | 'NEXT_MONTH_ADJUSTMENT_SALES'    // 次月調整・売上側
    | 'NEXT_MONTH_ADJUSTMENT_COST'     // 次月調整・原価側
    // ★2026-09-25追加: どの請求行・給与行にも紐付かなかった紹介手数料(ReferralFeeRow)の合成行。
    // 粗利計算には含めず、総売上(referralFee経由)のみに算入する(calculator.ts参照)。
    | 'REFERRAL_FEE';
  manualEntryMemo?: string;    // 手入力行の備考 (入力時に任意入力した内容)

  // ★2026-09-11追加(23章タスクB「担当者」列復活): クライアント×対象月単位の営業担当者名。
  // 手入力(PersonInChargeRow)があればそちらを優先し、なければ取り込み元(BillingRow.personInCharge、
  // 現状は松山のみ)の値を使う(calculator.ts参照)。未設定(手入力も取り込み元も無い)の場合はundefined。
  personInCharge?: string;
}

// アラート型
export interface AuditAlert {
  type:
    | 'TRANSPORT_MISMATCH'
    | 'LOW_MARGIN'
    | 'UNMATCHED_PAYROLL'
    | 'UNMATCHED_BILLING'
    | 'RETIREMENT_MISSING'
    | 'DUPLICATE_MERGED'
    | 'SOCIAL_INSURANCE_MISMATCH'
    | 'MULTI_CONTRACT_SAME_MONTH'
    // ★2026-10-06追加: 請求データの支払額と給与の総支給額の不一致、契約の単価の急変(calculator.ts)
    | 'PAYMENT_MISMATCH'
    | 'UNIT_PRICE_CHANGE';
  severity: 'error' | 'warning' | 'info';
  message: string;
}

// 決算期別集計サマリー
export interface FiscalYearSummary {
  fiscalYear: number;          // 決算期 (例: 2026年度)
  startMonth: string;          // 開始年月 ('2026-04')
  endMonth: string;            // 終了年月 ('2027-03')
  
  totalSalesExTax: number;     // 派遣売上高 (税抜)
  totalReferralFee: number;    // 紹介手数料合計
  totalRevenueExTax: number;   // 総売上高 (派遣売上 + 紹介手数料)
  
  totalSalary: number;         // 給与総額
  totalSocialInsurance: number;// 社保会社負担合計
  totalEmploymentInsurance: number; // 雇用保険合計
  totalParkingFee: number;     // 駐車場代合計
  totalRetirement: number;     // 退職金合計
  totalCostExTax: number;      // 総原価 (非算入除く)

  // 15章: 手入力調整項目の合計 (いずれもtotalSalesExTax/totalSalary/totalGrossProfitに
  // 既に算入済みの内訳であり、監査・検算用の参考表示として別出しする)
  totalLeaveCompensation: number;        // 休業分補償合計 (売上側・派遣売上に加算済み)
  totalLeaveAllowance: number;           // 休業手当合計 (原価側・給与総額に加算済み。CSV由来の「欠勤休業手当」とは別物)
  totalNextMonthAdjustmentSales: number; // 次月調整合計・売上側 (符号付き)
  totalNextMonthAdjustmentCost: number;  // 次月調整合計・原価側 (符号付き)

  totalGrossProfit: number;    // 総粗利益 (税抜)
  // ★2026-08-26追加: 消費税率設定(ヘッダーの「消費税率」)を反映した税込ベースの集計値。
  // 課税対象は売上側(請求額)のみで、給与・社保・駐車場代・退職金等の原価項目は不課税のため
  // 税率を掛けない(GrossProfitResult.grossProfitIncTaxの計算方針と同じ。詳細はcalculator.ts参照)。
  totalGrossProfitIncTax: number; // 総粗利益 (税込)
  totalRevenueIncTax: number;     // 派遣売上高 (税込。請求額の税込換算のみ。紹介手数料は含まない)
  overallGrossMarginRate: number; // 全体粗利率 (%)

  totalTransportSalary: number;   // 給与交通費総額
  totalTransportBilling: number;  // 請求交通費総額
  totalTransportDiff: number;     // 交通費差額

  // ★2026-09-25追加: 交通費(税抜)の決算期合計。値がある月(MonthlyTrend.transportExTax参照)
  // だけを合算し、値の無い月は合計から除外する(0として合算すると過小表示になるため)。
  // 対象期間の全月が「不明」の場合は0・falseになる。
  totalTransportExTax: number;
  transportExTaxDataAvailable: boolean;

  totalPaidLeaveAmount: number;   // 有給金額合計 (スタッフ×月で重複排除して集計)
  totalPaidLeaveDays: number;     // 有給日数合計 (同上)
  avgPaidLeaveDaysPerStaff: number; // 1人当たり有給日数

  // 請求＠ (大阪人材の集計シートと同一の定義。契約ごとの請求単価の単純合計であり、
  // 稼働時間・契約規模での重み付けは行わない。実データ検証で大阪人材シートの値と
  // 誤差0で一致することを確認済み。請求書印刷CSV未読込の場合は0になる)
  totalBillingUnitPrice: number;
  // 請求書印刷CSVが1件も読み込まれていない(=請求単価データが1件もない)場合はfalse。
  // UI側で0円と「データなし」を区別するために使う。
  billingUnitPriceDataAvailable: boolean;

  // 支払＠ (大阪人材の集計シートと同一の定義。給与行ごとに算出した支払単価
  // [時間内(金額)÷時間内時間] の単純合計。時間内時間が0のスタッフは寄与0として
  // 自動的に除外される。請求＠と同じ「名目」方式で、稼働時間による重み付けはしない)
  totalPayUnitPrice: number;
  // 給与CSVに時間内時間データが1件も無い(=支払単価が1件も算出できない)場合はfalse。
  payUnitPriceDataAvailable: boolean;

  // 名目粗利率(%) = 1 - 支払＠/請求＠ (大阪人材の集計シートK列と同一定義)。
  // 実質粗利率(overallGrossMarginRate、実額ベース)とは異なる指標である点に注意。
  // 請求＠が0の場合は0。
  nominalGrossMarginRate: number;

  activeStaffCount: number;    // 稼働スタッフ数
  totalBillingCount: number;   // 総請求件数
  alertCount: number;          // 要確認アラート総数

  // ★2026-08-27追加(22章タスク2)。有給金額の1人当たり平均(有給日数の1人当たり平均=
  // avgPaidLeaveDaysPerStaffは既存)。
  avgPaidLeaveAmountPerStaff: number;

  // 有給取得率(%) = 対象期間に取得した有給日数の合計 ÷ (取得日数合計 + 期末時点の有給残日数合計) × 100。
  // 給与CSVに「有給残日数」列が1件も無い場合は算出不可(0・falseを返す)。
  paidLeaveUtilizationRate: number;
  paidLeaveUtilizationRateDataAvailable: boolean;

  // 有給残日数アラート用: スタッフごとの直近(対象期間内で最も新しい対象月)の有給残日数一覧。
  // 閾値でのフィルタ・表示はUI側(FiscalYearAnalytics)で行う。
  staffPaidLeaveBalances: { staffNo: string; staffName: string; targetMonth: string; paidLeaveRemainingDays: number }[];
  // ★2026-10-09追加: 他拠点の決算期集計(fiscal_year_summary_cache経由、get_fiscal_year_summary())を
  // 表示する場合にtrueにする。スタッフ氏名を含むstaffPaidLeaveBalancesは、他拠点への個人情報の
  // 越境を防ぐため保存・読み取りの両方で意図的に除かれており(空配列になる)、その旨をUI側で
  // 「データが無い(=有給残日数列が無い)」と誤って区別させないためのフラグ。
  staffPaidLeaveBalancesRedacted?: boolean;

  // 離職率(%): 給与CSVの「スタッフ区分」列の月次推移から算出。ある月に存在した(在籍していた)
  // スタッフNoが、翌月以降のデータで見られなくなった割合の対象期間内平均。
  // データが連続する2ヶ月分に満たない、またはスタッフ区分列が1件も無い場合は算出不可。
  turnoverRate: number;
  turnoverRateDataAvailable: boolean;

  monthlyTrends: MonthlyTrend[];// 月次推移データ
  clientRankings: ClientRanking[]; // 得意先別実績
}

// 月次推移グラフ用
export interface MonthlyTrend {
  month: string;               // 対象年月 ('2026-04')
  dispatchSales: number;       // 派遣売上
  referralSales: number;       // 紹介手数料
  totalSales: number;          // 総売上
  cost: number;                // 原価
  grossProfit: number;         // 粗利
  grossMarginRate: number;     // 粗利率 (%)
  transportDiff: number;       // 交通費差額
  paidLeaveAmount: number;     // 有給金額 (スタッフ×月で重複排除)
  paidLeaveDays: number;       // 有給日数 (同上)
  billingUnitPriceSum: number; // 請求＠ (当月の契約ごとの請求単価の単純合計。FiscalYearSummary.totalBillingUnitPrice参照)
  payUnitPriceSum: number;     // 支払＠ (当月の給与行ごとの支払単価の単純合計。FiscalYearSummary.totalPayUnitPrice参照)
  alertCount: number;          // アラート数

  // ★2026-08-27追加(22章タスク2): 自社負担コスト(雇用保険・社会保険・交通費)の月次推移グラフ用内訳
  socialInsurance: number;     // 社保負担額 (当月合計)
  employmentInsurance: number; // 雇用保険会社負担額 (当月合計・参考値)
  transportSalary: number;     // 給与交通費支給額 (当月合計・自社負担分)

  // ★2026-09-11追加(23章タスクA「月次サマリ」復活): 大阪人材の月別総合計シート「集計」タブと
  // 同じ項目を、全社共通(選択中の1社の月次)で表示するために追加。いずれも「集計」シートの
  // 実際の数式(calculator.ts側のコメント参照)を踏襲した、grossProfit(既存・実額の粗利益)の
  // 表示用の内訳分解であり、新しい計算ロジックではない。
  //
  // ★2026-09-14修正(はまさんの指摘・実データ再検証、大阪の実データ「契約別売上実績表
  // （2023.9)」で最終確認): 初回実装時は「集計」シートの列見出し(雇保・社保・交通費が横に並ぶ)を
  // そのまま鵜呑みにし、grossProfitとは別の「summaryGrossProfit」という並行フィールドを設けて
  // 独自に(派遣売上−(給与総額+社保他))を計算していたが、実データ検算の結果、以下2点が
  // 判明したため、この方式は撤回しgrossProfitに一本化した:
  // 1. PayrollRow.paymentAmount(総支給額)には既に給与側交通費支給額(salaryTransport)が
  //    内包されている(実データ検算済み。例: 総支給額236650 = 契約内202350+有給手当10650+
  //    交通費17050+交通費6600)。
  // 2. PayrollRow.socialInsurance/請求CSV由来のsocialInsuranceには既に雇用保険
  //    (employmentInsurance)が内包されている(実データ検算済み。例: 社保合計額32829 =
  //    健康保険11319+介護保険0+厚生年金20130+厚生年金基金0+雇用保険1380)。
  // 3. 大阪の給与一覧シートには駐車場代に該当する列が存在しない(構造的に常に0)。
  // これらより、大阪の実データ(オリエントサービス・松原有希さんの契約)で
  // 「派遣売上287084−給与総額238616−社保他38713=9755」(集計シート方式)と
  // 「請求額287084−支払額244596−社保負担額32733=9755」(既存grossProfitと同じ式)が
  // 完全一致することを確認した。よって集計シート方式の内訳は、既存grossProfitの計算結果を
  // 表示用に分解しただけの別名であり、独立した並行フィールド(旧summaryGrossProfit)は不要と
  // 判断し削除した。以下の各フィールドの合計(dispatch+transportBilling+leaveCompensation)−
  // (salary+leaveAllowance+socialInsuranceOther+retirementAmount) は、実装上は必ず
  // grossProfitと一致する(社保等原価に駐車場代も含めて畳み込んでいるため。松山・四国のように
  // 駐車場代が実際に発生するデータでも一致することを確認済み)。
  //
  // ★2026-09-15修正(はまさんの指摘): 退職金配賦(retirementAmount)は、駐車場代と違いCSV/Excel
  // 取込とは無関係のRetirementPanel手入力項目(targetMonth_staffNoキーで引き当てる、拠点を
  // 問わない共通ロジック)であり、「大阪の給与シートに列が無い」ことと「大阪の退職金配賦が
  // 常に0である」ことは無関係(今後大阪スタッフ分も入力されうる)。初回実装では社保他に
  // 無言で畳み込んでいたため、入力されても月次サマリ表から見えなくなってしまう不具合があり、
  // 社保他とは独立したフィールド(下記retirementAmount)として分離した。
  staffCount: number;          // スタッフ人数 (当月、重複排除。FiscalYearSummary.activeStaffCountの月次分解)
  // 給与総額 (当月、「集計」シート方式の表示用) = ΣpaymentAmount − ΣsalaryTransport。
  // 「集計」シートの「給与」列は交通費(自社負担)を含まない狭い定義のため、ΣpaymentAmountから
  // 給与側交通費支給額をあらかじめ差し引いておく(上記1.)。全期間合計が欲しい場合は
  // (交通費控除前の)FiscalYearSummary.totalSalaryを使うこと。
  totalSalary: number;
  transportBilling: number;    // 交通費(相手企業負担、当月) = 請求側交通費(billingTransport)の当月合計
  leaveCompensation: number;   // 休業分補償 (当月、手入力・売上側の当月合計)
  leaveAllowance: number;      // 休業手当 (当月、手入力・原価側の当月合計。totalSalaryに内包済み)
  // 派遣 (当月、交通費・休業分補償を含まない基礎売上) = dispatchSales − transportBilling − leaveCompensation。
  // 「集計」シートの実際の数式「派遣売上 = 派遣 + 交通費(相手企業負担) + 休業分補償」の逆算。
  dispatch: number;
  // 給与 (当月、休業手当を含まない基礎給与) = totalSalary − leaveAllowance。
  // 「集計」シートの実際の数式「給与総額 = 給与 + 休業手当」の逆算。
  salary: number;
  // 社保他 (当月、表示用) = 社保(socialInsurance、雇用保険込み・請求CSV由来) +
  // 交通費(自社負担、transportSalary) + 駐車場代(parkingFee)。
  // 駐車場代は「集計」シート(大阪方式)には無い列だが、既存grossProfitの原価には
  // 含まれているため、内訳合計をgrossProfitに一致させるためここに畳み込んでいる(上記3.、
  // および松山・四国向けの回帰確認)。雇用保険(employmentInsurance)は既にsocialInsuranceに
  // 含まれている想定のため加算しない(上記2.。参考値としてMonthlyTrend.employmentInsuranceに
  // 別途保持し、月次サマリ表では参考列として表示する)。退職金配賦は含めない
  // (下記retirementAmount参照)。
  socialInsuranceOther: number;
  // 駐車場代 (当月合計、表示用) = Σ parkingFee。「集計」シート(大阪方式)には無い列だが、
  // socialInsuranceOtherの計算に含まれているため、月次サマリ表・月次粗利明細一覧の
  // 「社保他小計」内訳グループの4列目として独立表示する
  // (★2026-09-18追加。はまさんの指摘: 雇保・社保・交通費(自社負担)の3列だけでは、駐車場代が
  // 発生する行・月で「内訳合計 ≠ 社保他小計」という表示上の不一致が生じるため、
  // 雇保+社保+交通費(自社負担)+駐車場代 = 社保他小計 が常に一致するようにした)。
  parkingFee: number;
  // 退職金配賦 (当月合計、表示用) = Σ retirementAmount。RetirementPanel手入力データを
  // targetMonth_staffNoキーで引き当てた値(拠点・取込元によらず共通のretirementMapで解決される。
  // calculator.ts calculateGrossProfit参照)の月次合計。「集計」シート(大阪方式)には無い列だが、
  // 既存grossProfitの原価には含まれているため、内訳合計をgrossProfitに一致させるために追加した
  // (上記★2026-09-15修正参照。社保他には含めず、常に独立した項目として表示する)。
  retirementAmount: number;
  // 名目粗利率(当月、%) = 1 − 支払＠/請求＠。FiscalYearSummary.nominalGrossMarginRateの月次分解
  // (billingUnitPriceSum・payUnitPriceSumは既存フィールドをそのまま使用)。
  nominalGrossMarginRate: number;
  nominalGrossMarginRateDataAvailable: boolean; // 当月に請求＠データが1件も無い場合false

  // ★2026-09-16追加(はまさんの指摘・「集計」シートヘッダー行との突合): 月次サマリ表に
  // 不足していた3項目を追加。
  // 実質粗利率(当月、%)は「実質粗利益(=grossProfit) ÷ 派遣売上 × 100」で、既存のgrossMarginRate
  // (上記、22章タスク2で追加済み)と同一定義のため新規フィールドは追加せず、UI側でそのまま流用する。
  // 有給（日）(当月)も既存のpaidLeaveDays(上記)をそのまま使う。
  // 1人当たり有給日数(当月) = paidLeaveDays ÷ staffCount。FiscalYearSummary.avgPaidLeaveDaysPerStaff
  // (全期間版)の月次分解。スタッフ人数が0の月は0とする。
  avgPaidLeaveDaysPerStaff: number;

  // ★2026-09-25追加(はまさんの確認済み定義): 交通費(税抜)。派遣先企業へ交通費を請求する際、
  // 税抜きで計算してから請求小計に合算し消費税を乗せて請求する、という運用上の金額。
  // 必ずどちらかのスタッフ別実額(相手企業負担額そのもの、自社負担額そのもの、またはそのいずれかを
  // 1.1で割った額。四捨五入により1円の誤差が生じることがある)と一致するが、このアプリが持つ
  // どのデータからも算出できない外部由来の値のため(上記コメント・MonthlyCalculationTable.tsx/
  // FiscalYearAnalytics.tsxの既存コメント参照)、TransportExTaxOverrideRow(3社共通の月次手入力
  // 上書き値、monthlyData.ts参照)がある月のみ値を持つ。無い月はundefined(=「不明」表示)。
  // ★3社共通(2026-09-28、定義は会社ごとに異なる。CLAUDE.md参照)。月次粗利明細一覧(個別契約行)の同名列には反映しない(月単位の値のため、
  // 決算期集計の月次サマリ・年間合計にのみ反映するスコープとした)。
  transportExTax?: number;
}

// 得意先別順位
export interface ClientRanking {
  clientCode: string;
  clientName: string;
  totalSales: number;
  totalGrossProfit: number;
  grossMarginRate: number;   // 実額ベースの粗利率(=totalGrossProfit/totalSales)。参考値。
  staffCount: number;

  // ★2026-08-27追加(22章タスク3)。クライアント別ランキング・トレンドは、休業手当・有給取得等の
  // 影響でブレの大きい実質粗利率(grossMarginRate)ではなく、契約単価の単純合計から算出する
  // 名目粗利率(大阪人材集計シート方式。FiscalYearSummary.nominalGrossMarginRateと同一定義)を
  // 基準に使う(運用者確認・21-5章参照)。
  nominalGrossMarginRate: number;
  nominalGrossMarginRateDataAvailable: boolean; // 請求書印刷CSV等の単価データが1件も無い場合false
  // クライアント別・月次の名目粗利率推移(トレンド表示用)
  monthlyNominalMarginTrend: { month: string; nominalGrossMarginRate: number; dataAvailable: boolean }[];
}

// Power Query Mコード対応参照型
export interface MCodeMapping {
  stepName: string;
  mCodeSnippet: string;
  typescriptEquivalent: string;
  explanation: string;
}
