import { HttpError } from "../HttpError";

export interface Account {
    id: number;
    firebaseUid: string;
    email: string;
    name: string;
    status: "active" | "disabled";
    permBits: number;
    createdBy: string;
    createdAt: string;
}

export interface AccountInvite {
    id: number;
    email: string;
    name: string;
    permBits: number;
    createdBy: string;
    expiresAt: string;
    createdAt: string;
}

interface AccountRow {
    id: number;
    firebase_uid: string;
    email: string;
    name: string;
    status: "active" | "disabled";
    perm_bits: number;
    created_by: string;
    created_at: string;
}

interface InviteRow {
    id: number;
    email: string;
    name: string;
    perm_bits: number;
    created_by: string;
    expires_at: string;
    created_at: string;
}

const toAccount = (row: AccountRow): Account => ({
    id: row.id,
    firebaseUid: row.firebase_uid,
    email: row.email,
    name: row.name,
    status: row.status,
    permBits: row.perm_bits,
    createdBy: row.created_by,
    createdAt: row.created_at
});

export class AccountRepository {
    private db: D1Database;

    public constructor(db: D1Database) {
        this.db = db;
    }

    public async findByLocalId(localId: string): Promise<Account | null> {
        const row = await this.db.prepare(
            "SELECT * FROM accounts WHERE firebase_uid = ?"
        ).bind(localId).first<AccountRow>();
        return row ? toAccount(row) : null;
    }

    public async findByEmail(email: string): Promise<Account | null> {
        const row = await this.db.prepare(
            "SELECT * FROM accounts WHERE email = ? COLLATE NOCASE"
        ).bind(email.trim().toLowerCase()).first<AccountRow>();
        return row ? toAccount(row) : null;
    }

    public async list(): Promise<Account[]> {
        const { results } = await this.db.prepare(
            "SELECT * FROM accounts ORDER BY created_at DESC, id DESC"
        ).all<AccountRow>();
        return results.map(toAccount);
    }

    /** 有効期限内で未受諾の招待を管理画面向けに一覧する。トークンのハッシュは返さない。 */
    public async listPendingInvites(): Promise<AccountInvite[]> {
        const now = new Date().toISOString();
        const { results } = await this.db.prepare(
            "SELECT id, email, name, perm_bits, created_by, created_at, expires_at FROM account_invites WHERE accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC, id DESC"
        ).bind(now).all<InviteRow>();
        return results.map(row => ({
            id: row.id, email: row.email, name: row.name, permBits: row.perm_bits,
            createdBy: row.created_by, createdAt: row.created_at, expiresAt: row.expires_at
        }));
    }

    /** 同じメールアドレスに対する有効な未受諾招待を確認する。 */
    public async findPendingInviteByEmail(email: string): Promise<AccountInvite | null> {
        const row = await this.db.prepare(
            "SELECT id, email, name, perm_bits, created_by, created_at, expires_at FROM account_invites WHERE email = ? COLLATE NOCASE AND accepted_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1"
        ).bind(email.trim().toLowerCase(), new Date().toISOString()).first<InviteRow>();
        return row ? {
            id: row.id, email: row.email, name: row.name, permBits: row.perm_bits,
            createdBy: row.created_by, createdAt: row.created_at, expiresAt: row.expires_at
        } : null;
    }

    public async findInvite(tokenHash: string): Promise<AccountInvite | null> {
        const row = await this.db.prepare(
            "SELECT id, email, name, perm_bits, created_by, created_at, expires_at FROM account_invites WHERE token_hash = ? AND accepted_at IS NULL AND expires_at > ?"
        ).bind(tokenHash, new Date().toISOString()).first<InviteRow>();
        return row ? {
            id: row.id,
            email: row.email,
            name: row.name,
            permBits: row.perm_bits,
            createdBy: row.created_by,
            createdAt: row.created_at,
            expiresAt: row.expires_at
        } : null;
    }

    public async createInvite(input: {
        tokenHash: string;
        email: string;
        name: string;
        permBits: number;
        createdBy: string;
        expiresAt: string;
    }): Promise<void> {
        const email = input.email.trim().toLowerCase();
        const now = new Date().toISOString();
        // 事前確認だけに頼らず、名簿・既存アカウント・有効な招待との重複をINSERT条件でも防ぐ。
        const result = await this.db.prepare(
            `INSERT INTO account_invites (token_hash, email, name, perm_bits, created_by, expires_at)
             SELECT ?, ?, ?, ?, ?, ?
             WHERE NOT EXISTS (SELECT 1 FROM members WHERE email = ? COLLATE NOCASE)
               AND NOT EXISTS (SELECT 1 FROM accounts WHERE email = ? COLLATE NOCASE)
               AND NOT EXISTS (
                   SELECT 1 FROM account_invites
                   WHERE email = ? COLLATE NOCASE
                     AND accepted_at IS NULL
                     AND expires_at > ?
               )`
        ).bind(
            input.tokenHash, email, input.name, input.permBits, input.createdBy, input.expiresAt,
            email, email, email, now
        ).run();

        if (!result.meta.changes)
            throw HttpError.createBadRequest("An account, roster member, or pending invitation already uses this email address");
    }

    public async acceptInvite(tokenHash: string, firebaseUid: string, email: string): Promise<Account> {
        const invite = await this.findInvite(tokenHash);
        if (!invite) throw HttpError.createBadRequest("Invitation is invalid or expired");
        if (invite.email.toLowerCase() !== email.toLowerCase())
            throw HttpError.createForbidden("This invitation belongs to another email address");

        const normalizedEmail = invite.email.trim().toLowerCase();
        const now = new Date().toISOString();
        const result = await this.db.batch([
            this.db.prepare(
                `INSERT INTO accounts (firebase_uid, email, name, perm_bits, created_by)
                 SELECT ?, ?, ?, ?, ?
                 WHERE EXISTS (
                     SELECT 1 FROM account_invites
                     WHERE token_hash = ?
                       AND email = ? COLLATE NOCASE
                       AND accepted_at IS NULL
                       AND expires_at > ?
                 )
                   AND NOT EXISTS (
                       SELECT 1 FROM members WHERE email = ? COLLATE NOCASE
                   )`
            ).bind(
                firebaseUid, normalizedEmail, invite.name, invite.permBits, invite.createdBy,
                tokenHash, normalizedEmail, now, normalizedEmail
            ),
            this.db.prepare(
                `UPDATE account_invites SET accepted_at = ?
                 WHERE token_hash = ?
                   AND email = ? COLLATE NOCASE
                   AND accepted_at IS NULL
                   AND EXISTS (
                       SELECT 1 FROM accounts WHERE firebase_uid = ? AND email = ? COLLATE NOCASE
                   )`
            ).bind(now, tokenHash, normalizedEmail, firebaseUid, normalizedEmail)
        ]);

        if (!result[0]?.meta?.changes || !result[1]?.meta?.changes)
            throw HttpError.createBadRequest("Invitation is no longer valid or the email belongs to a roster member");

        const account = await this.findByLocalId(firebaseUid);
        if (!account) throw HttpError.createInternalServerError("Account was not created");
        return account;
    }

    public async update(id: number, patch: { name?: string; permBits?: number; status?: "active" | "disabled" }): Promise<void> {
        const columns: [keyof typeof patch, string][] = [
            ["name", "name"], ["permBits", "perm_bits"], ["status", "status"]
        ];
        const assignments: string[] = [];
        const values: unknown[] = [];
        for (const [key, column] of columns) {
            if (patch[key] === undefined) continue;
            assignments.push(`${column} = ?`);
            values.push(patch[key]);
        }
        if (!assignments.length) return;
        await this.db.prepare(`UPDATE accounts SET ${assignments.join(", ")} WHERE id = ?`)
            .bind(...values, id).run();
    }

    public async deleteInvite(id: number): Promise<boolean> {
        const result = await this.db.prepare("DELETE FROM account_invites WHERE id = ? AND accepted_at IS NULL")
            .bind(id).run();
        return Boolean(result.meta.changes);
    }
}
