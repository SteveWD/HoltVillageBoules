export type WorkerEnv = Env & {
  PASSWORD_PEPPER?: string;
  SHEETS_WEBHOOK_URL?: string;
  SHEETS_SYNC_SECRET?: string;
};
