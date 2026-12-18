import { DbService } from '../../db/db.service';

/**
 * The bank accounts in the chart of accounts ARE the company's bank accounts. Each one has a bank record (what statements are uploaded to,
 * reconciled against and paid from); this makes sure none is missing. The bank name is the first part of the account's name
 * ("Moniepoint – Operations" is at Moniepoint); the account number is added afterwards. Pass a code to do it for one account.
 */
export async function registerChartBanks(db: DbService, code?: string): Promise<void> {
  await db.query(
    `INSERT INTO bank_accounts (company_id, name, bank_name, account_no, ledger_account_code)
     SELECT a.company_id, a.name, trim(split_part(a.name, ' – ', 1)), NULL, a.code FROM accounts a
      WHERE a.sub_type = 'bank' AND a.active AND ($1::text IS NULL OR a.code = $1)
        AND NOT EXISTS (SELECT 1 FROM bank_accounts b WHERE b.ledger_account_code = a.code)
     ON CONFLICT DO NOTHING`, [code ?? null]);
}
