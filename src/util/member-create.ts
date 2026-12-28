import { HttpError } from "./HttpError";
import { normalizeStudentEmail, normalizeStudentId } from "./member";

export interface CreateMemberInput {
    studentId: string;
    email: string;
    name: string;
    furigana: string | null;
    joinDate: string;
}

interface CreateMemberBody {
    studentId?: unknown;
    name?: unknown;
    furigana?: unknown;
    joinDate?: unknown;
}

/**
 * 管理画面からの部員追加入力を検証・正規化する。
 * HTTPやDBに依存させず、入力ルールを単体テストできるようにする。
 */
export class MemberCreateService {
    private readonly allowedEmailDomain: string;

    public constructor(allowedEmailDomain: string) {
        this.allowedEmailDomain = allowedEmailDomain;
    }

    public build(input: unknown): CreateMemberInput {
        if (!input || typeof input !== "object" || Array.isArray(input))
            throw HttpError.createBadRequest("A JSON object is required");

        const body = input as CreateMemberBody;
        if (typeof body.studentId !== "string" || !body.studentId.trim())
            throw HttpError.createBadRequest("studentId is required");
        if (typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 100)
            throw HttpError.createBadRequest("name is required and must be 100 characters or fewer");
        if (body.furigana !== undefined && body.furigana !== null &&
            (typeof body.furigana !== "string" || body.furigana.length > 100))
            throw HttpError.createBadRequest("furigana must be a string of 100 characters or fewer");
        if (body.joinDate !== undefined && body.joinDate !== null && typeof body.joinDate !== "string")
            throw HttpError.createBadRequest("joinDate must be a YYYY-MM-DD string");

        const studentId = normalizeStudentId(body.studentId);
        const email = normalizeStudentEmail(studentId, this.allowedEmailDomain);
        const requestedDate = typeof body.joinDate === "string" ? body.joinDate.trim() : "";
        const joinDate = requestedDate || new Date().toISOString().slice(0, 10);
        const parsedDate = new Date(`${joinDate}T00:00:00.000Z`);

        if (!/^\\d{4}-\\d{2}-\\d{2}$/.test(joinDate) ||
            Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== joinDate)
            throw HttpError.createBadRequest("joinDate must be a valid YYYY-MM-DD date");

        return {
            studentId,
            email,
            name: body.name.trim(),
            furigana: typeof body.furigana === "string" ? body.furigana.trim() || null : null,
            joinDate
        };
    }
}
