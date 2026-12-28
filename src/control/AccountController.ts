import { HttpError } from "../util/HttpError";
import { Permission } from "../util/permission";
import { AccountRepository } from "../util/service/accounts-d1";
import { createJsonResponse, generateInviteCode, logInfo, sha256 } from "../util/utils";
import { IController } from "./IController";

/** 部員名簿に属さないアカウントへ付与できる権限。名簿・アカウント管理系は対象外。 */
const ASSIGNABLE_PERMISSIONS =
    Permission.DiscordInviteView |
    Permission.MemberView |
    Permission.BlogEdit |
    Permission.PageEdit |
    Permission.SwitchBotControl |
    Permission.PrivatePostView |
    Permission.ImageUpload |
    Permission.ImageDelete;

interface InviteBody {
    email?: string;
    name?: string;
    permBits?: number;
}

interface UpdateBody {
    id?: number;
    name?: string;
    permBits?: number;
    status?: "active" | "disabled";
}

export class AccountController extends IController {
    public getParentPath(): string {
        return "accounts";
    }

    public constructor(path: string[]) {
        super(path);
        if (path.length < 2) path[1] = "list";
    }

    public route() {
        switch (this.path[1]) {
            case "list": return this.list();
            case "invite": return this.invite();
            case "accept-invite": return this.acceptInvite();
            case "update": return this.update();
            case "cancel-invite": return this.cancelInvite();
        }
        throw HttpError.createNotFound("Endpoint not found");
    }

    private get repository(): AccountRepository {
        if (!this.accounts) throw HttpError.createInternalServerError("Account repository not initialized");
        return this.accounts;
    }

    /** 既存の部員管理権限を持つ幹部だけが、名簿外アカウントを管理できる。 */
    public async list() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        await this.checkAuthAndPermission(Permission.MemberManage);
        const [accounts, invites] = await Promise.all([
            this.repository.list(),
            this.repository.listPendingInvites()
        ]);
        return createJsonResponse({
            success: true,
            accounts: accounts.map(({ id, email, name, status, permBits, createdAt }) =>
                ({ id, email, name, status, permBits, createdAt })),
            invites: invites.map(({ id, email, name, permBits, createdAt, expiresAt }) =>
                ({ id, email, name, permBits, createdAt, expiresAt }))
        });
    }

    /** メールアドレスに結び付いた7日間有効の招待を発行する。 */
    public async invite() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const auth = await this.checkAuthAndPermission(Permission.MemberManage);
        const rawBody = await this.request.json() as unknown;
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))
            throw HttpError.createBadRequest("A JSON object is required");
        const body = rawBody as InviteBody;

        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const name = typeof body.name === "string" ? body.name.trim() : "";
        const permBits = body.permBits === undefined ? 0 : body.permBits;

        if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
            throw HttpError.createBadRequest("A valid email address is required");
        if (!name || name.length > 100)
            throw HttpError.createBadRequest("name is required and must be 100 characters or fewer");
        if (!Number.isSafeInteger(permBits) || (permBits as number) < 0 ||
            ((permBits as number) & ~ASSIGNABLE_PERMISSIONS) !== 0 ||
            (permBits as number) > ASSIGNABLE_PERMISSIONS)
            throw HttpError.createBadRequest("Unknown or non-assignable permission bits");

        const existingMember = await this.members?.findByEmail(email);
        if (existingMember)
            throw HttpError.createBadRequest("This email belongs to a roster member; manage it from member management");
        if (await this.repository.findByEmail(email))
            throw HttpError.createBadRequest("An account already exists for this email address");
        if (await this.repository.findPendingInviteByEmail(email))
            throw HttpError.createBadRequest("An invitation is already pending for this email address");

        const token = generateInviteCode(40);
        const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        await this.repository.createInvite({
            tokenHash: await sha256(token),
            email,
            name,
            permBits: permBits as number,
            createdBy: auth.user.localId,
            expiresAt
        });

        await logInfo(this.request, this.env, "account_invite",
            `Invite account for ${email} by ${auth.user.localId}`);

        return createJsonResponse({ success: true, token, email, name, expiresAt });
    }

    /** 既存の Firebase アカウントで招待を受け取る。メール確認済みかつ招待先と一致する場合のみ許可。 */
    public async acceptInvite() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const user = await this.checkAuth();
        if (!user.email || !user.emailVerified)
            throw HttpError.createForbidden("Verify the invited email address before accepting this invitation");
        const rawBody = await this.request.json() as unknown;
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))
            throw HttpError.createBadRequest("A JSON object is required");
        const { token } = rawBody as { token?: unknown };
        if (typeof token !== "string" || !token.trim() || token.length > 200)
            throw HttpError.createBadRequest("A valid invitation token is required");
        const account = await this.repository.acceptInvite(await sha256(token), user.localId, user.email);
        await logInfo(this.request, this.env, "account_invite_accept",
            `Accept account invitation #${account.id} by ${user.localId}`);
        return createJsonResponse({ success: true });
    }

    /** 名簿外アカウントの表示名・権限・有効状態を変更する。 */
    public async update() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const auth = await this.checkAuthAndPermission(Permission.MemberManage);
        const rawBody = await this.request.json() as unknown;
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))
            throw HttpError.createBadRequest("A JSON object is required");
        const body = rawBody as UpdateBody;

        if (!Number.isSafeInteger(body.id) || body.id! <= 0)
            throw HttpError.createBadRequest("id is required");
        if (body.name !== undefined &&
            (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 100))
            throw HttpError.createBadRequest("name must be 1 to 100 characters");
        if (body.permBits !== undefined &&
            (!Number.isSafeInteger(body.permBits) || body.permBits < 0 ||
                (body.permBits & ~ASSIGNABLE_PERMISSIONS) !== 0 || body.permBits > ASSIGNABLE_PERMISSIONS))
            throw HttpError.createBadRequest("Unknown or non-assignable permission bits");
        if (body.status !== undefined && body.status !== "active" && body.status !== "disabled")
            throw HttpError.createBadRequest("Invalid account status");

        const patch: { name?: string; permBits?: number; status?: "active" | "disabled" } = {};
        if (body.name !== undefined) patch.name = body.name.trim();
        if (body.permBits !== undefined) patch.permBits = body.permBits;
        if (body.status !== undefined) patch.status = body.status;
        if (Object.keys(patch).length === 0)
            throw HttpError.createBadRequest("At least one field to update is required");

        const target = (await this.repository.list()).find(account => account.id === body.id);
        if (!target) throw HttpError.createNotFound("Account not found");
        if (target.firebaseUid === auth.user.localId && body.status === "disabled")
            throw HttpError.createBadRequest("Cannot disable your own account");

        await this.repository.update(body.id!, patch);
        await logInfo(this.request, this.env, "account_update",
            `Update account #${body.id} (${Object.keys(patch).join(",")}) by ${auth.user.localId}`);
        return createJsonResponse({ success: true });
    }

    public async cancelInvite() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const auth = await this.checkAuthAndPermission(Permission.MemberManage);
        const rawBody = await this.request.json() as unknown;
        if (!rawBody || typeof rawBody !== "object" || Array.isArray(rawBody))
            throw HttpError.createBadRequest("A JSON object is required");
        const { id } = rawBody as { id?: unknown };
        if (!Number.isSafeInteger(id) || (id as number) <= 0)
            throw HttpError.createBadRequest("id is required");

        const deleted = await this.repository.deleteInvite(id as number);
        if (!deleted) throw HttpError.createNotFound("Pending invitation not found");
        await logInfo(this.request, this.env, "account_invite_cancel",
            `Cancel account invitation #${id} by ${auth.user.localId}`);
        return createJsonResponse({ success: true });
    }
}
