export interface RecentBookset {
  id: number;
  name: string;
  period: string;
  status: "open" | "closed";
  lastOpenedAt: string;
}

export type UserRole = "admin" | "supervisor" | "bookkeeper";

export type PermissionCode =
  | "create_supervisor"
  | "update_supervisor"
  | "delete_supervisor"
  | "create_bookkeeper"
  | "update_bookkeeper"
  | "delete_bookkeeper"
  | "create_voucher"
  | "update_voucher"
  | "query_voucher"
  | "delete_voucher";

export interface PermissionDefinition {
  code: PermissionCode;
  name: string;
  description: string;
}

export interface UserSummary {
  userId: number;
  userName: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  managedByUserId: number | null;
  permissions: PermissionCode[];
  createdAt: string;
}

export interface SecurityQuestionInput {
  question: string;
  answer: string;
}

export interface SecurityQuestionView {
  ordinal: number;
  question: string;
}

export interface InitSystemPayload {
  dbStoragePath: string;
  adminUserName: string;
  adminPassword: string;
  securityQuestions: SecurityQuestionInput[];
}

export interface LoginPayload {
  userName: string;
  password: string;
}

export interface LoginResult {
  ok: boolean;
  message: string;
  remainingAttempts: number;
}

export interface RecoverAccountPayload {
  answers: string[];
  newPassword: string;
}

export interface RecoverAccountResult {
  ok: boolean;
  message: string;
  userName?: string;
}

export interface ChangeOwnPasswordPayload {
  oldPassword: string;
  newPassword: string;
}

export interface OperationResult {
  ok: boolean;
  message: string;
}

export interface AuthSession {
  isAuthenticated: boolean;
  userId: number | null;
  userName: string;
  displayName: string;
  role: UserRole | null;
  permissions: PermissionCode[];
}

export interface CreateUserPayload {
  userName: string;
  displayName: string;
  role: Exclude<UserRole, "admin">;
  password: string;
  permissions: PermissionCode[];
}

export interface UpdateUserPayload {
  userId: number;
  displayName?: string;
  isActive?: boolean;
  permissions?: PermissionCode[];
  password?: string;
}

export interface DeleteUserPayload {
  userId: number;
}

export interface TodoItem {
  id: string;
  title: string;
  priority: "low" | "medium" | "high";
}

export interface AppShellState {
  appName: string;
  version: string;
  hasOpenedBookset: boolean;
  activeBooksetId: number | null;
  activeBooksetLabel: string;
  currentAccountingPeriod: CurrentAccountingPeriod | null;
  todoItems: TodoItem[];
}

export interface CurrentAccountingPeriod {
  date: string;
  year: number;
  periodNo: number;
  startDate: string;
  endDate: string;
  status: "open" | "closed";
}

export interface BooksetSummary {
  id: number;
  name: string;
  fiscalPeriod: string;
  filePath: string;
  status: "open" | "closed";
  createdAt: string;
  lastOpenedAt: string | null;
}

export interface CreateBooksetPayload {
  name: string;
  bookCode: string;
  accountingStandard: "ASBE_2006" | "SBE_2011";
  fiscalYear: number;
  fiscalPeriodNo: number;
  baseCurrency: string;
}

export interface FiscalPeriodSetting {
  year: number;
  periodNo: number;
  startDate: string;
  endDate: string;
  status: "open" | "closed";
  used: boolean;
}

export interface BooksetSettings {
  identity: {
    bookCode: string;
    companyName: string;
    contact: string;
    address: string;
    taxId: string;
    bankAccounts: string[];
    accountingStandard: "ASBE_2006" | "SBE_2011";
    fiscalYear: number;
    fiscalPeriodNo: number;
    baseCurrency: string;
  };
  periods: {
    fiscalYearStartDate: string;
    periodDays: number;
    periodsPerYear: number;
    automaticNewYear: boolean;
    years: number[];
    items: FiscalPeriodSetting[];
  };
  accountStructure: {
    levels: number;
    codeLengths: number[];
    firstMonthClosed: boolean;
    indentStyle: string;
  };
  businessRules: {
    checkCashDeficit: boolean;
  };
  closingAndLedger: {
    requireReviewedBeforeClose: boolean;
    sameBalanceDirection: boolean;
  };
  backup: {
    path: string;
    frequencyDays: number;
    time: string;
    lastBackupAt: string;
  };
}

export interface SaveBooksetSettingsPayload extends Omit<BooksetSettings, "periods"> {
  periods: Omit<BooksetSettings["periods"], "years" | "items">;
}

export interface UpdateFiscalPeriodPayload {
  year: number;
  periodNo: number;
  startDate: string;
  endDate: string;
}

export interface OpenBooksetByIdPayload {
  booksetId: number;
}

export interface ImportBooksetPackagePayload {
  packagePath: string;
  targetDirectory: string;
}

export interface ExportBooksetPackagePayload {
  booksetId: number;
  destinationPath: string;
}

export interface BackupBooksetPayload {
  destinationPath: string;
}

export interface RestoreBooksetBackupPayload {
  booksetId: number;
  packagePath: string;
}

export type VoucherStatus = "draft" | "posted";

export interface VoucherLineInput {
  lineNo: number;
  summary: string;
  accountCode: string;
  accountName: string;
  detail: string;
  detailAccountCode?: string;
  debit: number;
  credit: number;
}

export interface VoucherAttachmentInput {
  fileName: string;
  filePath: string;
}

export interface VoucherInput {
  voucherId?: number;
  voucherDate: string;
  voucherNo?: number;
  lines: VoucherLineInput[];
  attachments: VoucherAttachmentInput[];
  attachmentCount?: number;
}

export interface VoucherRecord {
  voucherId: number;
  voucherDate: string;
  voucherNo: number;
  status: VoucherStatus;
  amount: number;
  lines: VoucherLineInput[];
  attachments: VoucherAttachmentInput[];
  attachmentCount: number;
  periodClosed: boolean;
  isCurrentPeriod: boolean;
  isPastPeriod: boolean;
}

export interface VoucherSearchPayload {
  dateFrom?: string;
  dateTo?: string;
  month?: string;
  voucherNoFrom?: number;
  voucherNoTo?: number;
  keyword?: string;
  status?: VoucherStatus;
}

export interface VoucherSearchResult {
  booksetId: number;
  records: VoucherRecord[];
}

export interface VoucherOrderEntry {
  voucherId: number;
  voucherDate: string;
  voucherNo: number;
}

export interface VoucherReorderPayload {
  booksetId: number;
  first: VoucherOrderEntry;
  second: VoucherOrderEntry;
}

export type VoucherExportOptions = { showAttachmentCount: boolean; blankAttachmentCount: boolean } & (
  | { format: "xlsx"; layout: "list" | "voucher" }
  | { format: "pdf" });

export interface VoucherAccountOption {
  accountCode: string;
  accountName: string;
  allowsManualDetail: boolean;
  requiresAttachment: boolean;
  detailOptions: string[];
  detailSuggestions: string[];
}

export interface BookkeepingPayload {
  voucherIds: number[];
}

export interface VoucherBatchDeletePayload extends BookkeepingPayload {
  booksetId: number;
}

export type CarryForwardKind = "custom" | "cogs" | "profit-loss";

export interface CarryForwardBalanceRow {
  id: string;
  accountCode: string;
  rootCode: string;
  rootName: string;
  category: AccountCategory;
  detail: string;
  level: number;
  balance: number;
  isTotal: boolean;
}

export interface CarryForwardAccount {
  code: string;
  name: string;
  category: AccountCategory;
  rows: CarryForwardBalanceRow[];
}

export interface CarryForwardAccountsResult {
  accounts: CarryForwardAccount[];
}

export interface GenerateCarryForwardPayload {
  kind: CarryForwardKind;
  year: number;
  periodNo: number;
  sourceRowIds: string[];
  targetRowId: string;
  summary: string;
}

export interface CarryForwardMutationResult extends OperationResult {
  voucherIds: number[];
}

export type AccountCategory = "资产" | "负债" | "共同" | "所有者权益" | "成本" | "损益";
export type AccountDirection = "借" | "贷" | "借或贷";

export interface ChartAccount {
  code: string;
  name: string;
  category: AccountCategory;
  direction: AccountDirection;
  parentCode: string | null;
  level: number;
  used: boolean;
}

export interface ChartAccountInput {
  parentCode: string;
  code: string;
  name: string;
  category: AccountCategory;
  direction: AccountDirection;
}

export interface UnmappedDetail {
  rootCode: string;
  rootName: string;
  detail: string;
  count: number;
}

export interface PeriodKey {
  year: number;
  periodNo: number;
}

export interface PeriodRange {
  from: PeriodKey;
  to: PeriodKey;
}

export interface ReportQueryRow {
  booksetId: number;
  kind: "balance-sheet" | "income" | "cashflow";
  range: PeriodRange;
  number: string;
  savedAt: string | null;
  status: "draft" | "final";
  revision: number;
}

export interface ReportBatchExportOptions {
  formats: Array<"pdf" | "xlsx">;
  destination: "single" | "directory" | "zip";
}

export type LedgerKind = "general" | "subsidiary" | "journal" | "trial-balance";

export type CashierJournal = "cash" | "bank";

export interface LedgerQuery {
  kind: LedgerKind;
  from: PeriodKey;
  to: PeriodKey;
  accountCode?: string;
  rootsOnly?: boolean;
  includeUnposted?: boolean;
  cashierJournal?: CashierJournal;
  closingReport?: "trial-balance" | "account-balance" | "account-summary";
}

export interface LedgerRow {
  kind: "opening" | "entry" | "period" | "year";
  date: string;
  voucherNo: string;
  voucherId?: number;
  summary: string;
  debit: number;
  credit: number;
  direction: "借" | "贷" | "平";
  balance: number;
  unposted?: boolean;
  unpostedVoucherNos?: number[];
}

export interface TrialBalanceRow {
  code: string;
  name: string;
  category: AccountCategory;
  level: number;
  openingDebit: number;
  openingCredit: number;
  debit: number;
  credit: number;
  closingDebit: number;
  closingCredit: number;
  unposted?: boolean;
  unpostedMovement?: boolean;
}

export interface LedgerResult {
  kind: LedgerKind;
  account?: ChartAccount;
  rows: LedgerRow[];
  balances: TrialBalanceRow[];
}

export interface ContactPeriodBalance {
  openingBalance: number;
  openingDirection: "借" | "贷" | "平";
  debit: number;
  credit: number;
  closingBalance: number;
  direction: "借" | "贷" | "平";
}

export interface ContactBalanceResult {
  periods: PeriodKey[];
  rows: Array<{
    code: string;
    name: string;
    balances: ContactPeriodBalance[];
  }>;
}

export type PrepaymentResult = ContactBalanceResult;
export type PrepaymentPeriodBalance = ContactPeriodBalance;

export type LedgerExportFormat = "pdf" | "xlsx" | "csv";

export interface BookkeepingResult extends OperationResult {
  affectedCount: number;
}

export interface VoucherMutationResult extends OperationResult {
  voucherId?: number;
}

export interface BooksetOperationResult {
  ok: boolean;
  message: string;
  bookset?: BooksetSummary;
}

export interface SystemEntryState {
  hasDatabase: boolean;
  mode: "init" | "login";
  initialized: boolean;
}

export interface OpenAccountancyApi {
  ping: () => Promise<string>;
  getSystemEntryState: () => Promise<SystemEntryState>;
  initSystem: (payload: InitSystemPayload) => Promise<{ ok: boolean; message: string }>;
  login: (payload: LoginPayload) => Promise<LoginResult>;
  logout: () => Promise<void>;
  getAuthSession: () => Promise<AuthSession>;
  getRecoverSecurityQuestions: () => Promise<SecurityQuestionView[]>;
  recoverAccount: (payload: RecoverAccountPayload) => Promise<RecoverAccountResult>;
  changeOwnPassword: (payload: ChangeOwnPasswordPayload) => Promise<OperationResult>;
  getPermissionDefinitions: () => Promise<PermissionDefinition[]>;
  listUsers: () => Promise<UserSummary[]>;
  createUser: (payload: CreateUserPayload) => Promise<{ ok: boolean; message: string }>;
  updateUser: (payload: UpdateUserPayload) => Promise<{ ok: boolean; message: string }>;
  deleteUser: (payload: DeleteUserPayload) => Promise<{ ok: boolean; message: string }>;
  getShellState: () => Promise<AppShellState>;
  selectAccountingDate: (date: string) => Promise<OperationResult>;
  listBooksets: () => Promise<BooksetSummary[]>;
  createBookset: (payload: CreateBooksetPayload) => Promise<BooksetOperationResult>;
  getBooksetSettings: () => Promise<BooksetSettings | null>;
  saveBooksetSettings: (payload: SaveBooksetSettingsPayload) => Promise<OperationResult>;
  updateFiscalPeriod: (payload: UpdateFiscalPeriodPayload) => Promise<OperationResult>;
  addFiscalYear: (year: number) => Promise<OperationResult>;
  closeFiscalPeriod: (year: number, periodNo: number) => Promise<OperationResult>;
  reinitializeBookset: () => Promise<OperationResult>;
  openBookset: (payload: OpenBooksetByIdPayload) => Promise<BooksetOperationResult>;
  closeBookset: () => Promise<BooksetOperationResult>;
  importBooksetPackage: (payload: ImportBooksetPackagePayload) => Promise<BooksetOperationResult>;
  exportBooksetPackage: (payload: ExportBooksetPackagePayload) => Promise<BooksetOperationResult>;
  backupBookset: (payload: BackupBooksetPayload) => Promise<BooksetOperationResult>;
  restoreBooksetBackup: (payload: RestoreBooksetBackupPayload) => Promise<BooksetOperationResult>;
  pickDirectory: () => Promise<string | null>;
  pickPackageFile: () => Promise<string | null>;
  pickPackageSavePath: (defaultFileName: string) => Promise<string | null>;
  getRecentBooksets: () => Promise<RecentBookset[]>;
  listChartAccounts: () => Promise<ChartAccount[]>;
  saveChartAccount: (input: ChartAccountInput, originalCode?: string) => Promise<OperationResult>;
  createAccountForVoucherDetail: (rootCode: string, detail: string, input: ChartAccountInput, voucherIds: number[]) => Promise<OperationResult>;
  createFlatAccountForVoucherDetail: (rootCode: string, detail: string, voucherIds: number[]) => Promise<OperationResult>;
  deleteChartAccount: (code: string) => Promise<OperationResult>;
  listUnmappedDetails: (voucherIds?: number[]) => Promise<UnmappedDetail[]>;
  assignVoucherDetailAccount: (rootCode: string, detail: string, accountCode: string, voucherIds: number[]) => Promise<OperationResult>;
  queryLedger: (query: LedgerQuery) => Promise<LedgerResult>;
  queryPrepayments: (from: PeriodKey, to: PeriodKey) => Promise<PrepaymentResult>;
  queryAdvanceReceipts: (from: PeriodKey, to: PeriodKey) => Promise<ContactBalanceResult>;
  queryReports: (booksetId: number, range: PeriodRange) => Promise<ReportQueryRow[]>;
  deleteReport: (report: ReportQueryRow) => Promise<void>;
  renameReport: (report: ReportQueryRow, number: string) => Promise<ReportQueryRow>;
  finalizeReport: (report: ReportQueryRow) => Promise<ReportQueryRow>;
  exportReports: (reports: ReportQueryRow[], options: ReportBatchExportOptions) => Promise<OperationResult>;
  getBalanceSheet: (period: PeriodKey) => Promise<import("./balanceSheet").BalanceSheetReport | null>;
  createBalanceSheet: (period: PeriodKey) => Promise<import("./balanceSheet").BalanceSheetReport>;
  saveBalanceSheet: (report: import("./balanceSheet").BalanceSheetReport, final: boolean, reopen?: boolean) =>
    { ok: boolean; message: string; report?: import("./balanceSheet").BalanceSheetReport };
  reopenBalanceSheet: (report: import("./balanceSheet").BalanceSheetReport) => Promise<import("./balanceSheet").BalanceSheetReport>;
  getFlowStatement: (kind: import("./flowStatements").FlowStatementKind, period: PeriodRange) => Promise<import("./flowStatements").FlowStatementReport | null>;
  getFlowStatementInterestAccountMappings: () => Promise<import("./flowStatements").FlowStatementInterestAccountMappings>;
  saveFlowStatementInterestAccountMapping: (itemId: import("./flowStatements").FlowStatementInterestAccountId, accountCode: string) => Promise<void>;
  createFlowStatement: (kind: import("./flowStatements").FlowStatementKind, period: PeriodRange,
    interestMappings?: import("./flowStatements").FlowStatementInterestAccountMappings, previousRange?: PeriodRange) =>
    Promise<import("./flowStatements").FlowStatementReport>;
  saveFlowStatement: (report: import("./flowStatements").FlowStatementReport, final: boolean, reopen?: boolean) =>
    { ok: boolean; message: string; report?: import("./flowStatements").FlowStatementReport };
  reopenFlowStatement: (report: import("./flowStatements").FlowStatementReport) => Promise<import("./flowStatements").FlowStatementReport>;
  exportFlowStatement: (report: import("./flowStatements").FlowStatementReport, period: PeriodRange, format: "pdf" | "xlsx") => Promise<OperationResult>;
  exportBalanceSheet: (report: import("./balanceSheet").BalanceSheetReport, period: PeriodRange, format: "pdf" | "xlsx") => Promise<OperationResult>;
  getCarryForwardAccounts: (year: number, periodNo: number) => Promise<CarryForwardAccountsResult>;
  generateCarryForwardVouchers: (payload: GenerateCarryForwardPayload) => Promise<CarryForwardMutationResult>;
  exportLedger: (query: LedgerQuery, format: LedgerExportFormat) => Promise<OperationResult>;
  listVoucherAccounts: (keyword?: string) => Promise<VoucherAccountOption[]>;
  getVoucherDetailSuggestions: (accountCode: string) => Promise<string[]>;
  pickVoucherAttachments: () => Promise<VoucherAttachmentInput[]>;
  searchVouchers: (payload: VoucherSearchPayload) => Promise<VoucherRecord[]>;
  searchVouchersWithBookset: (payload: VoucherSearchPayload) => Promise<VoucherSearchResult>;
  reorderVouchers: (payload: VoucherReorderPayload) => Promise<OperationResult>;
  getVoucher: (voucherId: number) => Promise<VoucherRecord | null>;
  exportVouchers: (voucherIds: number[], options: VoucherExportOptions) => Promise<OperationResult>;
  saveVoucher: (payload: VoucherInput, confirmUnpost?: boolean) => Promise<VoucherMutationResult>;
  deleteVoucher: (voucherId: number, confirmUnpost?: boolean) => Promise<OperationResult>;
  deleteVouchers: (payload: VoucherBatchDeletePayload, confirmUnpost?: boolean) => Promise<BookkeepingResult>;
  postVouchers: (payload: BookkeepingPayload) => Promise<BookkeepingResult>;
  unpostVouchers: (payload: BookkeepingPayload) => Promise<BookkeepingResult>;
}
