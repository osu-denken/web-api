import { HttpError } from "../util/HttpError";
import { Permission } from "../util/permission";
import { createJsonResponse, b64ToStr, toBase64, logInfo } from "../util/utils";
import { IController } from "./IController";

const OWNER = "osu-denken";
const REPOSITORY = "knowledge";
const BRANCH = "main";
const API = "https://api.github.com";

/**
 * 部内ナレッジベース。GitHub は保管先であり、利用者認証・認可は必ず web-api で行う。
 * raw/ やリポジトリ内の任意ファイルへアクセスできないよう、wiki と rule の Markdown に限定する。
 */
export class KnowledgeController extends IController {
    public getParentPath(): string {
        return "knowledge";
    }

    public constructor(path: string[]) {
        super(path[0] === "v1" ? path.slice(1) : path);
        if (this.path.length < 2) this.path[1] = "list";
    }

    public route() {
        switch (this.path[1]) {
            case "list": return this.list();
            case "get": return this.getFile();
            case "search": return this.search();
            case "create": return this.writeFile(true);
            case "update": return this.writeFile(false);
        }
        throw HttpError.createNotFound("Endpoint not found");
    }

    /**
     * GitHub Contents API に渡すパスを検証する。
     *
     * 日本語の中黒 (・) や括弧など、通常の Unicode 句読点を含むファイル名も
     * 正当なナレッジのパスとして扱う。URLSearchParams は query の percent encoding
     * を既に一度デコードするため、ここで '%' を一律拒否したり再デコードしたりしない。
     */
    private requirePath(value: unknown, directory = false): string {
        if (typeof value !== "string") throw HttpError.createBadRequest("path is required");

        // GitHub のパスはそのまま保持する。NFC 変換すると実在するファイル名と
        // Unicode 正規化形式が異なる場合に別のファイルを指してしまう。
        const path = value.replace(/^\/+|\/+$/g, "");
        const segments = path.split("/");
        const invalidSegment = (part: string) =>
            !part ||
            part === "." ||
            part === ".." ||
            part.length > 120 ||
            /[\\\u0000-\u001f\u007f-\u009f\u2028\u2029]/u.test(part) ||
            /[\u202a-\u202e\u2066-\u2069]/u.test(part);

        if (!path || path.length > 500 || path.includes("\\") || segments.some(invalidSegment)) {
            throw HttpError.createBadRequest("Invalid knowledge path");
        }

        const allowed = path === "README.md" ||
            path === "wiki" || path.startsWith("wiki/") ||
            path === "rule" || path.startsWith("rule/");
        if (!allowed) throw HttpError.createForbidden("This knowledge path is not accessible");

        if (directory) {
            if (path !== "wiki" && path !== "rule" && !path.startsWith("wiki/") && !path.startsWith("rule/"))
                throw HttpError.createBadRequest("Invalid directory");
        } else if (!path.endsWith(".md")) {
            throw HttpError.createBadRequest("Only Markdown files are supported");
        }
        return path;
    }

    private async requestGitHub(path: string, method = "GET", body?: unknown): Promise<Response> {
        const token = String(this.env?.GITHUB_TOKEN ?? "");
        if (!token) throw HttpError.createInternalServerError("Knowledge GitHub access is not configured");
        // GitHub Contents API は各パスセグメントを個別に URL エンコードする。
        const encodedPath = path.split("/").map(encodeURIComponent).join("/");
        const url = `${API}/repos/${OWNER}/${REPOSITORY}/contents/${encodedPath}`;
        return fetch(url, {
            method,
            headers: {
                "Authorization": `Bearer ${token}`,
                "Accept": "application/vnd.github+json",
                "Content-Type": "application/json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "osu-denken-web-api"
            },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
    }

    private async list() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        await this.checkAuthAndPermission(Permission.KnowledgeView);
        const path = this.requirePath(this.url?.searchParams.get("path") || "wiki", true);
        const response = await this.requestGitHub(path);
        if (response.status === 404) throw HttpError.createNotFound("Knowledge directory not found");
        if (!response.ok) throw new HttpError(502, "BAD_GATEWAY", `GitHub returned ${response.status}`);
        const entries = await response.json() as Array<any>;
        if (!Array.isArray(entries)) throw HttpError.createBadRequest("Requested path is not a directory");
        const files = entries
            .filter(entry => entry.type === "dir" || (entry.type === "file" && entry.name.endsWith(".md")))
            .map(entry => ({
                name: entry.name,
                path: entry.path,
                type: entry.type,
                sha: entry.sha,
                size: entry.size
            }));
        const result = createJsonResponse({ success: true, path, files });
        result.headers.set("Cache-Control", "private, no-store");
        return result;
    }


    private async search() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        await this.checkAuthAndPermission(Permission.KnowledgeView);
        const query = (this.url?.searchParams.get("q") ?? "").trim();
        if (query.length < 2 || query.length > 100)
            throw HttpError.createBadRequest("q must contain between 2 and 100 characters");

        const token = String(this.env?.GITHUB_TOKEN ?? "");
        if (!token) throw HttpError.createInternalServerError("Knowledge GitHub access is not configured");
        const searchQuery = `${query} repo:${OWNER}/${REPOSITORY} extension:md`;
        const response = await fetch(`${API}/search/code?q=${encodeURIComponent(searchQuery)}&per_page=20`, {
            headers: {
                "Authorization": `Bearer ${token}`,
                "Accept": "application/vnd.github.text-match+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "osu-denken-web-api"
            }
        });
        if (!response.ok) throw new HttpError(502, "BAD_GATEWAY", `GitHub search failed (${response.status})`);
        const data = await response.json() as any;
        const results = (data.items ?? [])
            .filter((item: any) => item.repository?.full_name === `${OWNER}/${REPOSITORY}` && (item.path === "README.md" ||
                item.path.startsWith("wiki/") || item.path.startsWith("rule/")) )
            .map((item: any) => ({
                name: item.name,
                path: item.path,
                sha: item.sha,
                snippets: (item.text_matches ?? []).slice(0, 2).map((match: any) => match.fragment)
            }));
        const result = createJsonResponse({ success: true, query, results });
        result.headers.set("Cache-Control", "private, no-store");
        return result;
    }

    private async getFile() {
        if (this.request?.method !== "GET") throw HttpError.createMethodNotAllowed("GET only");
        await this.checkAuthAndPermission(Permission.KnowledgeView);
        const path = this.requirePath(this.url?.searchParams.get("path"));
        const response = await this.requestGitHub(path);
        if (response.status === 404) throw HttpError.createNotFound("Knowledge file not found");
        if (!response.ok) throw new HttpError(502, "BAD_GATEWAY", `GitHub returned ${response.status}`);
        const file = await response.json() as any;
        if (file.type !== "file" || typeof file.content !== "string")
            throw HttpError.createBadRequest("Requested path is not a Markdown file");
        const content = file.encoding === "base64" ? b64ToStr(file.content) : file.content;
        const result = createJsonResponse({
            success: true, path, name: file.name, sha: file.sha, size: file.size, content
        });
        result.headers.set("Cache-Control", "private, no-store");
        return result;
    }

    private async writeFile(create: boolean) {
        if (this.request?.method !== "POST") throw HttpError.createMethodNotAllowedPostOnly();
        const auth = await this.checkAuthAndPermission(Permission.KnowledgeEdit | Permission.KnowledgeView);
        const body = await this.request.json() as { path?: unknown; content?: unknown; sha?: unknown; message?: unknown };
        const path = this.requirePath(body.path);
        if (typeof body.content !== "string" || !body.content.trim())
            throw HttpError.createBadRequest("content is required");
        if (body.content.length > 1_000_000)
            throw HttpError.createBadRequest("Markdown content is too large");
        if (create && body.sha != null)
            throw HttpError.createBadRequest("sha must not be supplied when creating a file");
        if (!create && (typeof body.sha !== "string" || !body.sha))
            throw HttpError.createBadRequest("sha is required when updating a file");

        const message = typeof body.message === "string" && body.message.trim()
            ? body.message.trim().slice(0, 120)
            : `${create ? "Create" : "Update"} knowledge: ${path}`;
        const response = await this.requestGitHub(path, "PUT", {
            message,
            content: toBase64(body.content),
            branch: BRANCH,
            ...(create ? {} : { sha: body.sha })
        });
        if (response.status === 409 || response.status === 422)
            throw new HttpError(409, "CONFLICT", "The file changed or already exists. Reload it before saving.");
        if (!response.ok)
            throw new HttpError(502, "BAD_GATEWAY", `GitHub write failed (${response.status})`);

        const result = await response.json() as any;
        await logInfo(this.request!, this.env, create ? "knowledge_create" : "knowledge_update",
            `${create ? "Create" : "Update"} knowledge file "${path}" by member #${auth.member.id}`);
        const responseBody = createJsonResponse({
            success: true,
            path,
            sha: result.content?.sha ?? null,
            commit: result.commit?.sha ?? null
        });
        responseBody.headers.set("Cache-Control", "no-store");
        return responseBody;
    }
}
