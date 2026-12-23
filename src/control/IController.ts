import { HttpError } from "../util/HttpError";
import { effectivePermissions, Member } from "../util/member";
import { hasPermission, Permission, Role } from "../util/permission";
import { AccountRepository } from "../util/service/accounts-d1";
import { FirebaseService, FirebaseUser } from "../util/service/firebase";
import { GitHubService } from "../util/service/github";
import { MemberRepository } from "../util/service/members-d1";
import { PrivatePostRepository } from "../util/service/private-posts-d1";
import { OAuthService } from "../util/service/oauth-d1";
import { SwitchBotService } from "../util/service/swbot";

/**
 * 認証と権限解決の結果
 */
export interface AuthContext {
    user: FirebaseUser;
    member: Member;
    permissions: Permission;
    accountOnly?: boolean;
}

export abstract class IController {
    public path: string[];
    public firebase: FirebaseService | null = null;
    public github: GitHubService | null = null;
    public members: MemberRepository | null = null;
    public accounts: AccountRepository | null = null;
    public switchbot: SwitchBotService | null = null;
    public privatePosts: PrivatePostRepository | null = null;

    public request: Request | null = null;
    public authorization: string | null = null;
    public env: any = null;
    public url: URL | null = null;

    public ctx: any = null;

    public abstract getParentPath(): string;

    constructor(path: string[]) {
        this.path = path;
    }

    /**
     * ルーティング
     */
    public abstract route() : Promise<any> | any;

    public async toResponse() {
        const res = await this.route();
        if (res instanceof Response)
            return res;

        return new Response(res, {
            status: 200,
        });
    }

    public setServices(firebase: FirebaseService | null, github: GitHubService | null, members: MemberRepository | null, switchbot: SwitchBotService | null = null, privatePosts: PrivatePostRepository | null = null, accounts: AccountRepository | null = null) {
        this.firebase = firebase;
        this.github = github;
        this.members = members;
        this.accounts = accounts;
        this.switchbot = switchbot;
        this.privatePosts = privatePosts;
    }

    public setRequest(request: Request) {
        this.request = request;
    }

    public setAuthorization(authorization: string | null) {
        this.authorization = authorization;
        if (this.authorization == null) return;

        this.authorization = this.authorization.replace("Bearer ", "");
    }

    public setEnv(env: any) {
        this.env = env;
    }

	public setUrl(url: URL) {
        this.url = url;
	}

    public setCtx(ctx: any) {
        this.ctx = ctx;
    }

    /**
     * 認証チェックをする
     * @returns 認証データ
     */
    protected async checkAuth(): Promise<FirebaseUser> {
        if (!this.authorization) throw HttpError.createUnauthorizedHeaderRequired();
        if (!this.firebase) throw HttpError.createInternalServerError("Firebase service not initialized");

        if (this.authorization.startsWith("wapi_at_")) {
            if (!this.env?.DB) throw HttpError.createInternalServerError("Database not initialized");
            const user = await new OAuthService(this.env.DB).verifyAccessToken(this.authorization);
            if (!user) throw HttpError.createUnauthorized("OAuth access token is invalid, expired, or revoked");
            if (!user.oauthScopes.includes("api"))
                throw HttpError.createForbidden("OAuth token does not include the api scope");
            return user;
        }

        return await this.firebase.verifyIdToken(this.authorization);
    }

    /**
     * 認証し、名簿を引いて実効権限を求める
     * @returns 認証データと名簿と実効権限
     */
    protected async resolveAuth(): Promise<AuthContext> {
        if (!this.members) throw HttpError.createInternalServerError("Member repository not initialized");

        const user = await this.checkAuth();
        if (!user.email) throw HttpError.createUnauthorized("Email is required for permission check");
        // 紐づけ済みなら local_id で引く。名簿側のメールアドレスを変えても追随できる
        const member = await this.members.findByLocalId(user.localId)
            ?? await this.members.findByEmail(user.email);

        if (member) {
            // 初回認証時に Firebase アカウントと名簿を紐づける
            // OAuth連携ユーザーの localId はOAuthトークンの識別子であり、Firebase UIDではない。
            // これを members.local_id に保存すると、本人のFirebaseログイン紐付けを壊すため書き込まない。
            if (!member.localId && !user.oauthClientId) await this.members.linkLocalId(member.id, user.localId);
            return { user, member, permissions: effectivePermissions(member), accountOnly: false };
        }

        // 名簿に属さない顧問・OB等は accounts から権限を解決する
        const account = await this.accounts?.findByLocalId(user.localId);
        if (!account || account.status !== "active")
            throw HttpError.createForbidden("This account is not registered or has been disabled");
        if (!user.emailVerified)
            throw HttpError.createForbidden("Verify your email address before using this account");

        const accountMember: Member = {
            id: -account.id,
            studentId: "",
            email: account.email,
            localId: account.firebaseUid,
            name: account.name,
            furigana: null,
            tel: null,
            status: "active",
            roleBits: Role.None,
            permBits: account.permBits as Permission,
            joinDate: null,
            leaveDate: null,
            approvedBy: null,
            approvedAt: null,
            customData: {}
        };

        return { user, member: accountMember, permissions: account.permBits as Permission, accountOnly: true };
    }

    /**
     * 認証と権限をチェックする
     * @param required 必要な権限
     * @returns 認証データと名簿と実効権限
     */
    protected async checkAuthAndPermission(required: Permission): Promise<AuthContext> {
        const auth = await this.resolveAuth();

        if (!hasPermission(auth.permissions, required))
            throw HttpError.createForbidden("You are not have permissions");

        return auth;
    }
}
