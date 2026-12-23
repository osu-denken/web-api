import { describe, expect, it } from "vitest";
import { normalizeLoginEmail } from "../src/util/member";

describe("normalizeLoginEmail", () => {
    it("converts a student ID to the university email address", () => {
        expect(normalizeLoginEmail("25H033", "@example.ac.jp")).toBe("s25h033@@example.ac.jp");
    });

    it("accepts a student email address", () => {
        expect(normalizeLoginEmail("S25H033@EXAMPLE.AC.JP", "@example.ac.jp")).toBe("s25h033@example.ac.jp");
    });

    it("accepts an invited non-student email address unchanged except casing and whitespace", () => {
        expect(normalizeLoginEmail("  Person@Example.com ", "@example.ac.jp")).toBe("person@example.com");
    });
});
