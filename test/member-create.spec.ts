import { describe, expect, it } from "vitest";
import { MemberCreateService } from "../src/util/member-create";
import { HttpError } from "../src/util/HttpError";

const service = new MemberCreateService("ge.osaka-sandai.ac.jp");

describe("MemberCreateService", () => {
    it("normalizes the student ID and derives the university email address", () => {
        expect(service.build({
            studentId: " S25H033 ",
            name: "  山田 太郎  ",
            furigana: " やまだ たろう ",
            joinDate: "2026-04-01"
        })).toEqual({
            studentId: "25H033",
            email: "s25h033@ge.osaka-sandai.ac.jp",
            name: "山田 太郎",
            furigana: "やまだ たろう",
            joinDate: "2026-04-01"
        });
    });

    it("allows omitted optional fields and supplies today's date", () => {
        const result = service.build({ studentId: "25h033", name: "山田" });
        expect(result.furigana).toBeNull();
        expect(result.joinDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("rejects a non-object request body", () => {
        expect(() => service.build(null)).toThrow(HttpError);
    });

    it("rejects invalid student IDs", () => {
        expect(() => service.build({ studentId: "abc", name: "山田" }))
            .toThrow("Email must be a student ID");
    });

    it("rejects invalid calendar dates", () => {
        expect(() => service.build({
            studentId: "25h033",
            name: "山田",
            joinDate: "2026-02-30"
        })).toThrow("joinDate must be a valid YYYY-MM-DD date");
    });

    it("rejects empty or overlong names", () => {
        expect(() => service.build({ studentId: "25h033", name: " " }))
            .toThrow("name is required");
        expect(() => service.build({ studentId: "25h033", name: "a".repeat(101) }))
            .toThrow("name is required");
    });

    it("rejects malformed optional fields instead of coercing them", () => {
        expect(() => service.build({ studentId: "25h033", name: "山田", furigana: 123 }))
            .toThrow("furigana must be a string");
        expect(() => service.build({ studentId: "25h033", name: "山田", joinDate: 123 }))
            .toThrow("joinDate must be a YYYY-MM-DD string");
    });
});
