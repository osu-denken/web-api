import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { AccountRepository } from "../src/util/service/accounts-d1";
import { MemberRepository } from "../src/util/service/members-d1";
import { Role } from "../src/util/permission";
import { normalizeStudentId } from "../src/util/member";

const APPROVER_ID = "s99z900";
const TARGET_IDS = ["s99z901", "s99z902", "s99z903", "s99z904", "s99z905", "s99z906", "s99z907", "s99z908"];
const DOMAIN = "ge.osaka-sandai.ac.jp";
const emailFor = (studentId: string) => `${studentId}@${DOMAIN}`;

const members = new MemberRepository(env.DB);
const accounts = new AccountRepository(env.DB);

const createAccountInvite = (studentId: string) => accounts.createInvite({
    tokenHash: `test-hash-${studentId}`,
    email: emailFor(studentId),
    name: "Test invite",
    permBits: 0,
    createdBy: "test-admin",
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString()
});

const ensureTestSchema = async () => {
    await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS members (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            student_id TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL UNIQUE,
            local_id TEXT UNIQUE,
            name TEXT NOT NULL,
            furigana TEXT,
            tel TEXT,
            status TEXT NOT NULL DEFAULT 'pre-active'
                CHECK (status IN ('pre-active', 'active', 'withdrawn', 'graduated', 'rejected')),
            role_bits INTEGER NOT NULL DEFAULT 0,
            perm_bits INTEGER NOT NULL DEFAULT 0,
            join_date TEXT,
            leave_date TEXT,
            approved_by INTEGER REFERENCES members(id),
            approved_at TEXT,
            custom_data TEXT NOT NULL DEFAULT '{}'
        )
    `).run();

    await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS accounts (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            firebase_uid TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL UNIQUE COLLATE NOCASE,
            name TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
            perm_bits INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        )
    `).run();

    await env.DB.prepare(`
        CREATE TABLE IF NOT EXISTS account_invites (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            token_hash TEXT NOT NULL UNIQUE,
            email TEXT NOT NULL COLLATE NOCASE,
            name TEXT NOT NULL,
            perm_bits INTEGER NOT NULL DEFAULT 0,
            created_by TEXT NOT NULL,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
            expires_at TEXT NOT NULL,
            accepted_at TEXT
        )
    `).run();
};

beforeEach(async () => {
    await ensureTestSchema();
    const emails = [APPROVER_ID, ...TARGET_IDS].map(emailFor);
    const placeholders = emails.map(() => "?").join(", ");

    await env.DB.prepare(`DELETE FROM account_invites WHERE email IN (${placeholders})`).bind(...emails).run();
    await env.DB.prepare(`DELETE FROM accounts WHERE email IN (${placeholders})`).bind(...emails).run();
    await env.DB.prepare(
        `DELETE FROM members WHERE student_id IN (${TARGET_IDS.map(() => "?").join(", ")})`
    ).bind(...TARGET_IDS.map(normalizeStudentId)).run();
    await env.DB.prepare("DELETE FROM members WHERE student_id = ?").bind(APPROVER_ID).run();

    await env.DB.prepare(
        `INSERT INTO members (student_id, email, name, status, role_bits, perm_bits, custom_data)
         VALUES (?, ?, ?, 'active', ?, 0, '{}')`
    ).bind(normalizeStudentId(APPROVER_ID), emailFor(APPROVER_ID), "Test approver", Role.Leader).run();
});

describe("member and external-account repository boundaries", () => {
    it("creates a roster member without linking a Firebase account", async () => {
        const id = await members.createActive({
            studentId: TARGET_IDS[0],
            email: emailFor(TARGET_IDS[0]),
            name: "Test member",
            furigana: "てすと",
            approvedBy: (await members.findByStudentId(APPROVER_ID))!.id,
            joinDate: "2026-04-01"
        });

        const created = await members.requireById(id);
        expect(created.studentId).toBe("99Z901");
        expect(created.email).toBe(emailFor(TARGET_IDS[0]));
        expect(created.status).toBe("active");
        expect(created.roleBits).toBe(Role.Member);
        expect(created.localId).toBeNull();
        expect(created.approvedBy).not.toBeNull();
    });

    it("does not create a roster member when an external account owns the email", async () => {
        await env.DB.prepare(
            "INSERT INTO accounts (firebase_uid, email, name, created_by) VALUES (?, ?, ?, ?)"
        ).bind("test-firebase-uid-1", emailFor(TARGET_IDS[1]), "External account", "test-admin").run();

        await expect(members.createActive({
            studentId: TARGET_IDS[1],
            email: emailFor(TARGET_IDS[1]),
            name: "Collision",
            furigana: null,
            approvedBy: (await members.findByStudentId(APPROVER_ID))!.id,
            joinDate: "2026-04-01"
        })).rejects.toThrow("already assigned");
        expect(await members.findByStudentId(TARGET_IDS[1])).toBeNull();
    });

    it("does not create a roster member while an external invitation is pending", async () => {
        await createAccountInvite(TARGET_IDS[2]);

        await expect(members.createActive({
            studentId: TARGET_IDS[2],
            email: emailFor(TARGET_IDS[2]),
            name: "Collision",
            furigana: null,
            approvedBy: (await members.findByStudentId(APPROVER_ID))!.id,
            joinDate: "2026-04-01"
        })).rejects.toThrow("already assigned");
        expect(await members.findByStudentId(TARGET_IDS[2])).toBeNull();
    });

    it("rejects external invitations for roster members, accounts, and pending invitations", async () => {
        await members.createActive({
            studentId: TARGET_IDS[3],
            email: emailFor(TARGET_IDS[3]),
            name: "Roster member",
            furigana: null,
            approvedBy: (await members.findByStudentId(APPROVER_ID))!.id,
            joinDate: "2026-04-01"
        });
        await env.DB.prepare(
            "INSERT INTO accounts (firebase_uid, email, name, created_by) VALUES (?, ?, ?, ?)"
        ).bind("test-firebase-uid-2", emailFor(TARGET_IDS[4]), "Existing account", "test-admin").run();
        await createAccountInvite(TARGET_IDS[5]);

        for (const studentId of TARGET_IDS.slice(3, 6)) {
            await expect(createAccountInvite(studentId)).rejects.toThrow("already uses this email");
        }
    });

    it("does not create provisional members for external accounts or pending external invitations", async () => {
        const externalStudentId = TARGET_IDS[6];
        const invitedStudentId = TARGET_IDS[7];
        await env.DB.prepare(
            "INSERT INTO accounts (firebase_uid, email, name, created_by) VALUES (?, ?, ?, ?)"
        ).bind("test-firebase-uid-preactive", emailFor(externalStudentId), "External account", "test-admin").run();
        await createAccountInvite(invitedStudentId);

        for (const studentId of [externalStudentId, invitedStudentId]) {
            await expect(members.createPreActive({
                studentId,
                email: emailFor(studentId),
                name: "Provisional collision",
                furigana: null,
                tel: null,
                localId: `firebase-${studentId}`,
                customData: {}
            })).rejects.toThrow("reserved for an external account");
            expect(await members.findByStudentId(studentId)).toBeNull();
        }
    });

    it("does not accept an external invitation after the same email enters the roster", async () => {
        const studentId = TARGET_IDS[6];
        await members.createActive({
            studentId,
            email: emailFor(studentId),
            name: "Roster member",
            furigana: null,
            approvedBy: (await members.findByStudentId(APPROVER_ID))!.id,
            joinDate: "2026-04-01"
        });
        // 旧データや過去バージョンとの競合を再現するため、通常の招待APIを通さず
        // 「招待発行後に同じメールが名簿へ登録された」状態をテスト用DBに作る。
        const tokenHash = `legacy-test-hash-${studentId}`;
        await env.DB.prepare(
            "INSERT INTO account_invites (token_hash, email, name, perm_bits, created_by, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).bind(
            tokenHash, emailFor(studentId), "Legacy invitation", 0, "test-admin",
            new Date(Date.now() + 60 * 60 * 1000).toISOString()
        ).run();

        await expect(accounts.acceptInvite(
            tokenHash,
            `firebase-${studentId}`,
            emailFor(studentId)
        )).rejects.toThrow("email belongs to a roster member");
        expect(await accounts.findByEmail(emailFor(studentId))).toBeNull();
    });

    it("lists active invitations without exposing token material and cancels only pending invitations", async () => {
        await createAccountInvite(TARGET_IDS[5]);

        const invites = await accounts.listPendingInvites();
        const invite = invites.find(item => item.email === emailFor(TARGET_IDS[5]));
        expect(invite).toBeDefined();
        expect(invite?.createdAt).toBeTruthy();
        expect(invite?.expiresAt).toBeTruthy();
        expect(invite && "tokenHash" in invite).toBe(false);

        expect(await accounts.deleteInvite(invite!.id)).toBe(true);
        expect(await accounts.deleteInvite(invite!.id)).toBe(false);
    });
});
