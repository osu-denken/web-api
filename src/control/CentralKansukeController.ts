import { HttpError } from "../util/HttpError";
import { Permission } from "../util/permission";
import { createJsonResponse } from "../util/utils";
import { IController } from "./IController";

type RequestBody = {
    message?: string;
    conversation_id?: string | null;
};

type AgentResultBody = {
    status?: "completed" | "failed";
    result?: unknown;
    error?: string;
};

export class CentralKansukeController extends IController {
    public getParentPath(): string {
        return "central-kansuke";
    }

    public constructor(path: string[]) {
        super(path[0] === "v1" ? path.slice(1) : path);
    }

    public async route() {
        if (this.path[1] === "requests") {
            if (this.path.length === 2) return await this.createRequest();
            if (this.path.length === 3) return await this.getRequest(this.path[2]);
        }

        if (this.path[1] === "agent") {
            if (this.path.length === 3 && this.path[2] === "poll") return await this.poll();
            if (this.path.length === 4 && this.path[2] === "complete" && this.path[3])
                return await this.complete(this.path[3]);
        }

        throw HttpError.createNotFound("Endpoint not found");
    }

    private get db(): D1Database {
        if (!this.env?.DB) throw HttpError.createInternalServerError("Database not initialized");
        return this.env.DB as D1Database;
    }

    private requireAgent() {
        const expected = String(this.env?.CENTRAL_KANSUKE_AGENT_TOKEN ?? "");
        if (!expected) throw HttpError.createInternalServerError("Central Kansuke agent is not configured");
        const supplied = this.request?.headers.get("Authorization")?.replace(/^Bearer\s+/i, "") ?? "";
        let difference = supplied.length ^ expected.length;
        const length = Math.max(supplied.length, expected.length);
        for (let i = 0; i < length; i++)
            difference |= (supplied.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
        if (!supplied || difference !== 0)
            throw HttpError.createUnauthorized("Invalid central Kansuke agent credential");
    }

    private async createRequest() {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const auth = await this.checkAuthAndPermission(Permission.MemberView);
        if (!auth.user.emailVerified)
            throw HttpError.createForbidden("Verify your email address before using Central Kansuke");
        let body: RequestBody;
        try {
            const parsed: unknown = await this.request!.json();
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                throw new Error("Request body must be an object");
            body = parsed as RequestBody;
        } catch {
            throw HttpError.createBadRequest("A valid JSON object request body is required");
        }

        if (typeof body.message !== "string")
            throw HttpError.createBadRequest("message must be a string");
        const message = body.message.trim();
        if (!message || message.length > 4000)
            throw HttpError.createBadRequest("message must contain between 1 and 4000 characters");
        if (body.conversation_id != null &&
            (typeof body.conversation_id !== "string" || body.conversation_id.length > 128))
            throw HttpError.createBadRequest("conversation_id must be a string of at most 128 characters");
        const conversationId = body.conversation_id ?? null;
        const email = String(auth.user.email ?? "").trim().toLowerCase();
        if (!email) throw HttpError.createUnauthorized("A verified email address is required");

        // 次回依頼登録時に24時間より古い完了済み・待機中レコードを整理する。処理中は削除しない。
        await this.db.prepare(
            "DELETE FROM central_kansuke_requests WHERE created_at < ? AND status != 'processing'"
        ).bind(new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()).run();

        const recent = await this.db.prepare(
            "SELECT COUNT(*) AS count FROM central_kansuke_requests WHERE requester_uid = ? AND created_at >= ?"
        ).bind(auth.user.localId, new Date(Date.now() - 60 * 60 * 1000).toISOString()).first<{ count: number }>();
        if (Number(recent?.count ?? 0) >= 20)
            throw HttpError.createTooManyRequests("Central Kansuke request limit reached");

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
        await this.db.prepare(
            "INSERT INTO central_kansuke_requests (id, requester_uid, requester_email, message, conversation_id, status, created_at, updated_at, expires_at) VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)"
        ).bind(id, auth.user.localId, email, message, conversationId, now, now, expiresAt).run();

        return createJsonResponse({ request_id: id, status: "queued", expires_at: expiresAt }, 202);
    }

    private async getRequest(id: string) {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        const auth = await this.checkAuthAndPermission(Permission.MemberView);
        const row = await this.db.prepare(
            "SELECT id, status, result, created_at, updated_at, expires_at FROM central_kansuke_requests WHERE id = ? AND requester_uid = ?"
        ).bind(id, auth.user.localId).first<any>();
        if (!row) throw HttpError.createNotFound("Request not found");
        // キュー待ちだけ期限切れにする。処理開始後はAIの応答が遅くても結果を受け取れるようにする。
        if (row.status === "queued" && Date.parse(row.expires_at) <= Date.now()) {
            await this.db.prepare(
                "UPDATE central_kansuke_requests SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'queued'"
            ).bind(new Date().toISOString(), id).run();
            row.status = "expired";
        }
        let result: unknown = null;
        if (row.result) {
            try { result = JSON.parse(row.result); } catch { result = null; }
        }
        return createJsonResponse({
            request_id: row.id,
            status: row.status,
            result,
            created_at: row.created_at,
            updated_at: row.updated_at,
            expires_at: row.expires_at
        });
    }

    private async poll() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        this.requireAgent();

        const now = new Date().toISOString();
        // エージェント停止で処理中のまま残った依頼は、45分後に再取得できるようにする。
        // LLM の通常タイムアウト（5分）と複数ステップの処理に十分な猶予を設ける。
        const staleBefore = new Date(Date.now() - 45 * 60 * 1000).toISOString();
        const job = await this.db.prepare(`
            UPDATE central_kansuke_requests
            SET status = 'processing', updated_at = ?
            WHERE id = (
                SELECT id FROM central_kansuke_requests
                WHERE (status = 'queued' AND expires_at > ?)
                   OR (status = 'processing' AND updated_at < ?)
                ORDER BY created_at
                LIMIT 1
            )
            RETURNING id, requester_email, message, conversation_id, expires_at
        `).bind(now, now, staleBefore).first<any>();

        return createJsonResponse({ job: job ?? null });
    }

    private async complete(id: string) {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        this.requireAgent();

        let body: AgentResultBody;
        try {
            const parsed: unknown = await this.request!.json();
            if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
                throw new Error("Request body must be an object");
            body = parsed as AgentResultBody;
        } catch {
            throw HttpError.createBadRequest("A valid JSON object request body is required");
        }
        if (body.status !== "completed" && body.status !== "failed")
            throw HttpError.createBadRequest("status must be completed or failed");

        const serialized = JSON.stringify(body.status === "completed"
            ? (body.result ?? null)
            : { error: String(body.error ?? "Local Kansuke could not process the request").slice(0, 500) });
        if (serialized.length > 200_000) throw HttpError.createBadRequest("Result is too large");

        const result = await this.db.prepare(
            "UPDATE central_kansuke_requests SET status = ?, result = ?, updated_at = ? WHERE id = ? AND status = 'processing'"
        ).bind(body.status, serialized, new Date().toISOString(), id).run();
        if (!result.meta.changes) throw HttpError.createNotFound("Active request not found");
        return createJsonResponse({ success: true });
    }
}
