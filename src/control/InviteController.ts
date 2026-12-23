import { HttpError } from "../util/HttpError";
import { Permission } from "../util/permission";
import { createJsonResponse, generateInviteCode, logInfo, sha256 } from "../util/utils";
import { IController } from "./IController";

export class InviteController extends IController {    
    public getParentPath(): string {
        return "invite";
    }

    public constructor(path: string[]) {
        super(path);
        if (path.length < 2) path[1] = "validate";
    }

    public route() {
        if (this.path[1] == "validate") return this.validate();
        if (this.path[1] == "create") return this.create();
        if (this.path[1] == "delete") return this.delete();

        throw HttpError.createNotFound("Endpoint not found");
    }

    public async validate() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        
        const { code } = await this.request.json() as { code: string };
        if (!code) throw HttpError.createBadRequest("Code is required");
        
        // 発行者の localId は未認証で叩けるこのエンドポイントから返してはならない
        const localId = await this.env.INVITE_CODE.get(code);
        const accountInvite = await this.accounts?.findInvite(await sha256(code));

        return createJsonResponse({ valid: Boolean(localId || accountInvite) });
    }

    public async create() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        
        const { user: data } = await this.checkAuthAndPermission(Permission.InviteCodeCreate);
        
        const code = generateInviteCode(12);

        // 24時間有効
        await this.env.INVITE_CODE.put(code, data.localId, { expirationTtl: 86400 });
        await logInfo(this.request, this.env, "invite", `Create invite-code "${code}" by ${data.localId}: ${code}`);

        return createJsonResponse({ code, success: true });
    }

    public async delete() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        
        const { user: data } = await this.checkAuthAndPermission(Permission.InviteCodeCreate);
        
        const { code } = await this.request.json() as { code: string };

        if (!code) throw HttpError.createBadRequest("Code is required");

        await this.env.INVITE_CODE.delete(code);
        await logInfo(this.request, this.env, "invite", `Delete invite-code "${code}" by ${data.localId}: ${code}`);
        
        return createJsonResponse({ success: true });
    }
}
