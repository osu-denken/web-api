import { HttpError } from "./HttpError";
import { MEMBER_DEFAULT_PERMISSIONS, Permission, Role, resolvePermissions } from "./permission";

/**
 * 在籍状態。
 * pre-active: 仮登録 (承認待ち) / active: 在籍中 / withdrawn: 退部 /
 * graduated: 卒業 / rejected: 仮登録が却下された
 */
export type MemberStatus = "pre-active" | "active" | "withdrawn" | "graduated" | "rejected";

/** 在籍中でなくなった状態。leave_date を持つ */
export const LEFT_STATUSES: readonly MemberStatus[] = ["withdrawn", "graduated"];

/**
 * 構成員名簿に載せる在籍状態。
 * 仮登録 (pre-active) と却下 (rejected) は名簿には出さず、部員管理でのみ扱う。
 */
export const ROSTER_STATUSES: MemberStatus[] = ["active", "withdrawn", "graduated"];

export interface Member {
    id: number;
    studentId: string;
    email: string;
    localId: string | null;
    name: string;
    furigana: string | null;
    tel: string | null;
    status: MemberStatus;
    roleBits: Role;
    permBits: Permission;
    joinDate: string | null;
    leaveDate: string | null;
    approvedBy: number | null;
    approvedAt: string | null;
    customData: Record<string, any>;
}

/** 部員管理画面の一覧用。電話番号は含めない */
export interface AdminMember extends PublicMember {
    id: number;
    email: string;
    permBits: Permission;
    approvedAt: string | null;
    /** 電研ポータルのアカウントを作成済みか (Firebase と紐づいているか) */
    hasAccount: boolean;
}

/** 名簿から外部へ返してよい項目 (部員内であっても取り扱いに注意) */
export interface PublicMember {
    studentId: string;
    name: string;
    furigana: string | null;
    status: MemberStatus;
    roleBits: Role;
    joinDate: string | null;
    leaveDate: string | null;
}

/**
 * 学籍番号の正規化。先頭の s を落として大文字に揃える
 * @param studentId 学籍番号
 */
export function normalizeStudentId(studentId: string): string {
    const trimmed = studentId.trim();
    const withoutPrefix = trimmed.startsWith("s") || trimmed.startsWith("S")
        ? trimmed.slice(1)
        : trimmed;

    return withoutPrefix.toUpperCase();
}

/** 学籍番号の書式。s + 入学年度2桁 + 学部1文字 + 連番3桁 (例: s99x999) */
const STUDENT_ID_PATTERN = /^s\d{2}[a-z]\d{3}$/;

/**
 * 大学付与のメールアドレスを正規化する。
 * 学籍番号の書式に直せるものは直し、直せないものは弾く。
 * @param input 入力されたメールアドレスまたは学籍番号
 * @param domain 許可するドメイン
 */
export function normalizeStudentEmail(input: string, domain: string): string {
    const trimmed = input.trim().toLowerCase().replace(/\s/g, "");
    const [rawLocal, rawDomain] = trimmed.includes("@") ? trimmed.split("@") : [trimmed, domain];

    if (rawDomain !== domain)
        throw HttpError.createBadRequest(`Email must be from ${domain} domain`);

    // 先頭の s を落とした形で来ることがあるので補う
    const local = STUDENT_ID_PATTERN.test(rawLocal) ? rawLocal : `s${rawLocal}`;

    if (!STUDENT_ID_PATTERN.test(local))
        throw HttpError.createBadRequest("Email must be a student ID like s99x999");

    return `${local}@${domain}`;
}

/**
 * ログイン入力を正規化する。
 * 学籍番号は大学メールアドレスへ変換し、メールアドレスはドメインを問わず
 * 小文字化してそのまま扱う (招待で作成した非学生アカウント用)。
 */
export function normalizeLoginEmail(input: string, domain: string): string {
    const normalized = input.trim().toLowerCase();
    if (normalized.includes("@")) {
        if (!/^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$/.test(normalized))
            throw HttpError.createBadRequest("A valid email address is required");
        return normalized;
    }
    return normalizeStudentEmail(normalized, domain);
}

/**
 * 実効権限。
 * 卒業生は役職を退いているため、在籍時の役職によらず部員の標準権限に揃える。
 * それ以外の在籍中でない状態 (仮登録・退部・却下) は一切の権限を持たない。
 * @param member 部員
 */
export function effectivePermissions(member: Member): Permission {
    if (member.status === "active") return resolvePermissions(member.roleBits, member.permBits);
    if (member.status === "graduated") return MEMBER_DEFAULT_PERMISSIONS;

    return Permission.None;
}

/**
 * 名簿の公開用の写像。電話番号とメールアドレスは含めない
 * @param member 部員
 */
export function toPublicMember(member: Member): PublicMember {
    return {
        studentId: member.studentId,
        name: member.name,
        furigana: member.furigana,
        status: member.status,
        roleBits: member.roleBits,
        joinDate: member.joinDate,
        leaveDate: member.leaveDate
    };
}

/**
 * 部員管理画面の一覧用の写像。
 * 電話番号は重大な個人情報なので一覧には載せず、1名ずつの取得に限る。
 * @param member 部員
 */
export function toAdminMember(member: Member): AdminMember {
    return {
        ...toPublicMember(member),
        id: member.id,
        email: member.email,
        permBits: member.permBits,
        approvedAt: member.approvedAt,
        hasAccount: member.localId !== null
    };
}
