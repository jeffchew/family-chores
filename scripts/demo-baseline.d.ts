export declare const DEFAULT_DEMO_TIME_ZONE: string;
export declare const DEMO_CLEAR_TABLES: string[];
export declare const DEMO_INVARIANTS_SQL: string;
export declare function localYmd(now?: Date, timeZone?: string): string;
export declare function mondayOfWeek(ymd: string): string;
export declare function buildDemoBaselineSql(opts?: {
  now?: Date;
  anchorDate?: string;
  timeZone?: string;
  includeClear?: boolean;
}): { sql: string; baselineDate: string; todayYmd: string };
